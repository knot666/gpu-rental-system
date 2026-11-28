-- 所有收费沿用 Wallet 原有序列、审计、幂等和双分录；冻结事件单独审计。
ALTER TABLE hourly_rentals ADD COLUMN cost_units numeric NOT NULL DEFAULT 0 CHECK(cost_units>=0);
ALTER TABLE hourly_rentals ADD COLUMN end_reason text CHECK(end_reason IN ('shutdown','terminate','balance_insufficient'));
CREATE TABLE rental_billing_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), horizon_seconds integer NOT NULL DEFAULT 60 CHECK(horizon_seconds BETWEEN 60 AND 300),
 advance_seconds integer NOT NULL DEFAULT 30 CHECK(advance_seconds BETWEEN 15 AND 60),
 CHECK(advance_seconds*2<=horizon_seconds)
);
INSERT INTO rental_billing_policy(singleton) VALUES(true);
ALTER TABLE hourly_rentals DROP CONSTRAINT hourly_rentals_check;
ALTER TABLE hourly_rentals ADD CONSTRAINT hourly_rentals_coverage_check CHECK (
 paid_through>starts_at AND accounted_through>=starts_at AND
 accounted_through<=greatest(paid_through,coalesce(accepted_end_at,paid_through))
);
ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_kind_check;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_kind_check CHECK(kind IN ('initial_grant','reversal','rental_charge'));
ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_check;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_check CHECK(
 (kind='initial_grant' AND original_transaction_id IS NULL) OR
 (kind='reversal' AND original_transaction_id IS NOT NULL) OR
 (kind='rental_charge' AND original_transaction_id IS NULL));
ALTER TABLE wallet_transactions ADD COLUMN rental_id uuid REFERENCES hourly_rentals(id);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_rental_link CHECK((kind='rental_charge')=(rental_id IS NOT NULL));
CREATE INDEX wallet_rental_transactions ON wallet_transactions(rental_id) WHERE rental_id IS NOT NULL;
CREATE TABLE rental_reservation_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 user_id uuid NOT NULL REFERENCES auth_users(id), delta_minor bigint NOT NULL,
 balance_before_minor bigint NOT NULL, balance_after_minor bigint NOT NULL,
 occurred_at timestamptz NOT NULL,reason text NOT NULL
);
CREATE TRIGGER rental_reservation_events_immutable BEFORE UPDATE OR DELETE ON rental_reservation_events
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TABLE rental_reservation_entries (
 event_id uuid NOT NULL REFERENCES rental_reservation_events(id),
 side text NOT NULL CHECK(side IN ('available','reserved')),
 amount_minor bigint NOT NULL,PRIMARY KEY(event_id,side)
);
CREATE TRIGGER rental_reservation_entries_immutable BEFORE UPDATE OR DELETE ON rental_reservation_entries
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE FUNCTION rental_record_reservation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE amount bigint; event uuid:=gen_random_uuid(); total bigint;
BEGIN
 amount:=NEW.amount_minor-CASE WHEN TG_OP='INSERT' THEN 0 ELSE OLD.amount_minor END;
 IF amount=0 THEN RETURN NULL; END IF;
 SELECT balance_minor INTO total FROM wallet_accounts WHERE user_id=NEW.user_id;
 INSERT INTO rental_reservation_events(id,rental_id,user_id,delta_minor,balance_before_minor,balance_after_minor,occurred_at,reason)
 VALUES(event,NEW.rental_id,NEW.user_id,amount,total,total,NEW.updated_at,
  CASE WHEN amount>0 THEN '冻结小时租借资金' ELSE '释放小时租借冻结' END);
 INSERT INTO rental_reservation_entries(event_id,side,amount_minor)
 VALUES(event,'available',-amount),(event,'reserved',amount);
 RETURN NULL;
END $$;
CREATE TRIGGER rental_record_reservation_change AFTER INSERT OR UPDATE OF amount_minor ON rental_reservations
 FOR EACH ROW EXECUTE FUNCTION rental_record_reservation();
CREATE FUNCTION rental_verify_reservation_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE event uuid;
BEGIN
 IF TG_TABLE_NAME='rental_reservation_events' THEN event:=NEW.id; ELSE event:=NEW.event_id; END IF;
 IF NOT EXISTS(SELECT 1 FROM rental_reservation_events e JOIN rental_reservation_entries a ON a.event_id=e.id AND a.side='available'
 JOIN rental_reservation_entries r ON r.event_id=e.id AND r.side='reserved'
 WHERE e.id=event AND a.amount_minor=-e.delta_minor AND r.amount_minor=e.delta_minor) THEN
 RAISE EXCEPTION '冻结双分录不完整'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_reservation_event_complete AFTER INSERT ON rental_reservation_events
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_reservation_event();
CREATE CONSTRAINT TRIGGER rental_reservation_entries_complete AFTER INSERT ON rental_reservation_entries
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_reservation_event();
CREATE OR REPLACE FUNCTION wallet_verify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx uuid;
BEGIN
 IF TG_TABLE_NAME='wallet_transactions' THEN tx:=NEW.id; ELSE tx:=NEW.transaction_id; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM wallet_transactions t
  JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
  JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
  JOIN wallet_audit a ON a.transaction_id=t.id
  JOIN wallet_idempotency i ON i.transaction_id=t.id
  LEFT JOIN wallet_transactions o ON o.id=t.original_transaction_id
  WHERE t.id=tx AND w.user_id=t.target_user_id AND p.user_id IS NULL
   AND w.amount_minor=CASE WHEN t.kind='initial_grant' THEN t.amount_minor ELSE -t.amount_minor END
   AND p.amount_minor=-w.amount_minor
   AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
   AND a.reason=t.reason AND a.occurred_at=t.occurred_at
   AND a.balance_after_minor=a.balance_before_minor+w.amount_minor
   AND (t.kind IN ('initial_grant','rental_charge') OR
      (o.kind='initial_grant' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
 ) THEN RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION rental_post_charge(p_rental uuid,p_user uuid,p_amount bigint,p_at timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_balance bigint; seq bigint; tx uuid:=gen_random_uuid(); key_hash bytea;
BEGIN
 IF p_amount<=0 THEN RAISE EXCEPTION '收费金额无效'; END IF;
 SELECT balance_minor,last_sequence INTO before_balance,seq FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 IF before_balance<p_amount THEN RAISE EXCEPTION '余额不足'; END IF;
 seq:=seq+1;
 UPDATE wallet_accounts SET balance_minor=before_balance-p_amount,last_sequence=seq,updated_at=p_at WHERE user_id=p_user;
 INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,rental_id)
 VALUES(tx,'rental_charge',p_user,p_user,p_amount,'小时 GPU 秒费',p_at,seq,p_rental);
 INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor)
 VALUES(tx,'wallet',p_user,-p_amount),(tx,'platform',NULL,p_amount);
 INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
 VALUES(gen_random_uuid(),tx,p_user,p_user,'小时 GPU 秒费',before_balance,before_balance-p_amount,gen_random_uuid(),p_at);
 key_hash:=decode(md5(tx::text)||md5(tx::text||'rental'),'hex');
 INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result)
 VALUES(key_hash,key_hash,tx,jsonb_build_object('rentalId',p_rental,'amountMinor',p_amount::text));
 RETURN tx;
