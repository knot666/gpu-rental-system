-- Story 9.3 限定原因、锁后授权复核及可复算紧急退款。
ALTER TABLE hourly_rentals DROP CONSTRAINT hourly_rentals_end_reason_check;
ALTER TABLE hourly_rentals ADD CONSTRAINT hourly_rentals_end_reason_check
 CHECK(end_reason IN ('shutdown','terminate','balance_insufficient','expired','idle_reclaimed','emergency'));

CREATE TABLE rental_emergency_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 rental_id uuid NOT NULL UNIQUE REFERENCES hourly_rentals(id),
 actor_user_id uuid NOT NULL REFERENCES auth_users(id),
 category text NOT NULL CHECK(category IN ('security_incident','severe_state_error','platform_failure')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 evidence text NOT NULL CHECK(length(btrim(evidence)) BETWEEN 1 AND 2000),
 request_id uuid NOT NULL,
 occurred_at timestamptz NOT NULL,
 before_state jsonb NOT NULL,
 after_state jsonb NOT NULL,
 refund_breakdown jsonb NOT NULL,
 revenue_refund_minor bigint NOT NULL CHECK(revenue_refund_minor>=0),
 future_refund_minor bigint NOT NULL CHECK(future_refund_minor>=0)
);
CREATE TABLE rental_emergency_keys (
 actor_user_id uuid NOT NULL REFERENCES auth_users(id), key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
 request_hash bytea NOT NULL CHECK(octet_length(request_hash)=32), rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 result jsonb NOT NULL, PRIMARY KEY(actor_user_id,key_hash)
);
CREATE TRIGGER rental_emergency_actions_immutable BEFORE UPDATE OR DELETE ON rental_emergency_actions
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER rental_emergency_keys_immutable BEFORE UPDATE OR DELETE ON rental_emergency_keys
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

