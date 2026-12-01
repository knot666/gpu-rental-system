-- Story 4.3：日租到期及主动退租。日块和成交价保持不可变。
ALTER TABLE hourly_rentals DROP CONSTRAINT hourly_rentals_end_reason_check,
  ADD CONSTRAINT hourly_rentals_end_reason_check
    CHECK (end_reason IN ('shutdown','terminate','balance_insufficient','expired')),
  ADD COLUMN refunded_minor bigint NOT NULL DEFAULT 0
    CHECK (refunded_minor >= 0 AND refunded_minor <= coalesce(prepaid_minor,0));

ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_kind_check,
  DROP CONSTRAINT wallet_rental_link;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_kind_check
  CHECK (kind IN ('initial_grant','reversal','rental_charge','daily_prepay','daily_refund')),
  ADD CONSTRAINT wallet_rental_link
  CHECK ((kind IN ('rental_charge','daily_prepay','daily_refund'))=(rental_id IS NOT NULL));
CREATE UNIQUE INDEX wallet_one_day_refund ON wallet_transactions(rental_id) WHERE kind='daily_refund';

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
   AND w.amount_minor=CASE WHEN t.kind IN ('initial_grant','daily_refund') THEN t.amount_minor ELSE -t.amount_minor END
   AND p.amount_minor=-w.amount_minor
   AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
   AND a.reason=t.reason AND a.occurred_at=t.occurred_at
   AND a.balance_after_minor=a.balance_before_minor+w.amount_minor
   AND (t.kind IN ('initial_grant','rental_charge','daily_prepay','daily_refund') OR
      (o.kind='initial_grant' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
 ) THEN RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION rental_post_day_refund(p_rental uuid,p_user uuid,p_amount bigint,p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_balance bigint; seq bigint; tx uuid:=gen_random_uuid(); ledger_key bytea;
BEGIN
  SELECT balance_minor,last_sequence+1 INTO STRICT before_balance,seq
    FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
  UPDATE wallet_accounts SET balance_minor=before_balance+p_amount,last_sequence=seq,updated_at=p_at WHERE user_id=p_user;
  INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,rental_id)
   VALUES(tx,'daily_refund',p_user,p_user,p_amount,'按天 GPU 主动退租退款',p_at,seq,p_rental);
  INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor)
   VALUES(tx,'wallet',p_user,p_amount),(tx,'platform',NULL,-p_amount);
  INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
   VALUES(gen_random_uuid(),tx,p_user,p_user,'按天 GPU 主动退租退款',before_balance,before_balance+p_amount,gen_random_uuid(),p_at);
  ledger_key:=sha256(convert_to('daily-refund:'||p_rental::text,'UTF8'));
  INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result)
   VALUES(ledger_key,ledger_key,tx,jsonb_build_object('rentalId',p_rental,'amountMinor',p_amount::text,'platformAccount','deferred'));
END $$;

CREATE FUNCTION rental_verify_day_close() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE order_id uuid; r hourly_rentals; refund bigint; recognized bigint;
BEGIN
  IF TG_TABLE_NAME='hourly_rentals' THEN order_id:=NEW.id; ELSE order_id:=NEW.rental_id; END IF;
  SELECT * INTO STRICT r FROM hourly_rentals WHERE id=order_id;
  IF r.rental_mode<>'day' OR r.status<>'ended' THEN RAISE EXCEPTION '日租退款必须对应已结束日租'; END IF;
  SELECT coalesce(sum(amount_minor),0) INTO refund FROM rental_day_blocks
    WHERE rental_id=r.id AND day_index>1 AND starts_at>=r.ended_at;
  SELECT coalesce(sum(amount_minor),0) INTO recognized FROM rental_day_recognition_entries
    WHERE rental_id=r.id AND account='revenue';
  IF NOT coalesce(r.end_reason IN ('terminate','expired'),false) OR r.ended_at<r.starts_at OR r.ended_at>r.scheduled_end_at
    OR (r.end_reason='expired' AND r.ended_at<>r.scheduled_end_at)
    OR r.refunded_minor<>refund OR r.posted_minor<>recognized OR recognized+refund<>r.prepaid_minor
    OR EXISTS (
      SELECT 1 FROM wallet_transactions t WHERE t.kind='daily_refund' AND t.rental_id=r.id AND
        ROW(t.target_user_id,t.actor_user_id,t.amount_minor,t.occurred_at)
        IS DISTINCT FROM ROW(r.user_id,r.user_id,refund,r.ended_at)
    )
    OR (refund>0)<>EXISTS(SELECT 1 FROM wallet_transactions WHERE kind='daily_refund' AND rental_id=r.id)
    OR NOT EXISTS (
      SELECT 1 FROM rental_instances i JOIN rental_allocations a ON a.rental_id=r.id
      WHERE i.id=r.instance_id AND i.run_state='stopped' AND i.data_state='retained'
        AND i.retained_until=r.ended_at+interval '360 hours' AND NOT a.active
    ) THEN
    RAISE EXCEPTION '日租结算、退款与保留记录不一致';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER rental_day_close_complete AFTER UPDATE ON hourly_rentals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.rental_mode='day' AND NEW.status='ended')
  EXECUTE FUNCTION rental_verify_day_close();
