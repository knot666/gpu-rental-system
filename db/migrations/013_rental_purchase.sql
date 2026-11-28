-- Epic 3：模板版本及小时订单。目录种子占用属于独立基线，不伪造为订单。
CREATE TABLE rental_template_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code text NOT NULL,
  version integer NOT NULL, title text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(code,version)
);
INSERT INTO rental_template_versions(code,version,title) VALUES ('gridline-ubuntu',1,'Ubuntu 22.04 · CUDA 基础环境');
CREATE FUNCTION rental_template_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '模板版本不可改写'; END $$;
CREATE TRIGGER rental_template_no_change BEFORE UPDATE OR DELETE ON rental_template_versions FOR EACH ROW EXECUTE FUNCTION rental_template_immutable();

CREATE TABLE rental_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth_users(id),
  server_id text NOT NULL REFERENCES server_capacity(id), template_version_id bigint NOT NULL REFERENCES rental_template_versions(id),
  run_state text NOT NULL DEFAULT 'gpu_running' CHECK (run_state IN ('gpu_running','stopped')),
  data_state text NOT NULL DEFAULT 'active_data' CHECK (data_state IN ('active_data','retained')),
  runtime_version bigint NOT NULL DEFAULT 1 CHECK(runtime_version>0),
  data_version bigint NOT NULL DEFAULT 1 CHECK(data_version>0),
  retained_until timestamptz, created_at timestamptz NOT NULL
);
CREATE TABLE hourly_rentals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id uuid NOT NULL REFERENCES rental_instances(id),
  user_id uuid NOT NULL REFERENCES auth_users(id), server_id text NOT NULL REFERENCES server_capacity(id),
  initial_price_version_id bigint NOT NULL REFERENCES catalog_price_versions(id),
  gpu integer NOT NULL CHECK(gpu>0), cpu integer NOT NULL CHECK(cpu>0), memory_gib integer NOT NULL CHECK(memory_gib>0),
  storage_gib integer NOT NULL CHECK(storage_gib>0), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','billing_pending','ended')),
  entitlement_version bigint NOT NULL DEFAULT 1 CHECK(entitlement_version>0),
  starts_at timestamptz NOT NULL, paid_through timestamptz NOT NULL,
  accounted_through timestamptz NOT NULL, exact_cost_minor numeric(30,12) NOT NULL DEFAULT 0 CHECK(exact_cost_minor>=0),
  posted_minor bigint NOT NULL DEFAULT 0 CHECK(posted_minor>=0), ended_at timestamptz,
  accepted_end_at timestamptz, billing_pending_since timestamptz,
  CHECK (paid_through>starts_at AND accounted_through>=starts_at AND accounted_through<=paid_through),
  CHECK ((status='ended' AND ended_at IS NOT NULL) OR (status<>'ended' AND ended_at IS NULL))
);
CREATE UNIQUE INDEX hourly_one_active_instance ON hourly_rentals(instance_id) WHERE status IN ('active','billing_pending');
CREATE INDEX hourly_due ON hourly_rentals(paid_through) WHERE status IN ('active','billing_pending');
CREATE INDEX hourly_owner ON hourly_rentals(user_id,starts_at DESC);
CREATE FUNCTION rental_instance_versions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.runtime_version:=OLD.runtime_version+CASE WHEN NEW.run_state IS DISTINCT FROM OLD.run_state THEN 1 ELSE 0 END;
 NEW.data_version:=OLD.data_version+CASE WHEN NEW.data_state IS DISTINCT FROM OLD.data_state OR
   NEW.retained_until IS DISTINCT FROM OLD.retained_until THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;
CREATE TRIGGER rental_instance_version_update BEFORE UPDATE ON rental_instances FOR EACH ROW EXECUTE FUNCTION rental_instance_versions();
CREATE FUNCTION rental_entitlement_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.entitlement_version:=OLD.entitlement_version+CASE WHEN NEW.status IS DISTINCT FROM OLD.status OR
   NEW.paid_through IS DISTINCT FROM OLD.paid_through OR NEW.accepted_end_at IS DISTINCT FROM OLD.accepted_end_at THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;
CREATE TRIGGER rental_entitlement_version_update BEFORE UPDATE ON hourly_rentals FOR EACH ROW EXECUTE FUNCTION rental_entitlement_version();
CREATE FUNCTION rental_initial_price_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.initial_price_version_id IS DISTINCT FROM OLD.initial_price_version_id THEN
  RAISE EXCEPTION '订单初始价格版本不可改写';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER hourly_initial_price_immutable BEFORE UPDATE ON hourly_rentals
 FOR EACH ROW EXECUTE FUNCTION rental_initial_price_immutable();