CREATE FUNCTION rental_admin_metadata(p_actor uuid,p_id uuid,p_cursor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN
  RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501';
 END IF;
 SELECT coalesce(jsonb_agg(value ORDER BY starts_at DESC,id DESC),'[]') INTO result FROM (
  SELECT r.starts_at,r.id,jsonb_build_object('id',r.id,'instanceId',r.instance_id,'userId',r.user_id,
   'serverId',r.server_id,'mode',r.rental_mode,'status',r.status,'gpu',r.gpu,'cpu',r.cpu,
   'memoryGiB',r.memory_gib,'storageGiB',r.storage_gib,'runState',i.run_state,'dataState',i.data_state,
   'startsAt',r.starts_at,'scheduledEndAt',r.scheduled_end_at,'endedAt',r.ended_at,'endReason',r.end_reason,
   'postedMinor',r.posted_minor::text,'refundedMinor',r.refunded_minor::text,
   'category',a.category,'reason',a.reason,'evidence',a.evidence,'actorUserId',a.actor_user_id,
   'refundBreakdown',a.refund_breakdown,
   'audit',CASE WHEN p_id IS NOT NULL AND a.id IS NOT NULL THEN jsonb_build_object(
     'id',a.id,'occurredAt',a.occurred_at,
     'before',jsonb_build_object('status',a.before_state->>'status',
       'runState',a.before_state#>>'{instance,run_state}','dataState',a.before_state#>>'{instance,data_state}'),
     'after',jsonb_build_object('status',a.after_state->>'status',
       'runState',a.after_state#>>'{instance,run_state}','dataState',a.after_state#>>'{instance,data_state}'),
     'released',jsonb_build_object('gpu',r.gpu,'cpu',r.cpu,'memoryGiB',r.memory_gib),
     'retainedUntil',a.after_state#>>'{instance,retained_until}',
     'notice',(SELECT jsonb_build_object('eventId',n.id,'state',o.state,'deliveredAt',o.delivered_at)
       FROM notice_events n JOIN notice_outbox o ON o.event_id=n.id
       WHERE n.business_key=concat_ws(':',r.user_id,'emergency_ended','rental',r.id,
         to_char(a.occurred_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US'))
       AND n.source='rental_emergency' AND n.source_id=a.id::text)) END) value
  FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
  LEFT JOIN rental_emergency_actions a ON a.rental_id=r.id
  WHERE (p_id IS NULL OR r.id=p_id)
   AND (p_cursor IS NULL OR (r.starts_at,r.id)<(SELECT starts_at,id FROM hourly_rentals WHERE id=p_cursor))
  ORDER BY r.starts_at DESC,r.id DESC LIMIT 101
 ) rows;
 RETURN result;
END $$;

CREATE FUNCTION rental_emergency_access(p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM 1 FROM auth_users WHERE id=p_actor AND disabled_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION '紧急权限不可用' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth_user_roles WHERE user_id=p_actor AND role='admin' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION '紧急权限不可用' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth_emergency_grants WHERE user_id=p_actor AND revoked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION '紧急权限不可用' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION rental_emergency_refund(r hourly_rentals,p_at timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH current_block AS (
  SELECT * FROM rental_day_blocks WHERE rental_id=r.id AND starts_at<p_at AND ends_at>p_at
 ), amounts AS (
  SELECT b.day_index,b.daily_price,greatest(0,extract(epoch FROM b.ends_at-p_at)) remaining_seconds,
   round(b.daily_price*100*greatest(0,extract(epoch FROM b.ends_at-p_at))/86400)::bigint current_refund,
   (SELECT coalesce(sum(amount_minor),0) FROM rental_day_blocks WHERE rental_id=r.id AND starts_at>=p_at)::bigint future_refund
  FROM current_block b
 )
 SELECT coalesce((SELECT jsonb_build_object('dayIndex',day_index,'dailyPrice',daily_price::text,
  'remainingSeconds',remaining_seconds::text,'secondsPerBlock',86400,
  'currentRefundMinor',current_refund::text,'futureRefundMinor',future_refund::text,
  'rounding','ROUND_HALF_UP','totalRefundMinor',(current_refund+future_refund)::text) FROM amounts),
  jsonb_build_object('dayIndex',NULL,'dailyPrice',r.daily_price::text,'remainingSeconds','0','secondsPerBlock',86400,
   'currentRefundMinor','0','futureRefundMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM rental_day_blocks WHERE rental_id=r.id AND starts_at>=p_at),
   'rounding','ROUND_HALF_UP','totalRefundMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM rental_day_blocks WHERE rental_id=r.id AND starts_at>=p_at)))
$$;

CREATE FUNCTION rental_emergency_quote(p_actor uuid,p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; at timestamptz:=statement_timestamp(); breakdown jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  JOIN auth_emergency_grants g ON g.user_id=u.id WHERE u.id=p_actor AND u.disabled_at IS NULL
  AND ar.role='admin' AND g.revoked_at IS NULL) THEN RAISE EXCEPTION '紧急授权不可用' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF r.status='ended' OR (r.rental_mode='day' AND at>=r.scheduled_end_at) THEN
  RAISE EXCEPTION '订单已结束或已到期' USING ERRCODE='P0003';
 END IF;
 IF r.status='billing_pending' OR r.accepted_end_at IS NOT NULL THEN
  RAISE EXCEPTION '账务待核，保留已确认权益' USING ERRCODE='55000';
 END IF;
 breakdown:=CASE WHEN r.rental_mode='day' THEN rental_emergency_refund(r,at) ELSE '{}'::jsonb END;
 RETURN jsonb_build_object('id',r.id,'mode',r.rental_mode,'status',r.status,'snapshotAt',at,
  'refundedMinor',coalesce(breakdown->>'totalRefundMinor','0'),
  'postedMinor',CASE WHEN r.rental_mode='day' THEN (r.prepaid_minor-(breakdown->>'totalRefundMinor')::bigint)::text
   ELSE round(rental_cost_units(r.id,least(at,r.paid_through))/360000000000)::text END,
  'refundBreakdown',breakdown,'retainedUntil',at+interval '360 hours');
END $$;

CREATE FUNCTION rental_emergency_result(p_actor uuid,p_key bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE receipt jsonb;
BEGIN
 PERFORM rental_emergency_access(p_actor);
 SELECT result INTO receipt FROM rental_emergency_keys WHERE actor_user_id=p_actor AND key_hash=p_key;
 RETURN receipt;
END $$;

-- 复用账本结构，操作人按真实紧急执行者记录。
CREATE FUNCTION rental_emergency_post(p_actor uuid,p_rental uuid,p_amount bigint,p_refund boolean,p_at timestamptz,p_request uuid,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owner_id uuid; before_balance bigint; seq bigint; tx uuid:=gen_random_uuid(); signed_amount bigint; ledger_key bytea;
BEGIN
 IF p_amount=0 THEN RETURN; END IF;
 SELECT user_id INTO STRICT owner_id FROM hourly_rentals WHERE id=p_rental;
 SELECT balance_minor,last_sequence+1 INTO STRICT before_balance,seq FROM wallet_accounts WHERE user_id=owner_id FOR UPDATE;
 signed_amount:=CASE WHEN p_refund THEN p_amount ELSE -p_amount END;
 UPDATE wallet_accounts SET balance_minor=balance_minor+signed_amount,last_sequence=seq,updated_at=p_at WHERE user_id=owner_id;
 INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,rental_id)
 VALUES(tx,CASE WHEN p_refund THEN 'daily_refund' ELSE 'rental_charge' END,owner_id,p_actor,p_amount,p_reason,p_at,seq,p_rental);
 INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor)
 VALUES(tx,'wallet',owner_id,signed_amount),(tx,'platform',NULL,-signed_amount);
 INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
 VALUES(gen_random_uuid(),tx,p_actor,owner_id,p_reason,before_balance,before_balance+signed_amount,p_request,p_at);
 ledger_key:=sha256(convert_to('emergency:'||p_rental::text,'UTF8'));
 INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result)
 VALUES(ledger_key,ledger_key,tx,jsonb_build_object('rentalId',p_rental,'amountMinor',p_amount::text,'emergency',true));
END $$;

CREATE FUNCTION rental_emergency_end(p_actor uuid,p_rental uuid,p_category text,p_reason text,p_evidence text,
 p_key bytea,p_hash bytea,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; prior rental_emergency_keys; at timestamptz; before_state jsonb; result jsonb;
 breakdown jsonb:='{}'; current_refund bigint:=0; future_refund bigint:=0; refund bigint:=0;
 units numeric; charge bigint; reservation bigint; revenue_refund bigint:=0; aid uuid:=gen_random_uuid();
BEGIN
 IF p_actor IS NULL OR p_category IS NULL OR p_category NOT IN ('security_incident','severe_state_error','platform_failure')
  OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500
  OR p_evidence IS NULL OR length(btrim(p_evidence)) NOT BETWEEN 1 AND 2000
  OR p_key IS NULL OR octet_length(p_key)<>32 OR p_hash IS NULL OR octet_length(p_hash)<>32 OR p_request IS NULL THEN
  RAISE EXCEPTION '紧急结束参数无效' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':emergency:'||encode(p_key,'hex'),0));
 SELECT * INTO prior FROM rental_emergency_keys WHERE actor_user_id=p_actor AND key_hash=p_key;
 IF FOUND THEN
  PERFORM rental_emergency_access(p_actor);
  IF prior.request_hash<>p_hash OR prior.rental_id<>p_rental THEN RAISE EXCEPTION '紧急结束幂等冲突' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM pg_advisory_xact_lock_shared(920029);
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
 PERFORM rental_lock_existing_quota_account(r.user_id);
 PERFORM 1 FROM server_capacity WHERE id=r.server_id FOR UPDATE;
 SELECT * INTO STRICT r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 PERFORM 1 FROM rental_instances WHERE id=r.instance_id FOR UPDATE;
 PERFORM 1 FROM rental_allocations WHERE rental_id=r.id FOR UPDATE;
 PERFORM 1 FROM image_accounts WHERE user_id=r.user_id FOR UPDATE;
 PERFORM 1 FROM rental_reservations WHERE rental_id=r.id FOR UPDATE;
 PERFORM 1 FROM wallet_accounts WHERE user_id=r.user_id FOR UPDATE;
 -- 所有可能等待的领域锁之后重新验证，并锁住三条授权记录直到提交。
 PERFORM rental_emergency_access(p_actor);
 IF r.status='ended' THEN RAISE EXCEPTION '订单已经结束' USING ERRCODE='P0003'; END IF;
 PERFORM reconciliation_assert_open(r.user_id,r.server_id);
 IF r.status='billing_pending' OR r.accepted_end_at IS NOT NULL OR EXISTS(
  SELECT 1 FROM reconciliation_findings() WHERE (scope_type='user' AND scope_id=r.user_id::text)
   OR (scope_type='server' AND scope_id=r.server_id)) THEN
  RAISE EXCEPTION '账务待核，保留已确认权益' USING ERRCODE='55000';
 END IF;
 at:=greatest(clock_timestamp(),r.starts_at);
 before_state:=to_jsonb(r)||jsonb_build_object('instance',(SELECT to_jsonb(i) FROM rental_instances i WHERE id=r.instance_id));
 IF r.rental_mode='day' THEN
  IF at>=r.scheduled_end_at THEN RAISE EXCEPTION '日租已到期，请等待到期结算' USING ERRCODE='P0003'; END IF;
  breakdown:=rental_emergency_refund(r,at);
  current_refund:=(breakdown->>'currentRefundMinor')::bigint;
  future_refund:=(breakdown->>'futureRefundMinor')::bigint;
  refund:=current_refund+future_refund;
  -- 边界尚未开始的块按原分配金额全退，原认列通过独立收入调整保留。
  INSERT INTO rental_day_recognition_entries(rental_id,day_index,account,amount_minor,occurred_at)
   SELECT r.id,b.day_index,v.account,v.amount,b.starts_at FROM rental_day_blocks b
   CROSS JOIN LATERAL (VALUES('deferred',-b.amount_minor),('revenue',b.amount_minor)) v(account,amount)
   WHERE b.rental_id=r.id AND (b.starts_at<at OR b.day_index=1) AND b.amount_minor>0
   ON CONFLICT(rental_id,day_index,account) DO NOTHING;
  PERFORM rental_emergency_post(p_actor,r.id,refund,true,at,p_request,btrim(p_reason));
  SELECT coalesce(sum(amount_minor),0)-(r.prepaid_minor-refund) INTO revenue_refund
   FROM rental_day_recognition_entries WHERE rental_id=r.id AND account='revenue';
  UPDATE hourly_rentals SET status='ended',ended_at=at,accounted_through=at,end_reason='emergency',
   refunded_minor=refund,posted_minor=prepaid_minor-refund,exact_cost_minor=prepaid_minor-refund WHERE id=r.id;
 ELSE
  -- 原有计费保障以外的待核空窗保留豁免证据。
  IF at>r.paid_through THEN
   INSERT INTO rental_waived_periods(rental_id,starts_at,ends_at,reason)
   VALUES(r.id,r.paid_through,at,'账务故障期间无资金保障，不追收');
  END IF;
  units:=rental_cost_units(r.id,at);
  charge:=round(units/360000000000)::bigint-r.posted_minor;
  IF charge<0 THEN RAISE EXCEPTION '累计费用不可核对' USING ERRCODE='55000'; END IF;
  SELECT amount_minor INTO STRICT reservation FROM rental_reservations WHERE rental_id=r.id;
  UPDATE rental_reservations SET amount_minor=0,updated_at=at WHERE rental_id=r.id;
  UPDATE wallet_accounts SET reserved_minor=reserved_minor-reservation,updated_at=at WHERE user_id=r.user_id;
  PERFORM rental_emergency_post(p_actor,r.id,charge,false,at,p_request,btrim(p_reason));
  UPDATE hourly_rentals SET status='ended',ended_at=at,accepted_end_at=at,accounted_through=at,end_reason='emergency',
   posted_minor=round(units/360000000000),cost_units=units,exact_cost_minor=units/360000000000 WHERE id=r.id;
 END IF;
 UPDATE rental_instances SET run_state='stopped',data_state='retained',retained_until=at+interval '360 hours' WHERE id=r.instance_id;
 UPDATE rental_allocations SET active=false WHERE rental_id=r.id AND active;
 IF NOT FOUND THEN RAISE EXCEPTION '资源分配不可核对' USING ERRCODE='55000'; END IF;
 UPDATE server_capacity SET gpu_occupied=gpu_occupied-r.gpu,cpu_occupied=cpu_occupied-r.cpu,
  memory_gib_occupied=memory_gib_occupied-r.memory_gib,updated_at=at WHERE id=r.server_id;
 UPDATE student_gpu_usage SET occupied_gpu=occupied_gpu-r.gpu,updated_at=at WHERE user_id=r.user_id;
 DELETE FROM catalog_active_price_targets WHERE rental_id=r.id;
 PERFORM rental_close_incident(r.id,at);
 SELECT * INTO STRICT r FROM hourly_rentals WHERE id=p_rental;
 result:=jsonb_build_object('id',r.id,'status',r.status,'mode',r.rental_mode,'endedAt',at,
  'postedMinor',r.posted_minor::text,'refundedMinor',r.refunded_minor::text,'retainedUntil',at+interval '360 hours',
  'category',p_category,'reason',btrim(p_reason),'evidence',btrim(p_evidence),'actorUserId',p_actor,'refundBreakdown',breakdown);
 INSERT INTO rental_emergency_actions(id,rental_id,actor_user_id,category,reason,evidence,request_id,occurred_at,
  before_state,after_state,refund_breakdown,revenue_refund_minor,future_refund_minor)
 VALUES(aid,r.id,p_actor,p_category,btrim(p_reason),btrim(p_evidence),p_request,at,before_state,
  to_jsonb(r)||jsonb_build_object('instance',(SELECT to_jsonb(i) FROM rental_instances i WHERE i.id=r.instance_id)),
  breakdown,revenue_refund,future_refund);
 INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail)
 VALUES(r.id,'end',p_actor,at,jsonb_build_object('reason','emergency','category',p_category,'emergencyActionId',aid,'result',result));
 PERFORM notice_enqueue(r.user_id,'student','emergency_ended','rental',r.id::text,'租借已紧急结束',
  btrim(p_reason),at,at,at,'rental_emergency',aid::text);
 INSERT INTO rental_emergency_keys(actor_user_id,key_hash,request_hash,rental_id,result)
 VALUES(p_actor,p_key,p_hash,r.id,result);
 RETURN result;
END $$;

-- 旧日租终结检查完整保留，紧急订单使用追加证据验证当前比例退款。
CREATE FUNCTION rental_emergency_valid(p_rental uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM hourly_rentals r JOIN rental_emergency_actions a ON a.rental_id=r.id
  WHERE r.id=p_rental AND r.status='ended' AND r.end_reason='emergency' AND r.ended_at=a.occurred_at
   AND a.before_state->>'status'='active' AND a.after_state-'instance'=to_jsonb(r)
   AND a.after_state->'instance'->>'run_state'='stopped' AND a.after_state->'instance'->>'data_state'='retained'
   AND (a.after_state->'instance'->>'retained_until')::timestamptz=r.ended_at+interval '360 hours'
   AND (r.rental_mode<>'day' OR (
    a.refund_breakdown=rental_emergency_refund(r,r.ended_at)
    AND a.future_refund_minor=(a.refund_breakdown->>'futureRefundMinor')::bigint
    AND r.refunded_minor=(a.refund_breakdown->>'currentRefundMinor')::bigint+a.future_refund_minor
    AND r.posted_minor+r.refunded_minor=r.prepaid_minor
    AND r.posted_minor=(SELECT coalesce(sum(amount_minor),0) FROM rental_day_recognition_entries WHERE rental_id=r.id AND account='revenue')-a.revenue_refund_minor
    AND (r.refunded_minor>0)=EXISTS(SELECT 1 FROM wallet_transactions WHERE rental_id=r.id AND kind='daily_refund')
    AND NOT EXISTS(SELECT 1 FROM wallet_transactions t WHERE t.rental_id=r.id AND t.kind='daily_refund'
      AND ROW(t.target_user_id,t.actor_user_id,t.amount_minor,t.occurred_at) IS DISTINCT FROM ROW(r.user_id,a.actor_user_id,r.refunded_minor,r.ended_at))))
   AND EXISTS(SELECT 1 FROM rental_allocations x WHERE x.rental_id=r.id AND NOT x.active)
   AND EXISTS(SELECT 1 FROM rental_audit l WHERE l.rental_id=r.id AND l.actor_user_id=a.actor_user_id AND l.detail->>'emergencyActionId'=a.id::text)
   AND EXISTS(SELECT 1 FROM notice_events n JOIN notice_outbox o ON o.event_id=n.id
    WHERE n.source='rental_emergency' AND n.source_id=a.id::text AND n.recipient_id=r.user_id))
$$;

DO $$
DECLARE definition text;
BEGIN
 SELECT pg_get_functiondef('rental_verify_day_close()'::regprocedure) INTO definition;
 definition:=replace(definition,'IF r.rental_mode<>''day''',
  'IF r.end_reason=''emergency'' THEN
    IF NOT rental_emergency_valid(r.id) THEN RAISE EXCEPTION ''紧急结束账务证据不一致''; END IF;
    RETURN NULL;
   END IF;
   IF r.rental_mode<>''day''');
 EXECUTE definition;
 SELECT pg_get_functiondef('notice_rental_source()'::regprocedure) INTO definition;
 definition:=replace(definition,'-- Audits are appended', 'IF r.end_reason=''emergency'' THEN RETURN NEW; END IF;
 -- Audits are appended');
 EXECUTE definition;
 SELECT pg_get_functiondef('rental_end_request(uuid,uuid,text,bytea,bytea)'::regprocedure) INTO definition;
 definition:=replace(definition,'r.end_reason IS DISTINCT FROM ''balance_insufficient''',
  'r.end_reason IS DISTINCT FROM ''balance_insufficient'' AND r.end_reason IS DISTINCT FROM ''emergency''');
 EXECUTE definition;
END $$;

ALTER FUNCTION reconciliation_findings() RENAME TO reconciliation_findings_before_emergency;
CREATE FUNCTION reconciliation_findings()
RETURNS TABLE(rule text,scope_type text,scope_id text,object_id text,expected text,actual text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT f.* FROM reconciliation_findings_before_emergency() f
 WHERE NOT(f.rule='rental_charges' AND EXISTS(SELECT 1 FROM hourly_rentals r WHERE r.id::text=f.object_id AND r.end_reason='emergency' AND r.rental_mode='day'))
 UNION ALL
 SELECT 'rental_charges','user',r.user_id::text,r.id::text,'true',rental_emergency_valid(r.id)::text
 FROM hourly_rentals r WHERE r.end_reason='emergency' AND NOT rental_emergency_valid(r.id)
$$;

CREATE FUNCTION rental_emergency_complete() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE rid uuid;
BEGIN
 IF TG_TABLE_NAME='hourly_rentals' THEN rid:=NEW.id; ELSE rid:=NEW.rental_id; END IF;
 IF EXISTS(SELECT 1 FROM hourly_rentals WHERE id=rid AND end_reason='emergency') AND NOT rental_emergency_valid(rid)
 THEN RAISE EXCEPTION '紧急结束与审计、通知或退款不一致'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_emergency_complete AFTER INSERT OR UPDATE ON hourly_rentals
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_emergency_complete();
CREATE CONSTRAINT TRIGGER rental_emergency_complete AFTER INSERT ON rental_emergency_actions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_emergency_complete();

ALTER FUNCTION billing_detail(uuid,text) RENAME TO billing_detail_before_emergency;
CREATE FUNCTION billing_detail(p_actor uuid,p_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; action rental_emergency_actions;
BEGIN
 result:=billing_detail_before_emergency(p_actor,p_id);
 SELECT a.* INTO action FROM rental_emergency_actions a JOIN hourly_rentals r ON r.id=a.rental_id
 WHERE r.user_id=p_actor AND r.id::text=p_id;
 IF FOUND THEN
  result:=result||jsonb_build_object('emergency',jsonb_build_object('category',action.category,'reason',action.reason,
    'occurredAt',action.occurred_at,'refundBreakdown',action.refund_breakdown,
    'revenueRefundMinor',action.revenue_refund_minor::text,'futureRefundMinor',action.future_refund_minor::text));
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON TABLE rental_emergency_actions,rental_emergency_keys FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_emergency_access(uuid),rental_emergency_refund(hourly_rentals,timestamptz),
 rental_emergency_quote(uuid,uuid),rental_emergency_result(uuid,bytea),rental_admin_metadata(uuid,uuid,uuid),
 rental_emergency_post(uuid,uuid,bigint,boolean,timestamptz,uuid,text),
 rental_emergency_end(uuid,uuid,text,text,text,bytea,bytea,uuid),rental_emergency_valid(uuid),
 rental_emergency_complete(),reconciliation_findings(),reconciliation_findings_before_emergency(),
 billing_detail(uuid,text),billing_detail_before_emergency(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION reconciliation_findings_before_emergency(),billing_detail_before_emergency(uuid,text) FROM gridline_runtime;
GRANT EXECUTE ON FUNCTION rental_emergency_end(uuid,uuid,text,text,text,bytea,bytea,uuid),rental_emergency_quote(uuid,uuid),
 rental_emergency_result(uuid,bytea),rental_admin_metadata(uuid,uuid,uuid),billing_detail(uuid,text),
 reconciliation_findings() TO gridline_runtime;
GRANT EXECUTE ON FUNCTION reconciliation_findings() TO gridline_rental_worker;