END $$;
CREATE TABLE rental_waived_periods (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
 reason text NOT NULL CHECK(reason='账务故障期间无资金保障，不追收')
);
CREATE TRIGGER rental_waived_immutable BEFORE UPDATE OR DELETE ON rental_waived_periods
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE FUNCTION rental_cost_units(p_rental uuid,p_to timestamptz) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; rec record; segment_start timestamptz; segment_end timestamptz; waived numeric; total numeric:=0;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND OR p_to<r.starts_at THEN RAISE EXCEPTION '计费时间无效' USING ERRCODE='22023'; END IF;
 FOR rec IN SELECT p.*,lead(p.effective_at) OVER (ORDER BY p.effective_at,p.id) AS next_at
  FROM catalog_price_versions p WHERE p.server_id=r.server_id AND p.effective_at<p_to ORDER BY p.effective_at,p.id LOOP
  segment_start:=greatest(r.starts_at,rec.effective_at);
  segment_end:=least(p_to,coalesce(rec.next_at,p_to));
  IF segment_end>segment_start THEN
   SELECT coalesce(sum(extract(epoch FROM least(segment_end,w.ends_at)-greatest(segment_start,w.starts_at))*1000000),0)
    INTO waived FROM rental_waived_periods w WHERE w.rental_id=p_rental AND w.ends_at>segment_start AND w.starts_at<segment_end;
   total:=total+(rec.gpu_hourly*r.gpu+rec.cpu_hourly*r.cpu+rec.memory_gib_hourly*r.memory_gib+
    rec.storage_gib_hourly*r.storage_gib)*10000*
    ((extract(epoch FROM segment_end-segment_start)*1000000)-waived);
  END IF;
 END LOOP;
 RETURN total;