CREATE CONSTRAINT TRIGGER rental_day_refund_complete AFTER INSERT ON wallet_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='daily_refund')
  EXECUTE FUNCTION rental_verify_day_close();

CREATE FUNCTION rental_day_end_receipt(r hourly_rentals) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id,'status',r.status,'mode','day','endedAt',r.ended_at,
   'postedMinor',r.posted_minor::text,'refundedMinor',r.refunded_minor::text,'reason',r.end_reason)
$$;

-- 调用者按全局锁序持有账号、服务器、订单及实例。主动退租另持有钱包。
CREATE FUNCTION rental_settle_day_locked(r hourly_rentals,p_actor uuid,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE effective_end timestamptz; refund bigint; reason text;
BEGIN
  IF r.status='ended' THEN RETURN rental_day_end_receipt(r); END IF;
  IF p_at>=r.scheduled_end_at THEN
    effective_end:=r.scheduled_end_at;
    reason:='expired';
  ELSIF p_actor IS NOT NULL THEN
    effective_end:=greatest(p_at,r.starts_at);
    reason:='terminate';
  END IF;
  -- 只确认严格早于结算时刻的日块。第一块已在购入时确认。
  INSERT INTO rental_day_recognition_entries(rental_id,day_index,account,amount_minor,occurred_at)
    SELECT r.id,b.day_index,entry.account,entry.amount,b.starts_at
    FROM rental_day_blocks b CROSS JOIN LATERAL (VALUES('deferred',-b.amount_minor),('revenue',b.amount_minor)) entry(account,amount)
    WHERE b.rental_id=r.id AND b.day_index>1 AND b.starts_at<coalesce(effective_end,p_at) AND b.amount_minor>0
    ON CONFLICT(rental_id,day_index,account) DO NOTHING;

  IF effective_end IS NULL THEN RETURN rental_day_end_receipt(r); END IF;
  SELECT coalesce(sum(amount_minor),0) INTO refund
    FROM rental_day_blocks WHERE rental_id=r.id AND day_index>1 AND starts_at>=effective_end;
  IF refund>0 THEN PERFORM rental_post_day_refund(r.id,r.user_id,refund,effective_end); END IF;

  UPDATE rental_instances SET run_state='stopped',data_state='retained',retained_until=effective_end+interval '360 hours'
    WHERE id=r.instance_id;
  UPDATE rental_allocations SET active=false WHERE rental_id=r.id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION '日租资源占用缺失'; END IF;
  UPDATE server_capacity SET gpu_occupied=gpu_occupied-r.gpu,cpu_occupied=cpu_occupied-r.cpu,
    memory_gib_occupied=memory_gib_occupied-r.memory_gib,updated_at=p_at WHERE id=r.server_id;
  UPDATE student_gpu_usage SET occupied_gpu=occupied_gpu-r.gpu,updated_at=p_at WHERE user_id=r.user_id;
  IF NOT FOUND THEN RAISE EXCEPTION '日租配额占用缺失'; END IF;
  UPDATE hourly_rentals SET status='ended',ended_at=effective_end,accounted_through=effective_end,
    end_reason=reason,refunded_minor=refund,posted_minor=prepaid_minor-refund,exact_cost_minor=prepaid_minor-refund
    WHERE id=r.id RETURNING * INTO r;
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail)
    VALUES(r.id,'end',p_actor,p_at,jsonb_build_object(
      'endedAt',effective_end,'reason',reason,'recognizedMinor',r.posted_minor::text,'refundedMinor',refund::text));
  RETURN rental_day_end_receipt(r);
