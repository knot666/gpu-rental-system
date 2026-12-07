-- Story 9.2，所有核对规则共用一个 MVCC 快照。告警历史与当前冻结分别保存。
CREATE TABLE reconciliation_runs (
 id uuid PRIMARY KEY, actor_id uuid REFERENCES auth_users(id), request_key text NOT NULL UNIQUE,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), findings jsonb NOT NULL
);
CREATE TABLE reconciliation_holds (
 scope_type text NOT NULL CHECK(scope_type IN ('user','server')), scope_id text NOT NULL,
 run_id uuid NOT NULL REFERENCES reconciliation_runs(id), PRIMARY KEY(scope_type,scope_id)
);
CREATE TABLE reconciliation_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid REFERENCES auth_users(id),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), action text NOT NULL,
 reason text NOT NULL, evidence jsonb NOT NULL
);
CREATE TRIGGER reconciliation_runs_immutable BEFORE UPDATE OR DELETE ON reconciliation_runs
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER reconciliation_actions_immutable BEFORE UPDATE OR DELETE ON reconciliation_actions
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

CREATE FUNCTION reconciliation_findings()
RETURNS TABLE(rule text,scope_type text,scope_id text,object_id text,expected text,actual text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH checks AS (
 SELECT 'wallet_balance'::text rule,'user'::text scope_type,a.user_id::text scope_id,a.user_id::text object_id,
   (SELECT coalesce(sum(e.amount_minor),0)::text FROM wallet_entries e WHERE e.user_id=a.user_id) expected,
   a.balance_minor::text actual FROM wallet_accounts a
 UNION ALL
 SELECT 'wallet_reserved','user',a.user_id::text,a.user_id::text,
   (SELECT coalesce(sum(r.amount_minor),0)::text FROM rental_reservations r WHERE r.user_id=a.user_id),a.reserved_minor::text FROM wallet_accounts a
 UNION ALL
 SELECT 'wallet_sequence','user',a.user_id::text,a.user_id::text,
   (SELECT count(*)::text FROM wallet_transactions t WHERE t.target_user_id=a.user_id),a.last_sequence::text FROM wallet_accounts a
 UNION ALL
 SELECT 'ledger_pair','user',t.target_user_id::text,t.id::text,'true',
   (count(e.*)=2 AND coalesce(sum(e.amount_minor),0)=0 AND
     coalesce(max(e.amount_minor) FILTER(WHERE e.side='wallet'),0)=
       CASE WHEN t.kind IN ('initial_grant','daily_refund') THEN t.amount_minor
       WHEN t.kind='reversal' THEN -(SELECT x.amount_minor FROM wallet_entries x WHERE x.transaction_id=t.original_transaction_id AND x.side='wallet')
       ELSE -t.amount_minor END)::text
 FROM wallet_transactions t LEFT JOIN wallet_entries e ON e.transaction_id=t.id GROUP BY t.id
 UNION ALL
 SELECT 'ledger_audit','user',t.target_user_id::text,t.id::text,'true',
   (EXISTS(SELECT 1 FROM wallet_audit a JOIN wallet_entries e ON e.transaction_id=a.transaction_id AND e.side='wallet'
     WHERE a.transaction_id=t.id AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
       AND a.reason=t.reason AND a.occurred_at=t.occurred_at AND e.user_id=t.target_user_id
       AND a.balance_after_minor=a.balance_before_minor+e.amount_minor
       AND a.balance_before_minor=coalesce((SELECT sum(w.amount_minor) FROM wallet_transactions p JOIN wallet_entries w
         ON w.transaction_id=p.id AND w.side='wallet' WHERE p.target_user_id=t.target_user_id AND p.wallet_sequence<t.wallet_sequence),0))
    AND EXISTS(SELECT 1 FROM wallet_idempotency k WHERE k.transaction_id=t.id))::text FROM wallet_transactions t
 UNION ALL
 SELECT 'reservation_order','user',r.user_id::text,r.id::text,'true',
   (EXISTS(SELECT 1 FROM rental_reservations z WHERE z.rental_id=r.id AND z.user_id=r.user_id
      AND (r.status<>'ended' AND r.rental_mode<>'day' OR z.amount_minor=0))
    AND coalesce((SELECT sum(e.delta_minor) FROM rental_reservation_events e WHERE e.rental_id=r.id),0)
      =coalesce((SELECT amount_minor FROM rental_reservations z WHERE z.rental_id=r.id),-1))::text FROM hourly_rentals r
 UNION ALL
 SELECT 'reservation_pair','user',e.user_id::text,e.id::text,'true',
   (EXISTS(SELECT 1 FROM rental_reservation_entries a JOIN rental_reservation_entries b USING(event_id)
     WHERE a.event_id=e.id AND a.side='available' AND b.side='reserved'
       AND a.amount_minor=-e.delta_minor AND b.amount_minor=e.delta_minor))::text FROM rental_reservation_events e
 UNION ALL
 SELECT 'capacity','server',c.id,c.id,
   jsonb_build_array(b.gpu+coalesce(sum(a.gpu) FILTER(WHERE a.active),0),
    b.cpu+coalesce(sum(a.cpu) FILTER(WHERE a.active),0),
    b.memory_gib+coalesce(sum(a.memory_gib) FILTER(WHERE a.active),0),
    b.storage_gib+coalesce(sum(a.storage_gib) FILTER(WHERE a.storage_holder),0))::text,
   jsonb_build_array(c.gpu_occupied,c.cpu_occupied,c.memory_gib_occupied,c.storage_gib_occupied)::text
 FROM server_capacity c JOIN rental_capacity_baseline b ON b.server_id=c.id
 LEFT JOIN rental_allocations a ON a.server_id=c.id GROUP BY c.id,b.gpu,b.cpu,b.memory_gib,b.storage_gib
 UNION ALL
 SELECT 'allocation','user',r.user_id::text,r.id::text,'true',
   EXISTS(SELECT 1 FROM rental_allocations a WHERE a.rental_id=r.id
     AND ROW(a.instance_id,a.server_id,a.gpu,a.cpu,a.memory_gib,a.storage_gib,a.active)
      =ROW(r.instance_id,r.server_id,r.gpu,r.cpu,r.memory_gib,r.storage_gib,r.status<>'ended'))::text FROM hourly_rentals r
 UNION ALL
 SELECT 'quota_occupied','user',owners.user_id::text,owners.user_id::text,
   (SELECT coalesce(sum(r.gpu),0)::text FROM hourly_rentals r WHERE r.user_id=owners.user_id AND r.status<>'ended'),coalesce(u.occupied_gpu::text,'0')
 FROM (SELECT user_id FROM student_gpu_usage UNION SELECT user_id FROM hourly_rentals) owners
 LEFT JOIN student_gpu_usage u USING(user_id)
 UNION ALL
 SELECT 'storage_holder','user',i.user_id::text,i.id::text,CASE WHEN i.data_state='cleaned' THEN '0' ELSE '1' END,
   (SELECT count(*)::text FROM rental_allocations a WHERE a.instance_id=i.id AND a.storage_holder) FROM rental_instances i
 UNION ALL
 SELECT 'instance_right','user',i.user_id::text,i.id::text,'true',
   ((i.data_state='active_data')=EXISTS(SELECT 1 FROM hourly_rentals r WHERE r.instance_id=i.id AND r.status<>'ended')
    AND (i.data_state<>'retained' OR (i.run_state='stopped' AND i.retained_until IS NOT NULL)))::text FROM rental_instances i
 UNION ALL
 SELECT 'rental_charges','user',r.user_id::text,r.id::text,
   CASE WHEN r.rental_mode='day' AND r.status<>'ended' THEN '0' WHEN r.rental_mode='day' THEN coalesce((SELECT sum(e.amount_minor) FROM rental_day_recognition_entries e WHERE e.rental_id=r.id AND e.account='revenue'),0)::text
    ELSE coalesce((SELECT sum(t.amount_minor) FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='rental_charge'),0)::text END,r.posted_minor::text
 FROM hourly_rentals r
 UNION ALL
 SELECT 'hour_rounding','user',r.user_id::text,r.id::text,
   CASE WHEN r.status='ended' THEN round(r.cost_units/360000000000)::text ELSE floor(r.cost_units/360000000000)::text END,r.posted_minor::text
 FROM hourly_rentals r WHERE r.rental_mode<>'day'
 UNION ALL
 SELECT 'day_blocks','user',r.user_id::text,r.id::text,'true',
   ((SELECT count(*) FROM rental_day_blocks b WHERE b.rental_id=r.id)=r.day_count
    AND NOT EXISTS(SELECT 1 FROM rental_day_blocks b WHERE b.rental_id=r.id AND
      (b.starts_at<>r.starts_at+(b.day_index-1)*interval '86400 seconds' OR b.ends_at<>b.starts_at+interval '86400 seconds'
       OR b.price_version_id<>r.initial_price_version_id OR b.daily_price<>r.daily_price OR b.day_index>r.day_count
       OR b.amount_minor<>round(r.daily_price*b.day_index*100)-round(r.daily_price*(b.day_index-1)*100)))
    AND r.prepaid_minor=coalesce((SELECT sum(t.amount_minor) FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='daily_prepay'),0)
    AND r.refunded_minor=coalesce((SELECT sum(t.amount_minor) FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='daily_refund'),0)
    AND (r.status<>'ended' OR r.posted_minor+r.refunded_minor=r.prepaid_minor))::text FROM hourly_rentals r WHERE r.rental_mode='day'
 UNION ALL
 SELECT 'day_recognition','user',r.user_id::text,r.id::text,'true',
   (NOT EXISTS(SELECT 1 FROM rental_day_blocks b WHERE b.rental_id=r.id AND
    ((b.amount_minor>0 AND (b.day_index=1 OR EXISTS(SELECT 1 FROM rental_day_recognition_entries e WHERE e.rental_id=b.rental_id AND e.day_index=b.day_index)))
     AND NOT EXISTS(SELECT 1 FROM rental_day_recognition_entries a JOIN rental_day_recognition_entries z USING(rental_id,day_index)
      WHERE a.rental_id=b.rental_id AND a.day_index=b.day_index AND a.account='revenue' AND z.account='deferred'
       AND a.amount_minor=b.amount_minor AND z.amount_minor=-b.amount_minor AND a.occurred_at=b.starts_at AND z.occurred_at=b.starts_at))))::text
 FROM hourly_rentals r WHERE r.rental_mode='day'
 UNION ALL
 SELECT 'image_usage','user',a.user_id::text,a.user_id::text,
   (SELECT coalesce(sum(i.size_gib),0)::text FROM private_images i WHERE i.user_id=a.user_id AND i.deleted_at IS NULL),a.used_gib::text FROM image_accounts a
 UNION ALL
 SELECT 'image_charges','user',a.user_id::text,a.user_id::text,
   (SELECT coalesce(sum(p.charged_minor),0)::text FROM image_billing_periods p WHERE p.user_id=a.user_id),a.charged_minor::text FROM image_accounts a
 UNION ALL
 SELECT 'image_period','user',p.user_id::text,p.id::text,'true',
   (abs(p.carry_before+p.used_gib*p.rate_minor_per_gib_hour*extract(epoch FROM p.ends_at-p.starts_at)/3600
      -p.charged_minor-p.waived_units-p.carry_after)<0.000000001
    AND p.charged_minor=coalesce((SELECT sum(t.amount_minor) FROM wallet_transactions t WHERE t.image_billing_period_id=p.id AND t.kind='image_charge'),0))::text
 FROM image_billing_periods p
 )
 SELECT * FROM checks WHERE expected IS DISTINCT FROM actual ORDER BY scope_type,scope_id,rule,object_id
$$;

CREATE FUNCTION reconciliation_assert_open(p_user uuid,p_server text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM reconciliation_holds WHERE (scope_type='user' AND scope_id=p_user::text)
   OR (scope_type='server' AND scope_id=p_server)) THEN
  RAISE EXCEPTION '对账差异待核，保留已有权益并暂停受影响操作' USING ERRCODE='55000';
 END IF;
END $$;

CREATE FUNCTION reconciliation_run(p_actor uuid,p_key text,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior reconciliation_runs; rid uuid:=gen_random_uuid(); evidence jsonb;
BEGIN
 IF p_actor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
   WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN RAISE EXCEPTION '仅管理员可对账' USING ERRCODE='42501'; END IF;
 IF length(p_key) NOT BETWEEN 8 AND 128 OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '对账参数无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('reconciliation-command:'||p_key,0));
 SELECT * INTO prior FROM reconciliation_runs WHERE request_key=p_key;
 IF FOUND THEN
  IF prior.actor_id IS DISTINCT FROM p_actor OR prior.reason<>p_reason THEN RAISE EXCEPTION '幂等冲突' USING ERRCODE='23505'; END IF;
  RETURN to_jsonb(prior);
 END IF;
 -- 全局 gate 只在扫描时独占。持久冻结按用户/服务器作用，未受影响用户仍可购买。
 PERFORM pg_advisory_xact_lock(920029);
 SELECT coalesce(jsonb_agg(to_jsonb(f)),'[]') INTO evidence FROM reconciliation_findings() f;
 INSERT INTO reconciliation_runs(id,actor_id,request_key,reason,findings) VALUES(rid,p_actor,p_key,p_reason,evidence);
 INSERT INTO reconciliation_actions(actor_id,action,reason,evidence)
 SELECT p_actor,'release',p_reason,to_jsonb(h) FROM reconciliation_holds h
 WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(evidence) f WHERE f->>'scope_type'=h.scope_type AND f->>'scope_id'=h.scope_id);
 DELETE FROM reconciliation_holds h WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(evidence) f
  WHERE f->>'scope_type'=h.scope_type AND f->>'scope_id'=h.scope_id);
 INSERT INTO reconciliation_holds(scope_type,scope_id,run_id)
 SELECT DISTINCT f->>'scope_type',f->>'scope_id',rid FROM jsonb_array_elements(evidence) f
 ON CONFLICT(scope_type,scope_id) DO UPDATE SET run_id=EXCLUDED.run_id;
 RETURN (SELECT to_jsonb(r) FROM reconciliation_runs r WHERE id=rid);
