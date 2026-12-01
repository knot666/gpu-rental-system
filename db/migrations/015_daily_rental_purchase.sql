-- 4.1：租借订单共享实例、容量、配额与钱包。小时表名保留给已有迁移及调用方。
ALTER TABLE hourly_rentals
  ADD COLUMN rental_mode text NOT NULL DEFAULT 'hour',
  ADD COLUMN scheduled_end_at timestamptz,
  ADD COLUMN day_count integer,
  ADD COLUMN daily_price numeric,
  ADD COLUMN prepaid_minor bigint,
  ADD CONSTRAINT rental_mode_terms CHECK (
    (rental_mode='hour' AND scheduled_end_at IS NULL AND day_count IS NULL AND daily_price IS NULL AND prepaid_minor IS NULL)
    OR (rental_mode='day' AND scheduled_end_at IS NOT NULL AND day_count IS NOT NULL AND daily_price IS NOT NULL
      AND prepaid_minor IS NOT NULL AND day_count BETWEEN 1 AND 365 AND daily_price>=0 AND prepaid_minor>=0
      AND scheduled_end_at=starts_at+day_count*interval '86400 seconds' AND paid_through=scheduled_end_at
      AND prepaid_minor=round(daily_price*day_count*100) AND status<>'billing_pending')
  );

CREATE FUNCTION rental_day_terms_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rental_mode IS DISTINCT FROM OLD.rental_mode OR (OLD.rental_mode='day' AND
     ROW(NEW.instance_id,NEW.user_id,NEW.server_id,NEW.gpu,NEW.cpu,NEW.memory_gib,NEW.storage_gib,
         NEW.starts_at,NEW.scheduled_end_at,NEW.day_count,NEW.daily_price,NEW.prepaid_minor)
     IS DISTINCT FROM
     ROW(OLD.instance_id,OLD.user_id,OLD.server_id,OLD.gpu,OLD.cpu,OLD.memory_gib,OLD.storage_gib,
         OLD.starts_at,OLD.scheduled_end_at,OLD.day_count,OLD.daily_price,OLD.prepaid_minor)) THEN
    RAISE EXCEPTION '日租成交日块及四维规格不可改写';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rental_day_terms_no_update BEFORE UPDATE ON hourly_rentals
  FOR EACH ROW EXECUTE FUNCTION rental_day_terms_immutable();

CREATE TABLE rental_day_blocks (
  rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
  day_index integer NOT NULL CHECK(day_index BETWEEN 1 AND 365),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK(ends_at=starts_at+interval '86400 seconds'),
  price_version_id bigint NOT NULL REFERENCES catalog_price_versions(id),
  daily_price numeric NOT NULL CHECK(daily_price>=0),
  amount_minor bigint NOT NULL CHECK(amount_minor>=0),
  PRIMARY KEY(rental_id,day_index)
);
CREATE TRIGGER rental_day_blocks_immutable BEFORE UPDATE OR DELETE ON rental_day_blocks
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

-- 钱包预扣进入平台递延；第一块在成交时已经开始，平台内部以两条相反分录转入收入。
-- 后续日块何时确认及如何退款由 4.3 处理，4.1 不改变钱包既有冻结语义。
CREATE TABLE rental_day_recognition_entries (
  rental_id uuid NOT NULL,
  day_index integer NOT NULL,
  account text NOT NULL CHECK(account IN ('deferred','revenue')),
  amount_minor bigint NOT NULL CHECK(amount_minor<>0),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY(rental_id,day_index,account),
  FOREIGN KEY(rental_id,day_index) REFERENCES rental_day_blocks(rental_id,day_index),
  CHECK((account='deferred' AND amount_minor<0) OR (account='revenue' AND amount_minor>0))
);
CREATE TRIGGER rental_day_recognition_immutable BEFORE UPDATE OR DELETE ON rental_day_recognition_entries
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_kind_check,
  DROP CONSTRAINT wallet_transactions_check, DROP CONSTRAINT wallet_rental_link;
ALTER TABLE wallet_transactions
  ADD CONSTRAINT wallet_transactions_kind_check
    CHECK(kind IN ('initial_grant','reversal','rental_charge','daily_prepay')),
  ADD CONSTRAINT wallet_transactions_check CHECK((kind='reversal')=(original_transaction_id IS NOT NULL)),
  ADD CONSTRAINT wallet_rental_link CHECK((kind IN ('rental_charge','daily_prepay'))=(rental_id IS NOT NULL));
CREATE UNIQUE INDEX wallet_one_day_prepay ON wallet_transactions(rental_id) WHERE kind='daily_prepay';