END $$;

-- 关闭已成交租借仍需使用原配额锁，账号停用或撤去角色不会取消结算义务。
CREATE FUNCTION rental_lock_existing_quota_account(p_user uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM quota_accounts WHERE user_id=p_user FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '已成交日租缺少配额账户'; END IF;
END $$;

CREATE FUNCTION rental_process_day(p_rental uuid,p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; effective_at timestamptz;
BEGIN
  SELECT * INTO r FROM hourly_rentals WHERE id=p_rental AND rental_mode='day'
    AND (p_actor IS NULL OR user_id=p_actor);
  IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
  IF p_actor IS NULL THEN
    PERFORM rental_lock_existing_quota_account(r.user_id);
  ELSE
    PERFORM quota_lock_account(r.user_id);
    IF NOT wallet_lock_student(p_actor) THEN
      RAISE EXCEPTION '无权处理订单' USING ERRCODE='42501';
    END IF;
  END IF;
  PERFORM 1 FROM server_capacity WHERE id=r.server_id FOR UPDATE;
  SELECT * INTO STRICT r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
  IF r.status='ended' THEN RETURN rental_day_end_receipt(r); END IF;
  PERFORM 1 FROM rental_instances WHERE id=r.instance_id FOR UPDATE;
  PERFORM 1 FROM rental_allocations WHERE rental_id=r.id FOR UPDATE;
  IF p_actor IS NOT NULL THEN PERFORM 1 FROM wallet_accounts WHERE user_id=r.user_id FOR UPDATE; END IF;
  effective_at:=clock_timestamp();
  RETURN rental_settle_day_locked(r,p_actor,effective_at);
END $$;

CREATE FUNCTION rental_day_end_quote(p_actor uuid,p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; snapshot_at timestamptz:=clock_timestamp(); refund bigint; unstarted_days integer;
BEGIN
  SELECT * INTO r FROM hourly_rentals WHERE id=p_rental AND user_id=p_actor AND rental_mode='day';
  IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
  IF r.status='ended' THEN RETURN rental_day_end_receipt(r); END IF;
  SELECT coalesce(sum(amount_minor),0),count(*) INTO refund,unstarted_days FROM rental_day_blocks
    WHERE rental_id=r.id AND day_index>1 AND starts_at>=snapshot_at;
  RETURN jsonb_build_object('id',r.id,'status',r.status,'snapshotAt',snapshot_at,'unstartedDays',unstarted_days,
    'scheduledEndAt',r.scheduled_end_at,'refundedMinor',refund::text,'postedMinor',(r.prepaid_minor-refund)::text);
END $$;

REVOKE ALL ON FUNCTION rental_post_day_refund(uuid,uuid,bigint,timestamptz), rental_verify_day_close(),
  rental_day_end_receipt(hourly_rentals), rental_settle_day_locked(hourly_rentals,uuid,timestamptz),
  rental_lock_existing_quota_account(uuid), rental_process_day(uuid,uuid), rental_day_end_quote(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_day_end_quote(uuid,uuid) TO gridline_runtime;

CREATE OR REPLACE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea,p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency; c server_capacity; p catalog_price_versions; at timestamptz;
 available bigint; seconds integer; reserve bigint; occupied bigint; quota_limit integer; rid uuid; iid uuid; result jsonb;
 due_id uuid; locked_server text; due_ids uuid[]; server_ids text[]; horizon integer; candidate integer; scheduled_end timestamptz; daily_rate numeric; upfront numeric; first_minor bigint;
 day_due_ids uuid[]; locked_user uuid; day_order hourly_rentals;
BEGIN
 IF (p_days IS NOT NULL AND p_days NOT BETWEEN 1 AND 365) OR octet_length(p_key_hash)<>32 OR octet_length(p_request_hash)<>32 OR
 p_gpu NOT BETWEEN 1 AND 1024 OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 OR
 NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student') THEN
 RAISE EXCEPTION '购买参数无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||':purchase:'||encode(p_key_hash,'hex'),0));
 SELECT * INTO prior FROM rental_idempotency WHERE user_id=p_user AND key_hash=p_key_hash;
 IF FOUND THEN
  IF prior.request_hash<>p_request_hash THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 -- 扫描不持有业务行锁。将已到期旧权益并入锁集合，和领取任务共用结算键。
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE rental_mode='day' AND status='active'
   AND (server_id=p_server OR user_id=p_user) AND scheduled_end_at<=clock_timestamp() ORDER BY id)
 INTO day_due_ids;
 FOR locked_user IN SELECT user_id FROM (
   SELECT p_user AS user_id UNION SELECT user_id FROM hourly_rentals WHERE id=ANY(day_due_ids)
 ) owners ORDER BY user_id LOOP
  IF locked_user=p_user THEN
   PERFORM quota_lock_account(locked_user);
  ELSE
   PERFORM rental_lock_existing_quota_account(locked_user);
  END IF;
 END LOOP;
 -- 新消费先处理同一账户临近订单。所有将被触及的服务器父行按 ID 锁定，再逐单按截止和 ID 处理。
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids) OR id=ANY(day_due_ids)) servers ORDER BY server_id) INTO server_ids;
 FOR locked_server IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=locked_server FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id)
   THEN RAISE EXCEPTION '待处理租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 IF server_ids IS DISTINCT FROM ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids) OR id=ANY(day_due_ids)) servers ORDER BY server_id)
   THEN RAISE EXCEPTION '服务器锁集合已变化，请重试' USING ERRCODE='40001'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE rental_mode='day' AND status='active'
   AND (server_id=p_server OR user_id=p_user) AND scheduled_end_at<=clock_timestamp() AND NOT id=ANY(day_due_ids))
   THEN RAISE EXCEPTION '到期租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 -- 先锁全部将被处理的租借及附属行。日租到期只确认平台收入，不持其他用户的钱包锁。
 PERFORM 1 FROM hourly_rentals WHERE id=ANY(day_due_ids) OR id=ANY(due_ids) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM rental_instances WHERE id IN
   (SELECT instance_id FROM hourly_rentals WHERE id=ANY(day_due_ids) OR id=ANY(due_ids)) ORDER BY id FOR UPDATE;
 PERFORM 1 FROM rental_allocations WHERE rental_id=ANY(day_due_ids) OR rental_id=ANY(due_ids) ORDER BY rental_id FOR UPDATE;
 FOR day_order IN SELECT * FROM hourly_rentals WHERE id=ANY(day_due_ids) ORDER BY id LOOP
  PERFORM rental_settle_day_locked(day_order,NULL,clock_timestamp());
 END LOOP;
 FOR due_id IN SELECT unnest(due_ids) LOOP
  IF (SELECT status FROM hourly_rentals WHERE id=due_id)='billing_pending' THEN PERFORM rental_recover(due_id);
  ELSE PERFORM rental_catch_up(due_id); END IF;
 END LOOP;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借尚未连续续保，请重试' USING ERRCODE='40001'; END IF;
 SELECT * INTO c FROM server_capacity WHERE id=p_server FOR UPDATE;
 IF NOT FOUND OR NOT c.on_sale THEN RAISE EXCEPTION '服务器停售或不存在' USING ERRCODE='P0002'; END IF;
 IF c.gpu_total-c.gpu_occupied<p_gpu THEN RAISE EXCEPTION 'GPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.cpu_total-c.cpu_occupied<p_cpu THEN RAISE EXCEPTION 'CPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.memory_gib_total-c.memory_gib_occupied<p_memory THEN RAISE EXCEPTION '内存容量不足' USING ERRCODE='P0003'; END IF;
 IF c.storage_gib_total-c.storage_gib_occupied<p_storage THEN RAISE EXCEPTION '存储容量不足' USING ERRCODE='P0003'; END IF;
 -- 用户账户锁使跨服务器购买和审批串行；此处核对权威 Rental，种子占用不计入个人权益。
 IF p_days IS NOT NULL AND p_days>c.daily_rental_max_days THEN
   RAISE EXCEPTION '日租上限已变化，请重新确认' USING ERRCODE='P0003';
 END IF;
 IF p_days IS NULL AND NOT EXISTS (SELECT 1 FROM rental_template_versions WHERE id=p_template_version) THEN
   RAISE EXCEPTION '模板版本不存在' USING ERRCODE='P0003';
 END IF;
 INSERT INTO wallet_accounts(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
 SELECT balance_minor-reserved_minor INTO available FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND status='billing_pending') THEN RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 -- 钱包行锁后取唯一业务时刻，避免等锁跨过价格或配额生效边界。
 at:=clock_timestamp();
 occupied:=rental_booked_gpu(p_user,at);
 SELECT 2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,at)),0) INTO quota_limit;
 IF occupied+p_gpu>quota_limit THEN RAISE EXCEPTION 'GPU 配额不足' USING ERRCODE='P0003'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 IF p.id IS NULL OR p.id IS DISTINCT FROM p_price_version THEN RAISE EXCEPTION '价格已变化，请重新确认' USING ERRCODE='P0003'; END IF;
 IF p_days IS NOT NULL AND p_template_version IS DISTINCT FROM
   (SELECT id FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1) THEN
   RAISE EXCEPTION '报价模板版本已变化，请重新确认' USING ERRCODE='P0003';
 END IF;
 INSERT INTO rental_instances(user_id,server_id,template_version_id,created_at)
  VALUES(p_user,p_server,p_template_version,at) RETURNING id INTO iid;
 IF p_days IS NULL THEN
 SELECT horizon_seconds INTO horizon FROM rental_billing_policy WHERE singleton;
 seconds:=horizon;
 -- 先建立候选订单，再用整段不可变价格版本算冻结上界；任何跨段欠额都回缩为可付整数秒。
 INSERT INTO hourly_rentals(instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,starts_at,paid_through,accounted_through)
  VALUES(iid,p_user,p_server,p.id,p_gpu,p_cpu,p_memory,p_storage,at,at+horizon*interval '1 second',at) RETURNING id INTO rid;
 FOR candidate IN REVERSE horizon..1 LOOP
  reserve:=ceil(rental_cost_units(rid,at+candidate*interval '1 second')/360000000000)::bigint;
  IF reserve<=available THEN seconds:=candidate; EXIT; END IF;
 END LOOP;
 IF reserve>available THEN seconds:=0; END IF;
 IF seconds<1 THEN RAISE EXCEPTION '余额不足，无法保障下一秒' USING ERRCODE='P0003'; END IF;
 UPDATE hourly_rentals SET paid_through=at+seconds*interval '1 second' WHERE id=rid;
 ELSE
  scheduled_end:=at+p_days*interval '86400 seconds';
  IF NOT rental_day_quota_covers(p_user,p_gpu,at,scheduled_end) THEN
    RAISE EXCEPTION 'GPU 配额不足' USING ERRCODE='P0003';
  END IF;
  daily_rate:=p.gpu_daily*p_gpu+(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)*24;
  upfront:=round(daily_rate*p_days*100);
  IF upfront>available THEN RAISE EXCEPTION '余额不足，无法预扣完整日租' USING ERRCODE='P0003'; END IF;
  INSERT INTO hourly_rentals(instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,
    starts_at,paid_through,accounted_through,rental_mode,scheduled_end_at,day_count,daily_price,prepaid_minor)
  VALUES(iid,p_user,p_server,p.id,p_gpu,p_cpu,p_memory,p_storage,
    at,scheduled_end,at,'day',scheduled_end,p_days,daily_rate,upfront::bigint) RETURNING id INTO rid;
  INSERT INTO rental_day_blocks(rental_id,day_index,starts_at,ends_at,price_version_id,daily_price,amount_minor)
   SELECT rid,block,at+(block-1)*interval '86400 seconds',at+block*interval '86400 seconds',p.id,daily_rate,
     (round(daily_rate*block*100)-round(daily_rate*(block-1)*100))::bigint
   FROM generate_series(1,p_days) block;
  PERFORM rental_post_day_prepay(rid,p_user,upfront::bigint,at);
  first_minor:=round(daily_rate*100)::bigint;
  IF first_minor>0 THEN
    INSERT INTO rental_day_recognition_entries(rental_id,day_index,account,amount_minor,occurred_at)
      VALUES(rid,1,'deferred',-first_minor,at),(rid,1,'revenue',first_minor,at);
  END IF;
  reserve:=0;
 END IF;
 INSERT INTO rental_allocations(rental_id,server_id,gpu,cpu,memory_gib,storage_gib) VALUES(rid,p_server,p_gpu,p_cpu,p_memory,p_storage);
 UPDATE server_capacity SET gpu_occupied=gpu_occupied+p_gpu,cpu_occupied=cpu_occupied+p_cpu,
 memory_gib_occupied=memory_gib_occupied+p_memory,storage_gib_occupied=storage_gib_occupied+p_storage,updated_at=at WHERE id=p_server;
 INSERT INTO student_gpu_usage(user_id,occupied_gpu,updated_at) VALUES(p_user,p_gpu,at) ON CONFLICT(user_id)
 DO UPDATE SET occupied_gpu=student_gpu_usage.occupied_gpu+excluded.occupied_gpu,updated_at=at;
 IF p_days IS NULL THEN
  UPDATE wallet_accounts SET reserved_minor=reserved_minor+reserve,updated_at=at WHERE user_id=p_user;
  INSERT INTO catalog_active_price_targets(rental_id,server_id,user_id,rental_kind) VALUES(rid,p_server,p_user,'hourly_gpu');
 END IF;
 INSERT INTO rental_reservations(rental_id,user_id,amount_minor,updated_at) VALUES(rid,p_user,reserve,at);
 -- 冻结流水在 014 增量安装后统一补记：013 只建立初始预留，014 的触发器会自动记录。
 INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(rid,'purchase',p_user,at,jsonb_build_object('priceVersionId',p.id,'reservedMinor',reserve,'dayCount',p_days,'prepaidMinor',upfront));
 result:=jsonb_build_object('id',rid,'instanceId',iid,'userId',p_user,'serverId',p_server,'status','active',
 'startsAt',at,'paidThrough',coalesce(scheduled_end,at+seconds*interval '1 second'),'reservedMinor',reserve::text,'priceVersionId',p.id::text,
 'templateVersionId',p_template_version::text,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage);
 IF p_days IS NOT NULL THEN
  result:=result||jsonb_build_object('mode','day','dayCount',p_days,'scheduledEndAt',scheduled_end,
    'dailyPrice',daily_rate::text,'prepaidMinor',upfront::text);
 END IF;
 INSERT INTO rental_idempotency(key_hash,request_hash,user_id,result,created_at) VALUES(p_key_hash,p_request_hash,p_user,result,at);
 -- 锁等待、费用计算期间可能有另一单刚跨过 A 阈值；绝不在该状态提交新消费。
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND id<>rid AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND id<>rid AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION rental_end(p_actor uuid,p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_actor IS NULL THEN RAISE EXCEPTION '身份无效' USING ERRCODE='42501'; END IF;
 IF EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND rental_mode='day') THEN
  RETURN rental_process_day(p_rental,p_actor);
 END IF;
 RETURN rental_advance(p_rental,p_actor,true);