END $$;

ALTER FUNCTION rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer,uuid,uuid) RENAME TO reconciliation_purchase_core;
CREATE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea,p_days integer,p_restore uuid,p_image uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE replay jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||':purchase:'||encode(p_key_hash,'hex'),0));
 replay:=rental_purchase_replay(p_user,p_key_hash,p_request_hash);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 PERFORM pg_advisory_xact_lock_shared(920029);
 PERFORM reconciliation_assert_open(p_user,p_server);
 RETURN reconciliation_purchase_core(p_user,p_server,p_gpu,p_cpu,p_memory,p_storage,p_price_version,p_template_version,p_key_hash,p_request_hash,p_days,p_restore,p_image);
END $$;
REVOKE ALL ON FUNCTION reconciliation_purchase_core(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer,uuid,uuid) FROM PUBLIC,gridline_runtime,gridline_rental_worker;
ALTER FUNCTION private_image_save(uuid,uuid,text,bytea,bytea) RENAME TO reconciliation_image_save_core;
CREATE FUNCTION private_image_save(p_user uuid,p_instance uuid,p_name text,p_key bytea,p_request bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE replay jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||':image-save:'||encode(p_key,'hex'),0));
 replay:=private_image_save_replay(p_user,p_key,p_request);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 PERFORM pg_advisory_xact_lock_shared(920029);
 PERFORM reconciliation_assert_open(p_user,(SELECT server_id FROM rental_instances WHERE id=p_instance));
 RETURN reconciliation_image_save_core(p_user,p_instance,p_name,p_key,p_request);