CREATE TABLE rental_allocations (
  rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), server_id text NOT NULL REFERENCES server_capacity(id),
  gpu integer NOT NULL CHECK(gpu>0),cpu integer NOT NULL CHECK(cpu>0),memory_gib integer NOT NULL CHECK(memory_gib>0),
  storage_gib integer NOT NULL CHECK(storage_gib>0), active boolean NOT NULL DEFAULT true
);
CREATE TABLE rental_reservations (
  rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), user_id uuid NOT NULL REFERENCES wallet_accounts(user_id),
  amount_minor bigint NOT NULL CHECK(amount_minor>=0), updated_at timestamptz NOT NULL
);
ALTER TABLE wallet_accounts ADD COLUMN reserved_minor bigint NOT NULL DEFAULT 0 CHECK(reserved_minor>=0 AND reserved_minor<=balance_minor);
CREATE TABLE rental_idempotency (
  key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),request_hash bytea NOT NULL CHECK(octet_length(request_hash)=32),
  user_id uuid NOT NULL REFERENCES auth_users(id),result jsonb NOT NULL,created_at timestamptz NOT NULL,
  PRIMARY KEY(user_id,key_hash)
);
CREATE TABLE rental_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
  event text NOT NULL CHECK(event IN ('purchase','settle','end','pending','recover','end_request')),
  actor_user_id uuid REFERENCES auth_users(id), occurred_at timestamptz NOT NULL, detail jsonb NOT NULL
);
CREATE TRIGGER rental_audit_no_change BEFORE UPDATE OR DELETE ON rental_audit FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER rental_idempotency_no_change BEFORE UPDATE OR DELETE ON rental_idempotency FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

-- 冻结必须和每个订单的活动预留一致；四维占用含迁移前受控目录基线。
CREATE TABLE rental_capacity_baseline AS SELECT id AS server_id,gpu_occupied AS gpu,cpu_occupied AS cpu,
  memory_gib_occupied AS memory_gib,storage_gib_occupied AS storage_gib FROM server_capacity;
ALTER TABLE rental_capacity_baseline ADD PRIMARY KEY(server_id);
CREATE FUNCTION rental_verify_reservation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE uid uuid := COALESCE(NEW.user_id,OLD.user_id);
BEGIN
 IF EXISTS (SELECT 1 FROM wallet_accounts a WHERE a.user_id=uid AND a.reserved_minor<>(
   SELECT coalesce(sum(r.amount_minor),0) FROM rental_reservations r WHERE r.user_id=uid)) THEN
   RAISE EXCEPTION '钱包冻结与订单预留不一致'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_reservation_account AFTER INSERT OR UPDATE ON wallet_accounts
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_reservation();
CREATE CONSTRAINT TRIGGER rental_reservation_row AFTER INSERT OR UPDATE OR DELETE ON rental_reservations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_reservation();
CREATE FUNCTION rental_verify_capacity() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE sid text; old_sid text; new_sid text;
BEGIN
 IF TG_OP<>'INSERT' THEN
  IF TG_TABLE_NAME='server_capacity' THEN old_sid:=OLD.id; ELSE old_sid:=OLD.server_id; END IF;
 END IF;
 IF TG_OP<>'DELETE' THEN
  IF TG_TABLE_NAME='server_capacity' THEN new_sid:=NEW.id; ELSE new_sid:=NEW.server_id; END IF;
 END IF;
 FOR sid IN SELECT DISTINCT unnest(ARRAY[old_sid,new_sid]) LOOP
 IF sid IS NOT NULL AND EXISTS (SELECT 1 FROM server_capacity c JOIN rental_capacity_baseline b ON b.server_id=c.id WHERE c.id=sid AND
  (c.gpu_occupied<>b.gpu+coalesce((SELECT sum(gpu) FROM rental_allocations WHERE server_id=sid AND active),0)
   OR c.cpu_occupied<>b.cpu+coalesce((SELECT sum(cpu) FROM rental_allocations WHERE server_id=sid AND active),0)
   OR c.memory_gib_occupied<>b.memory_gib+coalesce((SELECT sum(memory_gib) FROM rental_allocations WHERE server_id=sid AND active),0)
   OR c.storage_gib_occupied<>b.storage_gib+coalesce((SELECT sum(storage_gib) FROM rental_allocations WHERE server_id=sid),0))) THEN
   RAISE EXCEPTION '容量计数与分配不一致'; END IF;
 END LOOP;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_capacity_account AFTER UPDATE ON server_capacity
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_capacity();
CREATE CONSTRAINT TRIGGER rental_capacity_allocation AFTER INSERT OR UPDATE OR DELETE ON rental_allocations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_capacity();