END $$;

CREATE OR REPLACE FUNCTION rental_end_request(p_actor uuid,p_rental uuid,p_reason text,p_key bytea,p_request bytea) RETURNS jsonb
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
 IF p_reason='shutdown' AND EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND user_id=p_actor AND rental_mode='day') THEN
  RAISE EXCEPTION '日租关机须使用运行态切换' USING ERRCODE='P0003';
 END IF;
 response:=rental_end(p_actor,p_rental);
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF r.rental_mode='hour' AND NOT had_prior AND r.end_reason IS DISTINCT FROM 'balance_insufficient' AND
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

CREATE OR REPLACE FUNCTION rental_end_result(p_actor uuid,p_key bytea) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN r.rental_mode='day' THEN rental_day_end_receipt(r) WHEN r.status='ended' THEN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at,
  'postedMinor',r.posted_minor::text,'reason',r.end_reason) ELSE o.result||jsonb_build_object('acceptedEndAt',r.accepted_end_at) END
 FROM rental_end_operations o JOIN hourly_rentals r ON r.id=o.rental_id WHERE o.user_id=p_actor AND o.key_hash=p_key
$$;

CREATE OR REPLACE FUNCTION rental_read(p_user uuid,p_id uuid DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id,'instanceId',r.instance_id,'serverId',r.server_id,
 'serverName',c.name,'gpuModel',c.gpu_model,
 'gpu',r.gpu,'cpu',r.cpu,'memoryGiB',r.memory_gib,'storageGiB',r.storage_gib,'status',r.status,
 'entitlementState',CASE WHEN r.status='ended' THEN 'ended' ELSE 'active' END,
 'billingState',CASE r.status WHEN 'billing_pending' THEN 'pending' WHEN 'ended' THEN 'settled' ELSE 'normal' END,
 'runState',i.run_state,'dataState',i.data_state,'entitlementVersion',r.entitlement_version::text,
 'runtimeVersion',i.runtime_version::text,'dataVersion',i.data_version::text,'retainedUntil',i.retained_until,
 'startsAt',r.starts_at,'paidThrough',r.paid_through,'accountedThrough',r.accounted_through,'endedAt',r.ended_at,
 'priceVersionId',r.initial_price_version_id::text,'mode',r.rental_mode,
 'dayCount',r.day_count,'scheduledEndAt',r.scheduled_end_at,'dailyPrice',r.daily_price::text,'prepaidMinor',r.prepaid_minor::text,
 'postedMinor',r.posted_minor::text,'refundedMinor',r.refunded_minor::text,'reservedMinor',z.amount_minor::text,
 'accruedCost',CASE WHEN r.rental_mode='hour' THEN
   (rental_cost_units(r.id,greatest(r.starts_at,least(snap.at,r.paid_through,coalesce(r.accepted_end_at,'infinity'::timestamptz))))/36000000000000)::text ELSE NULL END,
 'costSnapshotAt',snap.at,
 'estimatedHourlyPrice',CASE WHEN r.rental_mode='hour' THEN (SELECT (p.gpu_hourly*r.gpu+p.cpu_hourly*r.cpu+p.memory_gib_hourly*r.memory_gib+p.storage_gib_hourly*r.storage_gib)::text FROM catalog_price_versions p WHERE p.server_id=r.server_id AND p.effective_at<=clock_timestamp() ORDER BY p.effective_at DESC,p.id DESC LIMIT 1) ELSE NULL END,
 'acceptedEndAt',r.accepted_end_at,
 'billingPendingSince',r.billing_pending_since,'endReason',r.end_reason)
 FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_reservations z ON z.rental_id=r.id
 JOIN server_capacity c ON c.id=r.server_id
 CROSS JOIN LATERAL (SELECT clock_timestamp() AS at) snap
 WHERE r.user_id=p_user AND (p_id IS NULL OR r.id=p_id) ORDER BY r.starts_at DESC LIMIT 100