END $$;
REVOKE ALL ON FUNCTION reconciliation_image_save_core(uuid,uuid,text,bytea,bytea) FROM PUBLIC,gridline_runtime,gridline_rental_worker;

-- 自动释放/计费事务遇到持久冻结时整体回滚。保持订单、容量、配额和原始权益。
CREATE FUNCTION reconciliation_protect_rights() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='hourly_rentals' THEN
  IF OLD.status<>'ended' AND (NEW.status='ended' OR NEW.posted_minor<>OLD.posted_minor OR NEW.paid_through<>OLD.paid_through) THEN
   PERFORM reconciliation_assert_open(OLD.user_id,OLD.server_id);
  END IF;
 ELSIF TG_TABLE_NAME='rental_instances' THEN
  IF NEW.data_state='cleaned' AND OLD.data_state<>'cleaned' THEN PERFORM reconciliation_assert_open(OLD.user_id,OLD.server_id); END IF;
 ELSIF TG_TABLE_NAME='image_accounts' THEN
  IF NEW.charged_minor<>OLD.charged_minor THEN PERFORM reconciliation_assert_open(OLD.user_id); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reconciliation_rental_protect BEFORE UPDATE ON hourly_rentals FOR EACH ROW EXECUTE FUNCTION reconciliation_protect_rights();