CREATE FUNCTION rental_verify_day_order() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE order_id uuid; r hourly_rentals; first_amount bigint;
BEGIN
  IF TG_TABLE_NAME='hourly_rentals' THEN order_id:=NEW.id;
  ELSE order_id:=NEW.rental_id; END IF;
  SELECT * INTO r FROM hourly_rentals WHERE id=order_id;
  IF NOT FOUND OR r.rental_mode<>'day' THEN RAISE EXCEPTION '日块必须引用日租订单'; END IF;
  IF (SELECT count(*) FROM rental_day_blocks WHERE rental_id=order_id)<>r.day_count
    OR EXISTS (SELECT 1 FROM rental_day_blocks b WHERE b.rental_id=order_id AND
       (b.day_index>r.day_count OR b.starts_at<>r.starts_at+(b.day_index-1)*interval '86400 seconds'
        OR b.price_version_id<>r.initial_price_version_id OR b.daily_price<>r.daily_price
        OR b.amount_minor<>round(r.daily_price*b.day_index*100)-round(r.daily_price*(b.day_index-1)*100)))
    OR NOT EXISTS (SELECT 1 FROM rental_allocations a WHERE a.rental_id=order_id
      AND ROW(a.server_id,a.gpu,a.cpu,a.memory_gib,a.storage_gib)=ROW(r.server_id,r.gpu,r.cpu,r.memory_gib,r.storage_gib))
    OR NOT EXISTS (SELECT 1 FROM rental_reservations z WHERE z.rental_id=order_id AND z.user_id=r.user_id AND z.amount_minor=0)
    OR (r.prepaid_minor>0 AND NOT EXISTS (SELECT 1 FROM wallet_transactions t
      WHERE t.rental_id=order_id AND t.kind='daily_prepay' AND t.target_user_id=r.user_id AND t.actor_user_id=r.user_id
        AND t.amount_minor=r.prepaid_minor AND t.occurred_at=r.starts_at))
    OR (r.prepaid_minor=0 AND EXISTS (SELECT 1 FROM wallet_transactions t WHERE t.rental_id=order_id AND t.kind='daily_prepay')) THEN
    RAISE EXCEPTION '日租预扣、容量、冻结价格或日块不一致';
  END IF;
  SELECT amount_minor INTO first_amount FROM rental_day_blocks WHERE rental_id=order_id AND day_index=1;
  IF (SELECT count(*) FROM rental_day_recognition_entries WHERE rental_id=order_id AND day_index=1)
       <>(CASE WHEN first_amount>0 THEN 2 ELSE 0 END)
     OR EXISTS (SELECT 1 FROM rental_day_recognition_entries e JOIN rental_day_blocks b USING(rental_id,day_index)
        WHERE e.rental_id=order_id AND (abs(e.amount_minor)<>b.amount_minor OR e.occurred_at<>b.starts_at
          OR NOT EXISTS(SELECT 1 FROM rental_day_recognition_entries other
             WHERE other.rental_id=e.rental_id AND other.day_index=e.day_index AND other.account<>e.account
               AND other.amount_minor=-e.amount_minor))) THEN
    RAISE EXCEPTION '日块递延转收入双分录不一致';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_day_order_complete AFTER INSERT ON hourly_rentals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.rental_mode='day') EXECUTE FUNCTION rental_verify_day_order();
CREATE CONSTRAINT TRIGGER rental_day_block_complete AFTER INSERT ON rental_day_blocks
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_day_order();
CREATE CONSTRAINT TRIGGER rental_day_recognition_complete AFTER INSERT ON rental_day_recognition_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_day_order();
CREATE CONSTRAINT TRIGGER rental_day_prepay_complete AFTER INSERT ON wallet_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='daily_prepay') EXECUTE FUNCTION rental_verify_day_order();

-- 按已确认权威订单投影。已知日租截止为半开；小时未承诺固定终点。
CREATE FUNCTION rental_booked_gpu(p_user uuid,p_at timestamptz) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce(sum(gpu),0) FROM hourly_rentals
 WHERE user_id=p_user AND starts_at<=p_at AND status IN ('active','billing_pending')
   AND (rental_mode='hour' OR scheduled_end_at>p_at)
$$;

CREATE FUNCTION rental_day_quota_covers(p_user uuid,p_gpu integer,p_start timestamptz,p_end timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH boundaries(point) AS (
   SELECT p_start
   UNION
   SELECT times.point FROM quota_policy_grants(p_user) g
     CROSS JOIN LATERAL (VALUES(g.starts_at),(g.expires_at),(g.replaced_at)) times(point)
     WHERE times.point>p_start AND times.point<p_end
   UNION
   SELECT r.scheduled_end_at FROM hourly_rentals r WHERE r.user_id=p_user AND r.rental_mode='day'
     AND r.status='active' AND r.scheduled_end_at>p_start AND r.scheduled_end_at<p_end
 )
 SELECT NOT EXISTS(SELECT 1 FROM boundaries WHERE rental_booked_gpu(p_user,point)+p_gpu>
   2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,point)),0))