-- 开放只读报价；精确十进制在数据库计算，客户端值只作估算。
CREATE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; p catalog_price_versions; at timestamptz; rate numeric; balance bigint; frozen bigint; template_id bigint; used_gpu integer; quota_limit integer;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student')
 OR p_gpu NOT BETWEEN 1 AND 1024 OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 THEN
 RAISE EXCEPTION '选配参数无效' USING ERRCODE='22023'; END IF;
 at:=clock_timestamp(); SELECT * INTO c FROM server_capacity WHERE id=p_server;
 IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 SELECT balance_minor,reserved_minor INTO balance,frozen FROM wallet_accounts WHERE user_id=p_user;
 SELECT coalesce(sum(gpu),0) INTO used_gpu FROM hourly_rentals WHERE user_id=p_user AND status IN ('active','billing_pending');
 SELECT 2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,at)),0) INTO quota_limit;
 SELECT id INTO template_id FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1;
 rate:=p.gpu_hourly*p_gpu+p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage;
 RETURN jsonb_build_object('serverId',p_server,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage,
  'mode','hour','hourlyPrice',rate::text,'priceVersionId',p.id::text,'templateVersionId',template_id::text,
  'serverName',c.name,'gpuModel',c.gpu_model,'gpuPrice',(p.gpu_hourly*p_gpu)::text,
  'basePrice',(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)::text,
  'gpuLimit',quota_limit,'occupiedGpu',used_gpu,'availableGpu',greatest(0,quota_limit-used_gpu),
  'dailyPrice',(p.gpu_daily*p_gpu+(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)*24)::text,
  'noCardHourlyPrice',(p.cpu_hourly*p_cpu+p.memory_gib_hourly*p_memory+p.storage_gib_hourly*p_storage)::text,
  'balanceMinor',coalesce(balance,0)::text,'availableMinor',(coalesce(balance,0)-coalesce(frozen,0))::text,'snapshotAt',at,
  'onSale',c.on_sale,'available',jsonb_build_object('gpu',c.gpu_total-c.gpu_occupied,'cpu',c.cpu_total-c.cpu_occupied,
  'memoryGiB',c.memory_gib_total-c.memory_gib_occupied,'storageGiB',c.storage_gib_total-c.storage_gib_occupied),
  'estimatedPayableSeconds',CASE WHEN rate=0 THEN NULL ELSE floor((coalesce(balance,0)-coalesce(frozen,0))*3600/(rate*100)) END);
END $$;

CREATE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency; c server_capacity; p catalog_price_versions; at timestamptz;
 available bigint; seconds integer; reserve bigint; occupied integer; quota_limit integer; rid uuid; iid uuid; result jsonb;
 due_id uuid; locked_server text; due_ids uuid[]; server_ids text[]; horizon integer; candidate integer;