CREATE TRIGGER reconciliation_retention_protect BEFORE UPDATE ON rental_instances FOR EACH ROW EXECUTE FUNCTION reconciliation_protect_rights();
CREATE TRIGGER reconciliation_image_protect BEFORE UPDATE ON image_accounts FOR EACH ROW EXECUTE FUNCTION reconciliation_protect_rights();

-- 新聚合约束覆盖父子 I/U/D，检查事务最终态；既有不可变触发器继续防止历史改写。
CREATE FUNCTION reconciliation_constraint() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE row_data jsonb; owner_id text; server_id text; bad record; related uuid; rules text[];
BEGIN
 rules:=CASE
  WHEN TG_TABLE_NAME='wallet_accounts' THEN ARRAY['wallet_balance','wallet_reserved','wallet_sequence']
  WHEN TG_TABLE_NAME IN ('wallet_transactions','wallet_entries','wallet_audit','wallet_idempotency') THEN ARRAY['ledger_pair','ledger_audit','wallet_balance','wallet_sequence','rental_charges','day_blocks','image_period']
  WHEN TG_TABLE_NAME='rental_reservations' THEN ARRAY['wallet_reserved','reservation_order']
  WHEN TG_TABLE_NAME IN ('rental_reservation_events','rental_reservation_entries') THEN ARRAY['reservation_pair','reservation_order']
  WHEN TG_TABLE_NAME='hourly_rentals' THEN ARRAY['allocation','quota_occupied','instance_right','rental_charges','hour_rounding','day_blocks','day_recognition','reservation_order']
  WHEN TG_TABLE_NAME='rental_allocations' THEN ARRAY['capacity','allocation','storage_holder']
  WHEN TG_TABLE_NAME='server_capacity' THEN ARRAY['capacity']
  WHEN TG_TABLE_NAME='student_gpu_usage' THEN ARRAY['quota_occupied']
  WHEN TG_TABLE_NAME='rental_instances' THEN ARRAY['storage_holder','instance_right']
  WHEN TG_TABLE_NAME IN ('rental_day_blocks','rental_day_recognition_entries') THEN ARRAY['day_blocks','day_recognition','rental_charges']
  ELSE ARRAY['image_usage','image_charges','image_period'] END;
 FOR row_data IN SELECT data FROM (VALUES(to_jsonb(OLD)),(to_jsonb(NEW))) x(data) WHERE data IS NOT NULL LOOP
  owner_id:=coalesce(row_data->>'user_id',row_data->>'target_user_id');
  server_id:=row_data->>'server_id';
  IF TG_TABLE_NAME='server_capacity' THEN server_id:=row_data->>'id'; END IF;
  IF owner_id IS NULL AND row_data->>'transaction_id' IS NOT NULL THEN
   SELECT target_user_id::text INTO owner_id FROM wallet_transactions WHERE id=(row_data->>'transaction_id')::uuid;
  END IF;
  related:=(row_data->>'rental_id')::uuid;
  IF related IS NOT NULL THEN SELECT r.user_id::text,r.server_id INTO owner_id,server_id FROM hourly_rentals r WHERE r.id=related; END IF;
  IF row_data->>'event_id' IS NOT NULL THEN SELECT e.user_id::text INTO owner_id FROM rental_reservation_events e WHERE e.id=(row_data->>'event_id')::uuid; END IF;
  SELECT * INTO bad FROM reconciliation_findings() f WHERE f.rule=ANY(rules)
   AND ((f.scope_type='user' AND f.scope_id=owner_id) OR (f.scope_type='server' AND f.scope_id=server_id)) LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '聚合约束失败 % %',bad.rule,bad.object_id USING ERRCODE='23514'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