$$;

CREATE FUNCTION rental_post_day_prepay(p_rental uuid,p_user uuid,p_amount bigint,p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE before_balance bigint; seq bigint; tx uuid:=gen_random_uuid(); ledger_key bytea;
BEGIN
  IF p_amount=0 THEN RETURN; END IF;
  SELECT balance_minor,last_sequence+1 INTO before_balance,seq FROM wallet_accounts
   WHERE user_id=p_user AND balance_minor-reserved_minor>=p_amount FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '余额不足，无法预扣完整日租' USING ERRCODE='P0003'; END IF;
  UPDATE wallet_accounts SET balance_minor=before_balance-p_amount,last_sequence=seq,updated_at=p_at WHERE user_id=p_user;
  INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,rental_id)
   VALUES(tx,'daily_prepay',p_user,p_user,p_amount,'按天 GPU 全额预扣',p_at,seq,p_rental);
  INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor)
   VALUES(tx,'wallet',p_user,-p_amount),(tx,'platform',NULL,p_amount);
  INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
   VALUES(gen_random_uuid(),tx,p_user,p_user,'按天 GPU 全额预扣',before_balance,before_balance-p_amount,gen_random_uuid(),p_at);
  ledger_key:=sha256(convert_to('daily-prepay:'||p_rental::text,'UTF8'));
  INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result)
   VALUES(ledger_key,ledger_key,tx,jsonb_build_object('rentalId',p_rental,'amountMinor',p_amount::text,'platformAccount','deferred'));
END $$;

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
   AND (t.kind IN ('initial_grant','rental_charge','daily_prepay') OR
      (o.kind='initial_grant' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
 ) THEN RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; p catalog_price_versions; at timestamptz; rate numeric; balance bigint; frozen bigint; template_id bigint; used_gpu integer; quota_limit integer; gpu_daily numeric; base_daily numeric; scheduled_end timestamptz;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student')
 OR p_gpu NOT BETWEEN 1 AND 1024 OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 THEN
 RAISE EXCEPTION '选配参数无效' USING ERRCODE='22023'; END IF;
 at:=clock_timestamp(); SELECT * INTO c FROM server_capacity WHERE id=p_server;
 IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 SELECT balance_minor,reserved_minor INTO balance,frozen FROM wallet_accounts WHERE user_id=p_user;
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
  'onSale',c.on_sale,'available',jsonb_build_object('gpu',c.gpu_total-c.gpu_occupied,'cpu',c.cpu_total-c.cpu_occupied,
  'memoryGiB',c.memory_gib_total-c.memory_gib_occupied,'storageGiB',c.storage_gib_total-c.storage_gib_occupied),
  'estimatedPayableSeconds',CASE WHEN rate=0 THEN NULL ELSE floor((coalesce(balance,0)-coalesce(frozen,0))*3600/(rate*100)) END);
END $$;

CREATE OR REPLACE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT rental_quote(p_user,p_server,p_gpu,p_cpu,p_memory,p_storage,NULL::integer)
$$;

CREATE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea,p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency; c server_capacity; p catalog_price_versions; at timestamptz;
 available bigint; seconds integer; reserve bigint; occupied bigint; quota_limit integer; rid uuid; iid uuid; result jsonb;
 due_id uuid; locked_server text; due_ids uuid[]; server_ids text[]; horizon integer; candidate integer; scheduled_end timestamptz; daily_rate numeric; upfront numeric; first_minor bigint;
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
 PERFORM quota_lock_account(p_user);
 -- 新消费先处理同一账户临近订单。所有将被触及的服务器父行按 ID 锁定，再逐单按截止和 ID 处理。
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids)) servers ORDER BY server_id) INTO server_ids;
 FOR locked_server IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=locked_server FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id)
   THEN RAISE EXCEPTION '待处理租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 IF server_ids IS DISTINCT FROM ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids)) servers ORDER BY server_id)
   THEN RAISE EXCEPTION '服务器锁集合已变化，请重试' USING ERRCODE='40001'; END IF;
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

CREATE OR REPLACE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT rental_purchase(p_user,p_server,p_gpu,p_cpu,p_memory,p_storage,p_price_version,p_template_version,p_key_hash,p_request_hash,NULL::integer)
$$;