$$;

CREATE FUNCTION rental_worker_is_due(r hourly_rentals,p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN r.rental_mode='day' THEN r.status='active' AND (
   r.scheduled_end_at<=p_at OR EXISTS (
     SELECT 1 FROM rental_day_blocks b WHERE b.rental_id=r.id AND b.day_index>1 AND b.amount_minor>0
       AND b.starts_at<p_at AND NOT EXISTS (
         SELECT 1 FROM rental_day_recognition_entries e WHERE e.rental_id=b.rental_id AND e.day_index=b.day_index AND e.account='revenue'
       )
   )
 ) ELSE r.status='billing_pending' OR (r.status='active' AND r.paid_through<=p_at+
    (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) END
$$;

CREATE FUNCTION rental_process_due(p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND rental_mode='day') THEN
    RETURN rental_process_day(p_rental,NULL);
  END IF;
  RETURN rental_recover(p_rental);
END $$;

REVOKE ALL ON FUNCTION rental_worker_is_due(hourly_rentals,timestamptz),rental_process_due(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_process_due(uuid) TO gridline_rental_worker;

CREATE OR REPLACE FUNCTION rental_due_ids(p_limit integer) RETURNS TABLE(id uuid,attempt bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE picked uuid; maximum integer:=greatest(0,least(p_limit,100));
BEGIN
 -- 领取只锁任务行；提交领取事务之后，领域命令从配额账户开始按全局锁序重新执行。
 INSERT INTO rental_worker_claims(rental_id,lease_until)
 SELECT r.id,'-infinity'::timestamptz FROM hourly_rentals r
 WHERE rental_worker_is_due(r,clock_timestamp())
 ON CONFLICT(rental_id) DO NOTHING;
 FOR picked IN
  SELECT c.rental_id FROM rental_worker_claims c JOIN hourly_rentals r ON r.id=c.rental_id
  WHERE c.lease_until<=clock_timestamp() AND rental_worker_is_due(r,clock_timestamp())
  ORDER BY r.paid_through,c.rental_id LIMIT maximum FOR UPDATE OF c SKIP LOCKED
 LOOP
  UPDATE rental_worker_claims SET lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1 WHERE rental_id=picked
   RETURNING rental_id,attempts INTO id,attempt;
  RETURN NEXT;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; p catalog_price_versions; at timestamptz; rate numeric; balance bigint; frozen bigint; template_id bigint; used_gpu integer; quota_limit integer; gpu_daily numeric; base_daily numeric; scheduled_end timestamptz; available jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student')
 OR p_gpu NOT BETWEEN 1 AND 1024 OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 THEN
 RAISE EXCEPTION '选配参数无效' USING ERRCODE='22023'; END IF;
 at:=clock_timestamp(); SELECT * INTO c FROM server_capacity WHERE id=p_server;
 IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 SELECT balance_minor,reserved_minor INTO balance,frozen FROM wallet_accounts WHERE user_id=p_user;
 -- 报价允许使用可以在成交事务中原子收回的过期计算量。
 SELECT jsonb_build_object('gpu',s.gpu_total-s.gpu_occupied+due.gpu,
  'cpu',s.cpu_total-s.cpu_occupied+due.cpu,'memoryGiB',s.memory_gib_total-s.memory_gib_occupied+due.memory_gib,
  'storageGiB',s.storage_gib_total-s.storage_gib_occupied) INTO available
 FROM server_capacity s
 CROSS JOIN LATERAL (
  SELECT coalesce(sum(r.gpu),0) AS gpu,coalesce(sum(r.cpu),0) AS cpu,coalesce(sum(r.memory_gib),0) AS memory_gib
  FROM hourly_rentals r WHERE r.server_id=s.id AND r.rental_mode='day' AND r.status='active' AND r.scheduled_end_at<=at
 ) due WHERE s.id=p_server;
 used_gpu:=rental_booked_gpu(p_user,at);
 SELECT 2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,at)),0) INTO quota_limit;
 SELECT id INTO template_id FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1;
 IF p_days IS NOT NULL THEN
  IF p_days NOT BETWEEN 1 AND c.daily_rental_max_days THEN
    RAISE EXCEPTION '日数须为 1 至 % 的整数', c.daily_rental_max_days USING ERRCODE='22023';
  END IF;
  scheduled_end:=at+p_days*interval '86400 seconds';
 END IF;
 gpu_daily:=p.gpu_daily*p_gpu;
 base_daily:=(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)*24;
 rate:=p.gpu_hourly*p_gpu+p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage;
 RETURN jsonb_build_object('serverId',p_server,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage,
  'mode',CASE WHEN p_days IS NULL THEN 'hour' ELSE 'day' END,'hourlyPrice',rate::text,'priceVersionId',p.id::text,'templateVersionId',template_id::text,
  'serverName',c.name,'gpuModel',c.gpu_model,'gpuPrice',(p.gpu_hourly*p_gpu)::text,
  'basePrice',(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)::text,
  'gpuLimit',quota_limit,'occupiedGpu',used_gpu,'availableGpu',greatest(0,quota_limit-used_gpu),
  'dailyPrice',(gpu_daily+base_daily)::text,'dailyGpuPrice',gpu_daily::text,'dailyBasePrice',base_daily::text,
  'dailyMaxDays',c.daily_rental_max_days,'dayCount',p_days,'scheduledEndAt',scheduled_end,
  'dayPrepaidMinor',CASE WHEN p_days IS NOT NULL THEN round((gpu_daily+base_daily)*p_days*100)::text END,
  'dayQuotaCovers',CASE WHEN p_days IS NOT NULL THEN rental_day_quota_covers(p_user,p_gpu,at,scheduled_end) END,
  'noCardHourlyPrice',(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)::text,
  'balanceMinor',coalesce(balance,0)::text,'availableMinor',(coalesce(balance,0)-coalesce(frozen,0))::text,'snapshotAt',at,
  'onSale',c.on_sale,'available',available,
  'estimatedPayableSeconds',CASE WHEN rate=0 THEN NULL ELSE floor((coalesce(balance,0)-coalesce(frozen,0))*3600/(rate*100)) END);
END $$;