DO $$
DECLARE table_name text;
BEGIN
 FOREACH table_name IN ARRAY ARRAY['wallet_accounts','wallet_transactions','wallet_entries','wallet_audit','wallet_idempotency',
  'rental_reservations','rental_reservation_events','rental_reservation_entries','hourly_rentals','rental_allocations','server_capacity',
  'student_gpu_usage','rental_instances','rental_day_blocks','rental_day_recognition_entries','image_accounts','image_billing_periods','private_images'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER zz_reconciliation_complete AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reconciliation_constraint()',table_name);
 END LOOP;
END $$;

CREATE TABLE operational_events (
 id uuid PRIMARY KEY, occurred_at timestamptz NOT NULL, component text NOT NULL,
 operation text NOT NULL, request_id text, outcome text NOT NULL, duration_ms integer,
 error_code text, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE TRIGGER operational_events_immutable BEFORE UPDATE OR DELETE ON operational_events
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE INDEX operational_events_time ON operational_events(occurred_at DESC);
CREATE TABLE operational_heartbeats (
 component text PRIMARY KEY, seen_at timestamptz NOT NULL, last_success_at timestamptz,
 lag_seconds numeric NOT NULL DEFAULT 0, detail jsonb NOT NULL DEFAULT '{}'
);
CREATE FUNCTION operational_record(p_event jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 INSERT INTO operational_events(id,occurred_at,component,operation,request_id,outcome,duration_ms,error_code,detail)
 VALUES((p_event->>'id')::uuid,(p_event->>'occurredAt')::timestamptz,p_event->>'component',p_event->>'operation',
   p_event->>'requestId',p_event->>'outcome',(p_event->>'durationMs')::integer,p_event->>'errorCode',coalesce(p_event->'detail','{}'))
 ON CONFLICT(id) DO NOTHING
$$;
CREATE FUNCTION operational_heartbeat(p_component text,p_success boolean,p_detail jsonb DEFAULT '{}') RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE lag numeric;
BEGIN
 SELECT greatest(0,extract(epoch FROM clock_timestamp()-min(due))) INTO lag FROM (
  SELECT CASE WHEN r.rental_mode='day' THEN least(r.scheduled_end_at,
    coalesce((SELECT min(b.starts_at) FROM rental_day_blocks b WHERE b.rental_id=r.id AND b.day_index>1 AND b.amount_minor>0
      AND NOT EXISTS(SELECT 1 FROM rental_day_recognition_entries e WHERE e.rental_id=b.rental_id AND e.day_index=b.day_index AND e.account='revenue')),
      r.scheduled_end_at))
    WHEN r.status='billing_pending' THEN coalesce(r.billing_pending_since,r.paid_through)
    ELSE r.paid_through-(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton) END due
  FROM hourly_rentals r WHERE r.status<>'ended' AND p_component='rental'
  UNION ALL SELECT billed_through+interval '1 minute' FROM image_accounts WHERE used_gib>0 AND frozen_at IS NULL AND p_component='image'
  UNION ALL SELECT retained_until FROM rental_instances WHERE data_state='retained' AND p_component='retention'
  UNION ALL SELECT e.available_at FROM notice_events e JOIN notice_outbox o ON o.event_id=e.id
    WHERE o.state IN ('pending','sending','failed') AND p_component='notice'
  UNION ALL SELECT coalesce((SELECT max(s.sampled_at) FROM monitor_samples s WHERE s.rental_id=r.id),r.starts_at)+interval '30 seconds'
    FROM hourly_rentals r WHERE r.status='active' AND r.rental_mode='hour' AND p_component='monitor'
 ) pending;
 INSERT INTO operational_heartbeats(component,seen_at,last_success_at,lag_seconds,detail)
 VALUES(p_component,clock_timestamp(),CASE WHEN p_success THEN clock_timestamp() END,coalesce(lag,0),p_detail)
 ON CONFLICT(component) DO UPDATE SET seen_at=EXCLUDED.seen_at,
  last_success_at=CASE WHEN p_success THEN EXCLUDED.seen_at ELSE operational_heartbeats.last_success_at END,
  lag_seconds=EXCLUDED.lag_seconds,detail=p_detail;
END $$;

REVOKE ALL ON FUNCTION reconciliation_findings(),reconciliation_assert_open(uuid,text),reconciliation_run(uuid,text,text),
 reconciliation_constraint(),reconciliation_protect_rights(),operational_record(jsonb),operational_heartbeat(text,boolean,jsonb),
 rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer,uuid,uuid),private_image_save(uuid,uuid,text,bytea,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reconciliation_findings(),reconciliation_run(uuid,text,text),operational_record(jsonb),operational_heartbeat(text,boolean,jsonb) TO gridline_runtime,gridline_rental_worker;
GRANT EXECUTE ON FUNCTION operational_record(jsonb),operational_heartbeat(text,boolean,jsonb) TO gridline_notice_worker,gridline_retention_worker;
GRANT EXECUTE ON FUNCTION rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer,uuid,uuid),private_image_save(uuid,uuid,text,bytea,bytea) TO gridline_runtime;
GRANT SELECT ON reconciliation_runs,reconciliation_holds,reconciliation_actions,operational_events,operational_heartbeats TO gridline_runtime;

CREATE OR REPLACE FUNCTION wallet_verify_transaction() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE tx uuid;
BEGIN
 IF TG_TABLE_NAME='wallet_transactions' THEN tx:=NEW.id; ELSE tx:=NEW.transaction_id; END IF;
 IF NOT EXISTS (
  SELECT 1 FROM wallet_transactions t
  JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
  JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
  JOIN wallet_audit a ON a.transaction_id=t.id JOIN wallet_idempotency i ON i.transaction_id=t.id
  LEFT JOIN wallet_transactions o ON o.id=t.original_transaction_id
  LEFT JOIN wallet_entries oe ON oe.transaction_id=o.id AND oe.side='wallet'
  LEFT JOIN image_billing_periods b ON b.id=t.image_billing_period_id
  WHERE t.id=tx AND w.user_id=t.target_user_id AND p.user_id IS NULL
   AND w.amount_minor=CASE WHEN t.kind IN ('initial_grant','daily_refund') THEN t.amount_minor
       WHEN t.kind='reversal' THEN -oe.amount_minor ELSE -t.amount_minor END
   AND p.amount_minor=-w.amount_minor AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
   AND a.reason=t.reason AND a.occurred_at=t.occurred_at AND a.balance_after_minor=a.balance_before_minor+w.amount_minor
   AND (t.kind<>'image_charge' OR (b.user_id=t.target_user_id AND b.charged_minor=t.amount_minor))
   AND (t.kind<>'reversal' OR (o.kind<>'reversal' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
 ) THEN RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION reconciliation_repair(p_actor uuid,p_key text,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_state jsonb; after_state jsonb; result jsonb; row_id record;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_actor
  AND u.disabled_at IS NULL AND r.role='admin') THEN RAISE EXCEPTION '仅管理员可修复' USING ERRCODE='42501'; END IF;
 IF length(btrim(p_reason)) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION '修复原因无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('reconciliation-command:'||p_key,0));
 IF EXISTS(SELECT 1 FROM reconciliation_runs WHERE request_key=p_key) THEN RETURN reconciliation_run(p_actor,p_key,p_reason); END IF;
 PERFORM pg_advisory_xact_lock(920029);
 -- 与领域命令同序锁定所有推导源。支持并发 Worker，通过锁后重新读取消除旧快照。
 PERFORM 1 FROM quota_accounts ORDER BY user_id FOR UPDATE;
 PERFORM 1 FROM server_capacity ORDER BY id FOR UPDATE;
 PERFORM 1 FROM hourly_rentals ORDER BY id FOR UPDATE;
 PERFORM 1 FROM student_gpu_usage ORDER BY user_id FOR UPDATE;
 PERFORM 1 FROM wallet_accounts ORDER BY user_id FOR UPDATE;
 PERFORM 1 FROM image_accounts ORDER BY user_id FOR UPDATE;
 SELECT coalesce(jsonb_agg(to_jsonb(f)),'[]') INTO before_state FROM reconciliation_findings() f;
 IF EXISTS(SELECT 1 FROM reconciliation_findings() WHERE rule NOT IN
  ('wallet_balance','wallet_reserved','wallet_sequence','capacity','quota_occupied','image_usage')) THEN
  RAISE EXCEPTION '权威历史存在差异，须保留证据并使用已验证备份恢复' USING ERRCODE='55000';
 END IF;
 FOR row_id IN SELECT * FROM reconciliation_findings() LOOP
  IF row_id.rule IN ('wallet_balance','wallet_reserved','wallet_sequence') THEN
   UPDATE wallet_accounts a SET balance_minor=(SELECT coalesce(sum(e.amount_minor),0) FROM wallet_entries e WHERE e.user_id=a.user_id),
    reserved_minor=(SELECT coalesce(sum(z.amount_minor),0) FROM rental_reservations z WHERE z.user_id=a.user_id),
    last_sequence=(SELECT count(*) FROM wallet_transactions t WHERE t.target_user_id=a.user_id)
   WHERE a.user_id=row_id.scope_id::uuid;
  ELSIF row_id.rule='capacity' THEN
   UPDATE server_capacity SET gpu_occupied=(row_id.expected::jsonb->>0)::integer,cpu_occupied=(row_id.expected::jsonb->>1)::integer,
    memory_gib_occupied=(row_id.expected::jsonb->>2)::integer,storage_gib_occupied=(row_id.expected::jsonb->>3)::integer WHERE id=row_id.scope_id;
  ELSIF row_id.rule='quota_occupied' THEN
   INSERT INTO student_gpu_usage(user_id,occupied_gpu) VALUES(row_id.scope_id::uuid,row_id.expected::integer)
    ON CONFLICT(user_id) DO UPDATE SET occupied_gpu=EXCLUDED.occupied_gpu;
  ELSIF row_id.rule='image_usage' THEN UPDATE image_accounts SET used_gib=row_id.expected::integer WHERE user_id=row_id.scope_id::uuid;
  END IF;
 END LOOP;
 SELECT coalesce(jsonb_agg(to_jsonb(f)),'[]') INTO after_state FROM reconciliation_findings() f;
 IF after_state<>'[]' THEN RAISE EXCEPTION '修复后仍有差异' USING ERRCODE='55000'; END IF;
 INSERT INTO reconciliation_actions(actor_id,action,reason,evidence) VALUES(p_actor,'repair',p_reason,
  jsonb_build_object('before',before_state,'after',after_state,'requestKey',p_key));
 result:=reconciliation_run(p_actor,p_key,p_reason);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION reconciliation_repair(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reconciliation_repair(uuid,text,text) TO gridline_runtime;

-- 保留原订单毛额，独立显示补偿净支出；镜像账单同样关联反向流水。
ALTER FUNCTION billing_detail(uuid,text) RENAME TO billing_detail_before_reconciliation;
CREATE FUNCTION billing_detail(p_user uuid,p_id text) RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; corrections jsonb; delta bigint;
BEGIN
 result:=billing_detail_before_reconciliation(p_user,p_id);
 IF result IS NULL THEN RETURN NULL; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,'amountMinor',e.amount_minor::text,
   'occurredAt',t.occurred_at,'reason',t.reason,'originalTransactionId',t.original_transaction_id) ORDER BY t.occurred_at,t.id),'[]'),
   coalesce(sum(e.amount_minor),0) INTO corrections,delta
 FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
 JOIN wallet_transactions o ON o.id=t.original_transaction_id
 WHERE t.target_user_id=p_user AND CASE WHEN p_id LIKE 'image-%'
  THEN o.image_billing_period_id=substring(p_id FROM 7)::bigint ELSE o.rental_id=p_id::uuid END;
 IF p_id LIKE 'image-%' THEN result:=jsonb_set(result,'{transactions}',result->'transactions'||corrections); END IF;
 RETURN result||jsonb_build_object('corrections',corrections,'compensationMinor',delta::text,
  'netChargedMinor',((result->>'chargedMinor')::bigint-delta)::text);
END $$;
REVOKE ALL ON FUNCTION billing_detail(uuid,text),billing_detail_before_reconciliation(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_detail(uuid,text) TO gridline_runtime;

-- 在领域函数首个业务行锁之前取得共享 gate。内部嵌套调用复用本事务锁。
-- 包括 API 的到期准备、结束/恢复，以及 Worker 的计费、回收和保留清理入口。
DO $$
DECLARE target record; definition text;
BEGIN
 FOR target IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE n.nspname='public' AND l.lanname='plpgsql' AND p.provolatile='v' AND p.prorettype<>'trigger'::regtype
   AND (p.proname LIKE 'rental_%' OR p.proname LIKE 'image_%' OR p.proname LIKE 'private_image_%'
     OR p.proname LIKE 'retention_%' OR p.proname='monitor_process')
   AND p.proname NOT IN ('rental_purchase','private_image_save') LOOP
  definition:=pg_get_functiondef(target.oid);
  definition:=regexp_replace(definition,'\mBEGIN\M','BEGIN PERFORM pg_advisory_xact_lock_shared(920029);','i');
  EXECUTE definition;
 END LOOP;
END $$;