BEGIN
 IF octet_length(p_key_hash)<>32 OR octet_length(p_request_hash)<>32 OR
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
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids)) servers ORDER BY server_id) INTO server_ids;
 FOR locked_server IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=locked_server FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND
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
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借尚未连续续保，请重试' USING ERRCODE='40001'; END IF;
 SELECT * INTO c FROM server_capacity WHERE id=p_server FOR UPDATE;
 IF NOT FOUND OR NOT c.on_sale THEN RAISE EXCEPTION '服务器停售或不存在' USING ERRCODE='P0002'; END IF;
 IF c.gpu_total-c.gpu_occupied<p_gpu THEN RAISE EXCEPTION 'GPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.cpu_total-c.cpu_occupied<p_cpu THEN RAISE EXCEPTION 'CPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.memory_gib_total-c.memory_gib_occupied<p_memory THEN RAISE EXCEPTION '内存容量不足' USING ERRCODE='P0003'; END IF;
 IF c.storage_gib_total-c.storage_gib_occupied<p_storage THEN RAISE EXCEPTION '存储容量不足' USING ERRCODE='P0003'; END IF;
 -- 用户账户锁使跨服务器购买和审批串行；此处核对权威 Rental，种子占用不计入个人权益。
 SELECT coalesce(sum(gpu),0) INTO occupied FROM hourly_rentals WHERE user_id=p_user AND status IN ('active','billing_pending');
 IF NOT EXISTS (SELECT 1 FROM rental_template_versions WHERE id=p_template_version) THEN RAISE EXCEPTION '模板版本不存在' USING ERRCODE='P0003'; END IF;
 INSERT INTO wallet_accounts(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
 SELECT balance_minor-reserved_minor INTO available FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND status='billing_pending') THEN RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 -- 钱包行锁后取唯一业务时刻，避免等锁跨过价格或配额生效边界。
 at:=clock_timestamp();
 SELECT 2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,at)),0) INTO quota_limit;
 IF occupied+p_gpu>quota_limit THEN RAISE EXCEPTION 'GPU 配额不足' USING ERRCODE='P0003'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 IF p.id IS DISTINCT FROM p_price_version THEN RAISE EXCEPTION '价格已变化，请重新确认' USING ERRCODE='P0003'; END IF;
 SELECT horizon_seconds INTO horizon FROM rental_billing_policy WHERE singleton;
 seconds:=horizon;
 -- 先建立候选订单，再用整段不可变价格版本算冻结上界；任何跨段欠额都回缩为可付整数秒。
 INSERT INTO rental_instances(user_id,server_id,template_version_id,created_at) VALUES(p_user,p_server,p_template_version,at) RETURNING id INTO iid;
 INSERT INTO hourly_rentals(instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,starts_at,paid_through,accounted_through)
  VALUES(iid,p_user,p_server,p.id,p_gpu,p_cpu,p_memory,p_storage,at,at+horizon*interval '1 second',at) RETURNING id INTO rid;
 FOR candidate IN REVERSE horizon..1 LOOP
  reserve:=ceil(rental_cost_units(rid,at+candidate*interval '1 second')/360000000000)::bigint;
  IF reserve<=available THEN seconds:=candidate; EXIT; END IF;
 END LOOP;
 IF reserve>available THEN seconds:=0; END IF;
 IF seconds<1 THEN RAISE EXCEPTION '余额不足，无法保障下一秒' USING ERRCODE='P0003'; END IF;
 UPDATE hourly_rentals SET paid_through=at+seconds*interval '1 second' WHERE id=rid;
 INSERT INTO rental_allocations(rental_id,server_id,gpu,cpu,memory_gib,storage_gib) VALUES(rid,p_server,p_gpu,p_cpu,p_memory,p_storage);
 UPDATE server_capacity SET gpu_occupied=gpu_occupied+p_gpu,cpu_occupied=cpu_occupied+p_cpu,
 memory_gib_occupied=memory_gib_occupied+p_memory,storage_gib_occupied=storage_gib_occupied+p_storage,updated_at=at WHERE id=p_server;
 INSERT INTO student_gpu_usage(user_id,occupied_gpu,updated_at) VALUES(p_user,p_gpu,at) ON CONFLICT(user_id)
 DO UPDATE SET occupied_gpu=student_gpu_usage.occupied_gpu+excluded.occupied_gpu,updated_at=at;
 UPDATE wallet_accounts SET reserved_minor=reserved_minor+reserve,updated_at=at WHERE user_id=p_user;
 INSERT INTO rental_reservations(rental_id,user_id,amount_minor,updated_at) VALUES(rid,p_user,reserve,at);
 INSERT INTO catalog_active_price_targets(rental_id,server_id,user_id,rental_kind) VALUES(rid,p_server,p_user,'hourly_gpu');
 -- 冻结流水在 014 增量安装后统一补记：013 只建立初始预留，014 的触发器会自动记录。
 INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(rid,'purchase',p_user,at,jsonb_build_object('priceVersionId',p.id,'reservedMinor',reserve));
 result:=jsonb_build_object('id',rid,'instanceId',iid,'userId',p_user,'serverId',p_server,'status','active',
 'startsAt',at,'paidThrough',at+seconds*interval '1 second','reservedMinor',reserve::text,'priceVersionId',p.id::text,
 'templateVersionId',p_template_version::text,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage);
 INSERT INTO rental_idempotency(key_hash,request_hash,user_id,result,created_at) VALUES(p_key_hash,p_request_hash,p_user,result,at);
 -- 锁等待、费用计算期间可能有另一单刚跨过 A 阈值；绝不在该状态提交新消费。
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND id<>rid AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND id<>rid AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON rental_template_versions,rental_instances,hourly_rentals,rental_allocations,rental_reservations,
 rental_idempotency,rental_audit,rental_capacity_baseline FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_quote(uuid,text,integer,integer,integer,integer),
 rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea) FROM PUBLIC;
GRANT SELECT ON rental_template_versions TO gridline_runtime;
GRANT EXECUTE ON FUNCTION rental_quote(uuid,text,integer,integer,integer,integer),
 rental_purchase(uuid,text,integer,integer,integer,integer,bigint,bigint,bytea,bytea) TO gridline_runtime;