CREATE OR REPLACE FUNCTION rental_advance_step(p_rental uuid,p_actor uuid,p_end boolean)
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
 IF r.rental_mode<>'hour' THEN RAISE EXCEPTION '该订单须走日租生命周期' USING ERRCODE='P0003'; END IF;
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

CREATE OR REPLACE FUNCTION rental_recover(p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; w wallet_accounts; z rental_reservations; at timestamptz;
 units numeric; due bigint; available bigint; future bigint; seconds integer; candidate integer; horizon integer; cap server_capacity; result jsonb;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
 IF r.status='ended' THEN RETURN jsonb_build_object('id',r.id,'status','ended','endedAt',r.ended_at); END IF;
 IF r.status<>'billing_pending' THEN RETURN rental_catch_up(p_rental); END IF;
 IF r.accepted_end_at IS NULL AND clock_timestamp()<r.paid_through THEN RETURN rental_catch_up(p_rental); END IF;
 IF r.rental_mode<>'hour' THEN RAISE EXCEPTION '该订单须走日租生命周期' USING ERRCODE='P0003'; END IF;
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

CREATE OR REPLACE FUNCTION rental_mark_worker_failure(p_rental uuid,p_attempt bigint,p_detail text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; at timestamptz; assignee uuid;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RETURN false; END IF;
 IF r.rental_mode<>'hour' THEN RETURN false; END IF;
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

CREATE OR REPLACE FUNCTION rental_prepare_wallet_spend(p_user uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE due_ids uuid[]; server_ids text[]; sid text; due_id uuid;
BEGIN
 PERFORM quota_lock_account(p_user);
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
  (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT DISTINCT server_id FROM hourly_rentals WHERE id=ANY(due_ids) ORDER BY server_id) INTO server_ids;
 FOR sid IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=sid FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND
  (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id)
  OR server_ids IS DISTINCT FROM ARRAY(SELECT DISTINCT server_id FROM hourly_rentals WHERE id=ANY(due_ids) ORDER BY server_id)
  THEN RAISE EXCEPTION '待处理租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 FOR due_id IN SELECT unnest(due_ids) LOOP
  IF (SELECT status FROM hourly_rentals WHERE id=due_id)='billing_pending' THEN PERFORM rental_recover(due_id);
  ELSE PERFORM rental_catch_up(due_id); END IF;
 END LOOP;
 RETURN NOT EXISTS(SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND (status='billing_pending' OR
  (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))));
END $$;

CREATE OR REPLACE FUNCTION rental_wallet_spend_allowed(p_user uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT NOT EXISTS(SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode='hour' AND (status='billing_pending'
  OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))))
$$;

CREATE OR REPLACE FUNCTION rental_due_ids(p_limit integer) RETURNS TABLE(id uuid,attempt bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE picked uuid; maximum integer:=greatest(0,least(p_limit,100));
BEGIN
 -- 领取只锁任务行；提交领取事务之后，领域命令从配额账户开始按全局锁序重新执行。
 INSERT INTO rental_worker_claims(rental_id,lease_until)
 SELECT r.id,'-infinity'::timestamptz FROM hourly_rentals r
 WHERE r.rental_mode='hour' AND ((r.status='active' AND r.paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) OR r.status='billing_pending')
 ON CONFLICT(rental_id) DO NOTHING;
 FOR picked IN
  SELECT c.rental_id FROM rental_worker_claims c JOIN hourly_rentals r ON r.id=c.rental_id
  WHERE c.lease_until<=clock_timestamp() AND r.rental_mode='hour' AND
   ((r.status='active' AND r.paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) OR r.status='billing_pending')
  ORDER BY r.paid_through,c.rental_id LIMIT maximum FOR UPDATE OF c SKIP LOCKED
 LOOP
  UPDATE rental_worker_claims SET lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1 WHERE rental_id=picked
   RETURNING rental_id,attempts INTO id,attempt;
  RETURN NEXT;
 END LOOP;
END $$;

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
 'postedMinor',r.posted_minor::text,'reservedMinor',z.amount_minor::text,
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

REVOKE ALL ON TABLE rental_day_blocks,rental_day_recognition_entries FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_verify_day_order(),rental_booked_gpu(uuid,timestamptz),
 rental_day_quota_covers(uuid,integer,timestamptz,timestamptz),rental_post_day_prepay(uuid,uuid,bigint,timestamptz),
 rental_quote(uuid,text,integer,integer,integer,integer,integer),
 rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_quote(uuid,text,integer,integer,integer,integer,integer),
 rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea,integer) TO gridline_runtime;