END $$;
-- 在单一账本事务中，按累计向下取整收费；终结按全单 HALF_UP 一次舍入。
CREATE TABLE rental_incidents (
 rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id),opened_at timestamptz NOT NULL,
 severity text NOT NULL CHECK(severity IN ('warning','responsibility')),
 updated_at timestamptz NOT NULL,detail text NOT NULL,
 assigned_to uuid REFERENCES auth_users(id),ack_deadline timestamptz,acknowledged_at timestamptz,
 closed_at timestamptz,last_reminder_bucket integer NOT NULL DEFAULT -1
);
CREATE TABLE rental_incident_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 actor_user_id uuid REFERENCES auth_users(id),action text NOT NULL CHECK(action IN ('alert','ack','retry','resolved')),
 reason text NOT NULL,occurred_at timestamptz NOT NULL
);
CREATE TRIGGER rental_incident_actions_immutable BEFORE UPDATE OR DELETE ON rental_incident_actions
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
ALTER TABLE rental_audit DROP CONSTRAINT rental_audit_event_check;
ALTER TABLE rental_audit ADD CONSTRAINT rental_audit_event_check CHECK(event IN ('purchase','settle','end','pending','recover','end_request','escalate'));
CREATE FUNCTION rental_escalate(p_rental uuid,p_since timestamptz,p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE severity_value text; old_severity text; incident rental_incidents; bucket integer; assignee uuid;
BEGIN
 IF p_since IS NULL OR p_since>p_at-interval '5 minutes' THEN RETURN; END IF;
 severity_value:=CASE WHEN p_since<=p_at-interval '30 minutes' THEN 'responsibility' ELSE 'warning' END;
 SELECT * INTO incident FROM rental_incidents WHERE rental_id=p_rental FOR UPDATE;
 IF incident.closed_at IS NOT NULL THEN RETURN; END IF;
 old_severity:=incident.severity;
 bucket:=CASE WHEN severity_value='responsibility' THEN floor(extract(epoch FROM p_at-p_since)/1800)::integer ELSE 0 END;
 SELECT u.id INTO assignee FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE ar.role='admin' AND u.disabled_at IS NULL ORDER BY u.id LIMIT 1;
 INSERT INTO rental_incidents(rental_id,opened_at,severity,updated_at,detail,assigned_to,ack_deadline,last_reminder_bucket)
 VALUES(p_rental,p_since,severity_value,p_at,'租借账务无法核对，已保全权益并限制新增消费',assignee,
  CASE WHEN severity_value='responsibility' THEN p_at+interval '10 minutes' ELSE NULL END,bucket)
 ON CONFLICT(rental_id) DO UPDATE SET severity=excluded.severity,updated_at=p_at,
  assigned_to=coalesce(rental_incidents.assigned_to,excluded.assigned_to),
  ack_deadline=coalesce(rental_incidents.ack_deadline,excluded.ack_deadline),
  last_reminder_bucket=greatest(rental_incidents.last_reminder_bucket,bucket);
 IF old_severity IS DISTINCT FROM severity_value OR bucket>incident.last_reminder_bucket OR
  (incident.ack_deadline IS NOT NULL AND incident.acknowledged_at IS NULL AND p_at>=incident.ack_deadline
   AND incident.updated_at<incident.ack_deadline) THEN
  INSERT INTO rental_audit(rental_id,event,occurred_at,detail)
   VALUES(p_rental,'escalate',p_at,jsonb_build_object('severity',severity_value,'since',p_since,'bucket',bucket,
    'ackOverdue',incident.ack_deadline IS NOT NULL AND incident.acknowledged_at IS NULL AND p_at>=incident.ack_deadline));
  INSERT INTO rental_incident_actions(rental_id,actor_user_id,action,reason,occurred_at)
   VALUES(p_rental,assignee,'alert',CASE WHEN severity_value='responsibility' THEN '高优先级责任事件/定时升级' ELSE '五分钟账务告警' END,p_at);
 END IF;
END $$;
CREATE FUNCTION rental_close_incident(p_rental uuid,p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE rental_incidents SET closed_at=p_at,updated_at=p_at WHERE rental_id=p_rental AND closed_at IS NULL;
 IF FOUND THEN INSERT INTO rental_incident_actions(rental_id,action,reason,occurred_at)
  VALUES(p_rental,'resolved','资金及权益已在同一事务恢复核对',p_at); END IF;
END $$;

CREATE FUNCTION rental_advance_step(p_rental uuid,p_actor uuid,p_end boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; c server_capacity; wallet wallet_accounts; reserve rental_reservations;
 at timestamptz; target timestamptz; units numeric; charge bigint; desired bigint; paid timestamptz;
 next_seconds integer; candidate_seconds integer; max_seconds integer; horizon integer; available bigint; end_now boolean; result jsonb; event_name text;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
 IF p_actor IS NOT NULL AND (r.user_id<>p_actor OR NOT EXISTS(
 SELECT 1 FROM auth_users u JOIN auth_user_roles role ON role.user_id=u.id
 WHERE u.id=p_actor AND u.disabled_at IS NULL AND role.role='student')) THEN
 RAISE EXCEPTION '无权处理订单' USING ERRCODE='42501'; END IF;
 PERFORM quota_lock_account(r.user_id);
 SELECT * INTO c FROM server_capacity WHERE id=r.server_id FOR UPDATE;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 IF r.status='ended' THEN RETURN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at,'postedMinor',r.posted_minor::text); END IF;
 SELECT * INTO reserve FROM rental_reservations WHERE rental_id=p_rental FOR UPDATE;
 SELECT * INTO wallet FROM wallet_accounts WHERE user_id=r.user_id FOR UPDATE;
 at:=clock_timestamp();
 SELECT horizon_seconds INTO horizon FROM rental_billing_policy WHERE singleton;
 IF NOT p_end AND r.status='active' AND r.paid_through>at+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton) THEN
  RETURN jsonb_build_object('id',r.id,'status','active','paidThrough',r.paid_through,
   'accountedThrough',r.accounted_through,'postedMinor',r.posted_minor::text,'reservedMinor',reserve.amount_minor::text);
 END IF;
 PERFORM rental_escalate(r.id,r.billing_pending_since,at);
 -- 待核退租保留首次受理的数据库时刻，恢复时不按恢复时刻追费。
 IF p_end AND r.accepted_end_at IS NULL THEN
  UPDATE hourly_rentals SET accepted_end_at=at WHERE id=r.id;
  r.accepted_end_at:=at;
  IF at>r.paid_through THEN
   INSERT INTO rental_waived_periods(rental_id,starts_at,ends_at,reason)
    VALUES(r.id,r.paid_through,at,'账务故障期间无资金保障，不追收');
  END IF;
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(r.id,'end_request',p_actor,at,'{}');
 END IF;
 IF r.accepted_end_at IS NULL AND at>r.paid_through+interval '5 minutes' THEN
  UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=coalesce(billing_pending_since,r.paid_through) WHERE id=r.id;
  PERFORM rental_escalate(r.id,coalesce(r.billing_pending_since,r.paid_through),at);
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(r.id,'pending',p_actor,at,'{"reason":"worker_stalled"}');
  RETURN jsonb_build_object('id',r.id,'status','billing_pending','paidThrough',r.paid_through);
 END IF;
 IF wallet.balance_minor < wallet.reserved_minor OR wallet.reserved_minor < reserve.amount_minor OR
  wallet.balance_minor<>(SELECT coalesce(sum(amount_minor),0) FROM wallet_entries WHERE user_id=r.user_id) OR
  wallet.reserved_minor<>(SELECT coalesce(sum(amount_minor),0) FROM rental_reservations WHERE user_id=r.user_id) THEN
  UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=coalesce(billing_pending_since,at) WHERE id=r.id;
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(r.id,'pending',p_actor,at,'{"reason":"wallet_mismatch"}');
  RETURN jsonb_build_object('id',r.id,'status','billing_pending','paidThrough',r.paid_through,'acceptedEndAt',r.accepted_end_at);
 END IF;
 -- 受理的退租时刻就是权益终点；故障恢复时，超过保障截止的区间已先记为豁免。
 target:=CASE WHEN r.accepted_end_at IS NOT NULL THEN r.accepted_end_at ELSE least(at,r.paid_through) END;
 IF target<r.accounted_through THEN target:=r.accounted_through; END IF;
 units:=rental_cost_units(r.id,target);
 -- 续保先结清截至该时点的累计整数分；在目标时刻结束时才全单舍入。
 end_now:=r.accepted_end_at IS NOT NULL OR at>=r.paid_through;
 charge:=greatest(0,(CASE WHEN r.accepted_end_at IS NOT NULL THEN floor(units/360000000000+0.5)
  ELSE floor(units/360000000000) END)::bigint-r.posted_minor);
 IF charge>wallet.balance_minor THEN
  UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=coalesce(billing_pending_since,at) WHERE id=r.id;
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(r.id,'pending',p_actor,at,'{"reason":"balance_mismatch"}');
  RETURN jsonb_build_object('id',r.id,'status','billing_pending','paidThrough',r.paid_through,'acceptedEndAt',r.accepted_end_at);
 END IF;
 -- 先释放本单旧冻结，避免旧冻结与结算扣款在行级 CHECK 中短暂冲突。
 UPDATE rental_reservations SET amount_minor=0,updated_at=at WHERE rental_id=r.id;
 UPDATE wallet_accounts SET reserved_minor=reserved_minor-reserve.amount_minor,updated_at=at WHERE user_id=r.user_id;
 IF charge>0 THEN
  PERFORM rental_post_charge(r.id,r.user_id,charge,at);
 END IF;
 available:=wallet.balance_minor-wallet.reserved_minor;
 -- 旧冻结在结算后释放，再按新保障窗口建立冻结；无需冻结无用的历史周期。
 IF r.accepted_end_at IS NULL THEN
  -- 每次从旧保障截止延长至多 H 秒，资金不足时保留旧保障，不缩短或另建订单。
  max_seconds:=horizon;
  next_seconds:=0;
  available:=wallet.balance_minor-charge-wallet.reserved_minor+reserve.amount_minor;
  IF max_seconds>0 THEN
   FOR candidate_seconds IN REVERSE max_seconds..1 LOOP
    desired:=ceil(rental_cost_units(r.id,r.paid_through+candidate_seconds*interval '1 second')/360000000000)::bigint-(r.posted_minor+charge);
    IF desired<=available THEN next_seconds:=candidate_seconds; EXIT; END IF;
   END LOOP;
  END IF;
  IF next_seconds>0 THEN
   paid:=r.paid_through+next_seconds*interval '1 second'; end_now:=false;
  ELSE
   paid:=r.paid_through; end_now:=at>=r.paid_through;
  END IF;
 ELSE
  paid:=r.paid_through; end_now:=true;
 END IF;
 IF end_now THEN
  -- 余额结束使用最后可付秒的总费用，只把实际已保障费用入账。
  IF r.accepted_end_at IS NULL AND target=r.paid_through THEN
   charge:=greatest(0,floor(units/360000000000+0.5)::bigint-(r.posted_minor+charge));
   IF charge>0 THEN
    IF (SELECT balance_minor FROM wallet_accounts WHERE user_id=r.user_id)>=charge THEN
     PERFORM rental_post_charge(r.id,r.user_id,charge,at+interval '1 microsecond');
    ELSE RAISE EXCEPTION '最终舍入余额不足'; END IF;
   END IF;
  END IF;
  UPDATE hourly_rentals SET status='ended',ended_at=target,accounted_through=target,
   end_reason=coalesce(end_reason,CASE WHEN p_actor IS NOT NULL THEN 'shutdown' ELSE 'balance_insufficient' END),
   exact_cost_minor=units/360000000000,cost_units=units,
   posted_minor=(SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id)
   WHERE id=r.id;
  UPDATE rental_instances SET run_state='stopped',data_state='retained',retained_until=target+interval '15 days' WHERE id=r.instance_id;
  UPDATE rental_allocations SET active=false WHERE rental_id=r.id;
  UPDATE server_capacity SET gpu_occupied=gpu_occupied-r.gpu,cpu_occupied=cpu_occupied-r.cpu,
   memory_gib_occupied=memory_gib_occupied-r.memory_gib,updated_at=at WHERE id=r.server_id;
  UPDATE student_gpu_usage SET occupied_gpu=occupied_gpu-r.gpu,updated_at=at WHERE user_id=r.user_id;
  DELETE FROM catalog_active_price_targets WHERE rental_id=r.id;
  desired:=0; event_name:='end';
 ELSE
  units:=rental_cost_units(r.id,target);
  desired:=ceil(rental_cost_units(r.id,paid)/360000000000)::bigint-(r.posted_minor+charge);
  IF desired>wallet.balance_minor-charge-wallet.reserved_minor+reserve.amount_minor THEN RAISE EXCEPTION '冻结超过可用余额'; END IF;
  UPDATE hourly_rentals SET status='active',billing_pending_since=NULL,paid_through=paid,accounted_through=target,
   exact_cost_minor=units/360000000000,cost_units=units,
   posted_minor=(SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id) WHERE id=r.id;
  event_name:=CASE WHEN r.status='billing_pending' THEN 'recover' ELSE 'settle' END;
 END IF;
 UPDATE rental_reservations SET amount_minor=desired,updated_at=at WHERE rental_id=r.id;
 UPDATE wallet_accounts SET reserved_minor=reserved_minor+desired,updated_at=at WHERE user_id=r.user_id;
 INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(r.id,event_name,p_actor,at,
  jsonb_build_object('accountedThrough',target,'paidThrough',paid,'frozenMinor',desired::text,'costUnits',units));
 PERFORM rental_close_incident(r.id,at);
 result:=jsonb_build_object('id',r.id,'status',CASE WHEN end_now THEN 'ended' ELSE 'active' END,
  'paidThrough',paid,'accountedThrough',target,'endedAt',CASE WHEN end_now THEN target ELSE NULL END,
  'postedMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM wallet_transactions WHERE rental_id=r.id),
  'reservedMinor',desired::text);
 RETURN result;
END $$;

CREATE FUNCTION rental_recover(p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; w wallet_accounts; z rental_reservations; at timestamptz;
 units numeric; due bigint; available bigint; future bigint; seconds integer; candidate integer; horizon integer; cap server_capacity; result jsonb;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
 IF r.status='ended' THEN RETURN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at); END IF;
 IF r.status<>'billing_pending' THEN RETURN rental_catch_up(p_rental); END IF;
 IF r.accepted_end_at IS NULL AND clock_timestamp()<r.paid_through THEN RETURN rental_catch_up(p_rental); END IF;
 PERFORM quota_lock_account(r.user_id);
 SELECT * INTO cap FROM server_capacity WHERE id=r.server_id FOR UPDATE;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 SELECT * INTO z FROM rental_reservations WHERE rental_id=p_rental FOR UPDATE;
 SELECT * INTO w FROM wallet_accounts WHERE user_id=r.user_id FOR UPDATE;
 at:=clock_timestamp();
 PERFORM rental_escalate(r.id,r.billing_pending_since,at);
 IF r.status='ended' THEN RETURN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at); END IF;
 IF r.status<>'billing_pending' THEN RETURN rental_catch_up(p_rental); END IF;
 IF w.balance_minor<>(SELECT coalesce(sum(amount_minor),0) FROM wallet_entries WHERE user_id=r.user_id)
 OR w.balance_minor<w.reserved_minor OR w.reserved_minor<z.amount_minor OR
 w.reserved_minor<>(SELECT coalesce(sum(amount_minor),0) FROM rental_reservations WHERE user_id=r.user_id) THEN
  RETURN jsonb_build_object('id',r.id,'status','billing_pending','paidThrough',r.paid_through);
 END IF;
 IF r.accepted_end_at IS NOT NULL THEN
  -- 待核期间保留实际受理时刻，超过原保障的空窗不计费，亦不把订单回填结束在旧 paid_through。
  IF r.accepted_end_at>r.paid_through THEN
   IF NOT EXISTS(SELECT 1 FROM rental_waived_periods WHERE rental_id=r.id AND starts_at=r.paid_through AND ends_at=r.accepted_end_at) THEN
    INSERT INTO rental_waived_periods(rental_id,starts_at,ends_at,reason)
     VALUES(r.id,r.paid_through,r.accepted_end_at,'账务故障期间无资金保障，不追收');
   END IF;
  END IF;
  RETURN rental_advance(p_rental,NULL,false);
 END IF;
 units:=rental_cost_units(r.id,r.paid_through);
 due:=greatest(0,floor(units/360000000000)::bigint-r.posted_minor);
 IF due>w.balance_minor-w.reserved_minor+z.amount_minor THEN
  RETURN jsonb_build_object('id',r.id,'status','billing_pending','paidThrough',r.paid_through);
 END IF;
 -- 过期保障之后的故障空窗不追收；恢复时从新数据库时刻重新建立保障。
 INSERT INTO rental_waived_periods(rental_id,starts_at,ends_at,reason)
  VALUES(r.id,r.paid_through,at,'账务故障期间无资金保障，不追收');
 UPDATE rental_reservations SET amount_minor=0,updated_at=at WHERE rental_id=r.id;
 UPDATE wallet_accounts SET reserved_minor=reserved_minor-z.amount_minor,updated_at=at WHERE user_id=r.user_id;
 IF due>0 THEN PERFORM rental_post_charge(r.id,r.user_id,due,at); END IF;
 available:=w.balance_minor-w.reserved_minor+z.amount_minor-due;
 SELECT horizon_seconds INTO horizon FROM rental_billing_policy WHERE singleton;
 seconds:=0;
 FOR candidate IN REVERSE horizon..1 LOOP
  future:=ceil(rental_cost_units(r.id,at+candidate*interval '1 second')/360000000000)::bigint-
    (SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id);
  IF future<=available THEN seconds:=candidate; EXIT; END IF;
 END LOOP;
 IF seconds<1 OR future>available THEN
  -- 可用额连下一秒也无法保障：先记最后一次全单舍入，再结束已确证的最后可付秒。
  due:=greatest(0,floor(units/360000000000+0.5)::bigint-(SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id));
  IF due>0 THEN PERFORM rental_post_charge(r.id,r.user_id,due,at+interval '1 microsecond'); END IF;
  UPDATE hourly_rentals SET status='ended',ended_at=paid_through,accounted_through=paid_through,
    end_reason='balance_insufficient',
    exact_cost_minor=units/360000000000,cost_units=units,
    posted_minor=(SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id) WHERE id=r.id;
  UPDATE rental_instances SET run_state='stopped',data_state='retained',retained_until=r.paid_through+interval '15 days' WHERE id=r.instance_id;
  UPDATE rental_allocations SET active=false WHERE rental_id=r.id;
  UPDATE server_capacity SET gpu_occupied=gpu_occupied-r.gpu,cpu_occupied=cpu_occupied-r.cpu,
    memory_gib_occupied=memory_gib_occupied-r.memory_gib,updated_at=at WHERE id=r.server_id;
  UPDATE student_gpu_usage SET occupied_gpu=occupied_gpu-r.gpu,updated_at=at WHERE user_id=r.user_id;
  DELETE FROM catalog_active_price_targets WHERE rental_id=r.id;
  INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES(r.id,'end',at,jsonb_build_object('reason','insufficient_after_recovery'));
  PERFORM rental_close_incident(r.id,at);
  RETURN jsonb_build_object('id',r.id,'status','ended','endedAt',r.paid_through,'postedMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM wallet_transactions WHERE rental_id=r.id));
 END IF;
 UPDATE rental_reservations SET amount_minor=future,updated_at=at WHERE rental_id=r.id;
 UPDATE wallet_accounts SET reserved_minor=reserved_minor+future,updated_at=at WHERE user_id=r.user_id;
 UPDATE hourly_rentals SET status='active',billing_pending_since=NULL,paid_through=at+seconds*interval '1 second',
  accounted_through=at,cost_units=units,exact_cost_minor=units/360000000000,
  posted_minor=(SELECT coalesce(sum(amount_minor),0) FROM wallet_transactions WHERE rental_id=r.id) WHERE id=r.id;
 INSERT INTO rental_audit(rental_id,event,occurred_at,detail)
 VALUES(r.id,'recover',at,jsonb_build_object('waivedFrom',r.paid_through,'waivedUntil',at,'coveredSeconds',seconds,'reservedMinor',future::text));
 PERFORM rental_close_incident(r.id,at);
 result:=jsonb_build_object('id',r.id,'status','active','paidThrough',at+seconds*interval '1 second',
  'waivedFrom',r.paid_through,'waivedUntil',at,'reservedMinor',future::text);
 IF seconds<=(SELECT advance_seconds FROM rental_billing_policy WHERE singleton) THEN RETURN rental_catch_up(p_rental); END IF;
 RETURN result;
END $$;
-- 一个 H 是单次续保的上限；晚到的 Worker 在同一事务逐窗追上，不能留下已过期的 active。
-- 极短可付秒造成有限轮次仍追不上的情况进入待核并保全已有冻结与分配。
CREATE FUNCTION rental_catch_up(p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; state hourly_rentals; step integer; at timestamptz;
BEGIN
 FOR step IN 1..12 LOOP
  result:=rental_advance_step(p_rental,NULL,false);
  SELECT * INTO state FROM hourly_rentals WHERE id=p_rental;
  IF state.status<>'active' OR state.paid_through>clock_timestamp()+
    (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton) THEN RETURN result; END IF;
 END LOOP;
 at:=clock_timestamp();
 UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=coalesce(billing_pending_since,at) WHERE id=p_rental;
 INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES(p_rental,'pending',at,'{"reason":"catch_up_limit"}');
 RETURN jsonb_build_object('id',p_rental,'status','billing_pending','paidThrough',state.paid_through);
END $$;
CREATE FUNCTION rental_advance(p_rental uuid,p_actor uuid,p_end boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_end OR p_actor IS NOT NULL THEN RETURN rental_advance_step(p_rental,p_actor,p_end); END IF;
 RETURN rental_catch_up(p_rental);
END $$;
CREATE FUNCTION rental_end(p_actor uuid,p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_actor IS NULL THEN RAISE EXCEPTION '身份无效' USING ERRCODE='42501'; END IF;
 RETURN rental_advance(p_rental,p_actor,true);
END $$;
CREATE TABLE rental_end_operations (
 key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32), request_hash bytea NOT NULL CHECK(octet_length(request_hash)=32),
 user_id uuid NOT NULL REFERENCES auth_users(id),rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 reason text NOT NULL CHECK(reason IN ('shutdown','terminate')),accepted_at timestamptz NOT NULL,result jsonb NOT NULL,
 PRIMARY KEY(user_id,key_hash)
);
CREATE FUNCTION rental_end_request(p_actor uuid,p_rental uuid,p_reason text,p_key bytea,p_request bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_end_operations; response jsonb; r hourly_rentals; had_prior boolean;
BEGIN
 IF p_actor IS NULL OR p_reason NOT IN ('shutdown','terminate') OR octet_length(p_key)<>32 OR octet_length(p_request)<>32 THEN
  RAISE EXCEPTION '结束参数无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':end:'||encode(p_key,'hex'),0));
 SELECT * INTO prior FROM rental_end_operations WHERE user_id=p_actor AND key_hash=p_key;
 had_prior:=FOUND;
 IF FOUND AND (prior.rental_id<>p_rental OR prior.reason<>p_reason OR prior.request_hash<>p_request) THEN
  RAISE EXCEPTION '结束幂等键冲突' USING ERRCODE='23505'; END IF;
 response:=rental_end(p_actor,p_rental);
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT had_prior AND r.end_reason IS DISTINCT FROM 'balance_insufficient' AND
   NOT EXISTS(SELECT 1 FROM rental_end_operations WHERE rental_id=p_rental) THEN
  UPDATE hourly_rentals SET end_reason=p_reason WHERE id=p_rental;
  r.end_reason:=p_reason;
 END IF;
 IF NOT had_prior THEN
  INSERT INTO rental_end_operations(key_hash,request_hash,user_id,rental_id,reason,accepted_at,result)
   VALUES(p_key,p_request,p_actor,p_rental,p_reason,coalesce(r.accepted_end_at,r.ended_at,clock_timestamp()),response);
 END IF;
 RETURN response||jsonb_build_object('reason',coalesce(r.end_reason,p_reason));
END $$;
CREATE FUNCTION rental_end_result(p_actor uuid,p_key bytea) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN r.status='ended' THEN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at,
  'postedMinor',r.posted_minor::text,'reason',r.end_reason) ELSE o.result||jsonb_build_object('acceptedEndAt',r.accepted_end_at) END
 FROM rental_end_operations o JOIN hourly_rentals r ON r.id=o.rental_id WHERE o.user_id=p_actor AND o.key_hash=p_key
$$;
CREATE FUNCTION rental_incident_read(p_actor uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN RAISE EXCEPTION '仅管理员可查看' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('rentalId',i.rental_id,'severity',i.severity,'openedAt',i.opened_at,
  'assignedTo',i.assigned_to,'ackDeadline',i.ack_deadline,'acknowledgedAt',i.acknowledged_at,'closedAt',i.closed_at,
  'lastReminderBucket',i.last_reminder_bucket,'actions',(SELECT count(*) FROM rental_incident_actions a WHERE a.rental_id=i.rental_id))
  FROM rental_incidents i ORDER BY i.closed_at NULLS FIRST,i.opened_at,i.rental_id LIMIT 100;
END $$;
CREATE FUNCTION rental_incident_ack(p_actor uuid,p_rental uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE incident rental_incidents; at timestamptz:=clock_timestamp();
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN RAISE EXCEPTION '仅管理员可确认' USING ERRCODE='42501'; END IF;
 IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 500 THEN RAISE EXCEPTION '确认说明无效' USING ERRCODE='22023'; END IF;
 SELECT * INTO incident FROM rental_incidents WHERE rental_id=p_rental FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '事件不存在' USING ERRCODE='P0002'; END IF;
 IF incident.acknowledged_at IS NULL THEN
  UPDATE rental_incidents SET assigned_to=p_actor,acknowledged_at=at,updated_at=at WHERE rental_id=p_rental;
  INSERT INTO rental_incident_actions(rental_id,actor_user_id,action,reason,occurred_at)
   VALUES(p_rental,p_actor,'ack',btrim(p_reason),at);
 END IF;
 RETURN jsonb_build_object('rentalId',p_rental,'acknowledgedAt',coalesce(incident.acknowledged_at,at),
  'assignedTo',CASE WHEN incident.acknowledged_at IS NULL THEN p_actor ELSE incident.assigned_to END);
END $$;
CREATE FUNCTION rental_incident_retry(p_actor uuid,p_rental uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN RAISE EXCEPTION '仅管理员可重试' USING ERRCODE='42501'; END IF;
 IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 4 AND 500 THEN RAISE EXCEPTION '处置说明无效' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM rental_incidents WHERE rental_id=p_rental) THEN RAISE EXCEPTION '事件不存在' USING ERRCODE='P0002'; END IF;
 result:=rental_recover(p_rental);
 INSERT INTO rental_incident_actions(rental_id,actor_user_id,action,reason,occurred_at)
  VALUES(p_rental,p_actor,'retry',btrim(p_reason),clock_timestamp());
 RETURN result;
END $$;
CREATE FUNCTION rental_read(p_user uuid,p_id uuid DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id,'instanceId',r.instance_id,'serverId',r.server_id,
 'serverName',c.name,'gpuModel',c.gpu_model,
 'gpu',r.gpu,'cpu',r.cpu,'memoryGiB',r.memory_gib,'storageGiB',r.storage_gib,'status',r.status,
 'entitlementState',CASE WHEN r.status='ended' THEN 'ended' ELSE 'active' END,
 'billingState',CASE r.status WHEN 'billing_pending' THEN 'pending' WHEN 'ended' THEN 'settled' ELSE 'normal' END,
 'runState',i.run_state,'dataState',i.data_state,'entitlementVersion',r.entitlement_version::text,
 'runtimeVersion',i.runtime_version::text,'dataVersion',i.data_version::text,'retainedUntil',i.retained_until,
 'startsAt',r.starts_at,'paidThrough',r.paid_through,'accountedThrough',r.accounted_through,'endedAt',r.ended_at,
 'priceVersionId',r.initial_price_version_id::text,
 'postedMinor',r.posted_minor::text,'reservedMinor',z.amount_minor::text,
 'accruedCost',(rental_cost_units(r.id,greatest(r.starts_at,least(snap.at,r.paid_through,coalesce(r.accepted_end_at,'infinity'::timestamptz))))/36000000000000)::text,
 'costSnapshotAt',snap.at,
 'estimatedHourlyPrice',(SELECT (p.gpu_hourly*r.gpu+p.cpu_hourly*r.cpu+p.memory_gib_hourly*r.memory_gib+p.storage_gib_hourly*r.storage_gib)::text FROM catalog_price_versions p WHERE p.server_id=r.server_id AND p.effective_at<=clock_timestamp() ORDER BY p.effective_at DESC,p.id DESC LIMIT 1),
 'acceptedEndAt',r.accepted_end_at,
 'billingPendingSince',r.billing_pending_since,'endReason',r.end_reason)
 FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_reservations z ON z.rental_id=r.id
 JOIN server_capacity c ON c.id=r.server_id
 CROSS JOIN LATERAL (SELECT clock_timestamp() AS at) snap
 WHERE r.user_id=p_user AND (p_id IS NULL OR r.id=p_id) ORDER BY r.starts_at DESC LIMIT 100
$$;
CREATE FUNCTION rental_reservation_history(p_user uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',e.id,'rentalId',e.rental_id,'deltaMinor',e.delta_minor::text,
  'occurredAt',e.occurred_at,'reason',e.reason)
 FROM rental_reservation_events e WHERE e.user_id=p_user
 ORDER BY e.occurred_at DESC,e.id DESC LIMIT 100
$$;
CREATE FUNCTION rental_purchase_result(p_user uuid,p_key_hash bytea) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT result FROM rental_idempotency WHERE user_id=p_user AND key_hash=p_key_hash
$$;
CREATE FUNCTION rental_prepare_wallet_spend(p_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE due_ids uuid[]; server_ids text[]; sid text; due_id uuid;
BEGIN
 PERFORM quota_lock_account(p_user);
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND
  (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT DISTINCT server_id FROM hourly_rentals WHERE id=ANY(due_ids) ORDER BY server_id) INTO server_ids;
 FOR sid IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=sid FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND
  (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id)
  OR server_ids IS DISTINCT FROM ARRAY(SELECT DISTINCT server_id FROM hourly_rentals WHERE id=ANY(due_ids) ORDER BY server_id)
  THEN RAISE EXCEPTION '待处理租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 FOR due_id IN SELECT unnest(due_ids) LOOP
  IF (SELECT status FROM hourly_rentals WHERE id=due_id)='billing_pending' THEN PERFORM rental_recover(due_id);
  ELSE PERFORM rental_catch_up(due_id); END IF;
 END LOOP;
 RETURN NOT EXISTS(SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND (status='billing_pending' OR
  (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))));
END $$;
CREATE FUNCTION rental_wallet_spend_allowed(p_user uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT NOT EXISTS(SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND (status='billing_pending'
  OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))))
$$;
CREATE TABLE rental_worker_claims (
 rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), lease_until timestamptz NOT NULL,
 attempts bigint NOT NULL DEFAULT 0 CHECK(attempts>=0)
);
CREATE FUNCTION rental_due_ids(p_limit integer) RETURNS TABLE(id uuid,attempt bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE picked uuid; maximum integer:=greatest(0,least(p_limit,100));
BEGIN
 -- 领取只锁任务行；提交领取事务之后，领域命令从配额账户开始按全局锁序重新执行。
 INSERT INTO rental_worker_claims(rental_id,lease_until)
 SELECT r.id,'-infinity'::timestamptz FROM hourly_rentals r
 WHERE (r.status='active' AND r.paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) OR r.status='billing_pending'
 ON CONFLICT(rental_id) DO NOTHING;
 FOR picked IN
  SELECT c.rental_id FROM rental_worker_claims c JOIN hourly_rentals r ON r.id=c.rental_id
  WHERE c.lease_until<=clock_timestamp() AND
   ((r.status='active' AND r.paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) OR r.status='billing_pending')
  ORDER BY r.paid_through,c.rental_id LIMIT maximum FOR UPDATE OF c SKIP LOCKED
 LOOP
  UPDATE rental_worker_claims SET lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1 WHERE rental_id=picked
   RETURNING rental_id,attempts INTO id,attempt;
  RETURN NEXT;
 END LOOP;
END $$;
CREATE FUNCTION rental_release_claim(p_rental uuid,p_attempt bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE rental_worker_claims SET lease_until='-infinity'::timestamptz WHERE rental_id=p_rental AND attempts=p_attempt;
 RETURN FOUND;
END $$;
CREATE FUNCTION rental_mark_worker_failure(p_rental uuid,p_attempt bigint,p_detail text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; at timestamptz; assignee uuid;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM quota_lock_account(r.user_id);
 PERFORM 1 FROM server_capacity WHERE id=r.server_id FOR UPDATE;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM rental_worker_claims WHERE rental_id=p_rental AND attempts=p_attempt) OR
  r.status='ended' OR (r.status='active' AND r.paid_through>clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN RETURN false; END IF;
 at:=clock_timestamp();
 UPDATE hourly_rentals SET status='billing_pending',billing_pending_since=coalesce(billing_pending_since,at) WHERE id=p_rental;
 IF r.status<>'billing_pending' THEN
  INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES(p_rental,'pending',at,
   jsonb_build_object('reason','worker_error','detail',left(coalesce(p_detail,''),500)));
 END IF;
 SELECT u.id INTO assignee FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE ar.role='admin' AND u.disabled_at IS NULL ORDER BY u.id LIMIT 1;
 INSERT INTO rental_incidents(rental_id,opened_at,severity,updated_at,detail,assigned_to,last_reminder_bucket)
 VALUES(p_rental,at,'warning',at,'Worker 账务处理失败，权益已保全，待值班核对',assignee,-1)
 ON CONFLICT(rental_id) DO UPDATE SET closed_at=NULL,updated_at=at,
  detail=excluded.detail,assigned_to=coalesce(rental_incidents.assigned_to,excluded.assigned_to);
 IF r.status<>'billing_pending' THEN
  INSERT INTO rental_incident_actions(rental_id,actor_user_id,action,reason,occurred_at)
  VALUES(p_rental,assignee,'alert','Worker 账务处理失败，已登记待核',at);
 END IF;
 PERFORM rental_escalate(p_rental,coalesce(r.billing_pending_since,at),at);
 RETURN true;
END $$;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gridline_rental_worker') THEN
 CREATE ROLE gridline_rental_worker NOLOGIN; END IF; END $$;
GRANT USAGE ON SCHEMA public TO gridline_rental_worker;
REVOKE ALL ON FUNCTION rental_cost_units(uuid,timestamptz),rental_advance(uuid,uuid,boolean),rental_advance_step(uuid,uuid,boolean),
 rental_end(uuid,uuid),rental_end_request(uuid,uuid,text,bytea,bytea),rental_end_result(uuid,bytea),rental_incident_read(uuid),rental_incident_ack(uuid,uuid,text),rental_incident_retry(uuid,uuid,text),rental_read(uuid,uuid),rental_reservation_history(uuid),rental_purchase_result(uuid,bytea),rental_prepare_wallet_spend(uuid),rental_wallet_spend_allowed(uuid),rental_due_ids(integer),rental_release_claim(uuid,bigint),rental_mark_worker_failure(uuid,bigint,text),rental_recover(uuid),rental_catch_up(uuid),rental_escalate(uuid,timestamptz,timestamptz),rental_close_incident(uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_end(uuid,uuid),rental_end_request(uuid,uuid,text,bytea,bytea),rental_end_result(uuid,bytea),rental_purchase_result(uuid,bytea),rental_read(uuid,uuid),rental_reservation_history(uuid),rental_prepare_wallet_spend(uuid),rental_wallet_spend_allowed(uuid) TO gridline_runtime;
GRANT EXECUTE ON FUNCTION rental_incident_read(uuid),rental_incident_ack(uuid,uuid,text),rental_incident_retry(uuid,uuid,text) TO gridline_runtime;
GRANT EXECUTE ON FUNCTION rental_advance(uuid,uuid,boolean),rental_due_ids(integer),rental_release_claim(uuid,bigint),rental_mark_worker_failure(uuid,bigint,text),rental_recover(uuid) TO gridline_rental_worker;
REVOKE ALL ON TABLE rental_reservation_events,rental_reservation_entries,rental_waived_periods,rental_incidents,rental_incident_actions,rental_worker_claims,rental_end_operations,rental_billing_policy FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_post_charge(uuid,uuid,bigint,timestamptz) FROM PUBLIC;
