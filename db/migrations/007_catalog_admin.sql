-- 运行账号不得直接修改容量或价格；命令先锁 server_capacity 父行。
ALTER TABLE server_capacity ADD COLUMN daily_rental_max_days integer NOT NULL DEFAULT 30 CHECK (daily_rental_max_days BETWEEN 1 AND 365);

CREATE TABLE catalog_admin_idempotency (
  key_hash bytea PRIMARY KEY CHECK (octet_length(key_hash)=32),
  request_hash bytea NOT NULL CHECK (octet_length(request_hash)=32),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE catalog_admin_audit (
  id uuid PRIMARY KEY, server_id text NOT NULL REFERENCES server_capacity(id),
  actor_user_id uuid NOT NULL REFERENCES auth_users(id), request_id text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  before_state jsonb NOT NULL, after_state jsonb NOT NULL,
  occurred_at timestamptz NOT NULL
);
-- 后续购买/结束事务须在相同父锁下登记和撤销受影响的小时、无卡用户。
CREATE TABLE catalog_active_price_targets (
  rental_id uuid PRIMARY KEY,
  server_id text NOT NULL REFERENCES server_capacity(id), user_id uuid NOT NULL REFERENCES auth_users(id),
  rental_kind text NOT NULL CHECK (rental_kind IN ('hourly_gpu','no_card'))
);
CREATE INDEX catalog_active_targets_server_idx ON catalog_active_price_targets(server_id,user_id);
CREATE TABLE catalog_notices (
  id uuid PRIMARY KEY, server_id text NOT NULL REFERENCES server_capacity(id),
  user_id uuid NOT NULL REFERENCES auth_users(id), price_version_id bigint NOT NULL REFERENCES catalog_price_versions(id),
  title text NOT NULL, content text NOT NULL, effective_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL, read_at timestamptz,
  UNIQUE (price_version_id,user_id)
);
CREATE TABLE catalog_notice_outbox (
  id uuid PRIMARY KEY, notice_id uuid NOT NULL UNIQUE REFERENCES catalog_notices(id),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text, available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz
);
CREATE INDEX catalog_outbox_pending_idx ON catalog_notice_outbox(available_at,id) WHERE state IN ('pending','failed');

CREATE FUNCTION catalog_price_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '价格版本不可改写' USING ERRCODE='23514'; END $$;
CREATE TRIGGER catalog_price_no_mutation BEFORE UPDATE OR DELETE ON catalog_price_versions
  FOR EACH ROW EXECUTE FUNCTION catalog_price_immutable();
CREATE FUNCTION catalog_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '审计记录不可改写' USING ERRCODE='23514'; END $$;
CREATE TRIGGER catalog_audit_no_mutation BEFORE UPDATE OR DELETE ON catalog_admin_audit
  FOR EACH ROW EXECUTE FUNCTION catalog_audit_immutable();

-- 事务内同时完成幂等、父锁、四维复核、价格、通知与审计。
-- runtime 不拥有任何业务表写权限，不能拆开这些步骤调用。
CREATE FUNCTION catalog_admin_command(p_actor uuid,p_id text,p_input jsonb,p_key_hash bytea,p_request_hash bytea,p_request_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; after_c server_capacity; old_price catalog_price_versions;
  prior catalog_admin_idempotency; p jsonb; price_row catalog_price_versions;
  target record; target_count integer:=0; at timestamptz; effective timestamptz;
  server_result jsonb; price_result jsonb:=NULL; result jsonb;
  gpu integer; cpu integer; memory integer; storage integer; days integer;
  model text; reason text; sale boolean; numeric_value numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN
    RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501';
  END IF;
  IF p_id !~ '^[a-z][a-z0-9-]{1,31}$' OR octet_length(p_key_hash)<>32 OR octet_length(p_request_hash)<>32
     OR p_request_id IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
     OR p_input ?| array['id','occupied','updatedAt'] THEN
    RAISE EXCEPTION '配置无效' USING ERRCODE='22023';
  END IF;
  IF NOT p_input ?& array['reason','gpuModel','onSale','gpuTotal','cpuTotal','memoryGiBTotal','storageGiBTotal','dailyRentalMaxDays']
    OR (SELECT count(*) FROM jsonb_object_keys(p_input)) NOT IN (8,9) THEN
    RAISE EXCEPTION '配置无效' USING ERRCODE='22023';
  END IF;
  reason:=btrim(p_input->>'reason'); model:=btrim(p_input->>'gpuModel');
  IF jsonb_typeof(p_input->'reason')<>'string' OR length(reason) NOT BETWEEN 1 AND 500
    OR jsonb_typeof(p_input->'gpuModel')<>'string' OR length(model) NOT BETWEEN 1 AND 100
    OR jsonb_typeof(p_input->'onSale')<>'boolean' THEN
    RAISE EXCEPTION '配置无效' USING ERRCODE='22023';
  END IF;
  sale:=(p_input->>'onSale')::boolean;
  IF NOT (p_input->>'gpuTotal' ~ '^(0|[1-9][0-9]{0,9})$'
    AND p_input->>'cpuTotal' ~ '^(0|[1-9][0-9]{0,9})$'
    AND p_input->>'memoryGiBTotal' ~ '^(0|[1-9][0-9]{0,9})$'
    AND p_input->>'storageGiBTotal' ~ '^(0|[1-9][0-9]{0,9})$'
    AND p_input->>'dailyRentalMaxDays' ~ '^(0|[1-9][0-9]{0,2})$') THEN
    RAISE EXCEPTION '配置无效' USING ERRCODE='22023';
  END IF;
  gpu:=(p_input->>'gpuTotal')::integer; cpu:=(p_input->>'cpuTotal')::integer;
  memory:=(p_input->>'memoryGiBTotal')::integer; storage:=(p_input->>'storageGiBTotal')::integer;
  days:=(p_input->>'dailyRentalMaxDays')::integer;
  IF days NOT BETWEEN 1 AND 365 THEN RAISE EXCEPTION '日租上限无效' USING ERRCODE='22023'; END IF;
  p:=p_input->'price';
  IF p IS NOT NULL THEN
    IF jsonb_typeof(p)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(p))<>6 OR
      NOT p ?& array['effectiveAt','gpuHourly','gpuDaily','cpuHourly','memoryGiBHourly','storageGiBHourly'] OR
      p->>'effectiveAt' !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$' THEN
      RAISE EXCEPTION '价格配置无效' USING ERRCODE='22023';
    END IF;
    FOREACH model IN ARRAY array['gpuHourly','gpuDaily','cpuHourly','memoryGiBHourly','storageGiBHourly'] LOOP
      IF jsonb_typeof(p->model)<>'string' OR p->>model !~ '^(0|[1-9][0-9]{0,7})(\.[0-9]{1,4})?$' THEN
        RAISE EXCEPTION '价格必须为非负精确值' USING ERRCODE='22023';
      END IF;
      numeric_value:=(p->>model)::numeric;
      IF numeric_value<0 THEN RAISE EXCEPTION '价格不能为负' USING ERRCODE='22023'; END IF;
    END LOOP;
    model:=btrim(p_input->>'gpuModel');
    effective:=(p->>'effectiveAt')::timestamptz;
  END IF;
  SELECT * INTO prior FROM catalog_admin_idempotency WHERE key_hash=p_key_hash;
  IF FOUND THEN
    IF prior.request_hash<>p_request_hash THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
    RETURN prior.result;
  END IF;
  PERFORM pg_advisory_xact_lock(('x'||encode(substring(p_key_hash FROM 1 FOR 8),'hex'))::bit(64)::bigint);
  SELECT * INTO prior FROM catalog_admin_idempotency WHERE key_hash=p_key_hash;
  IF FOUND THEN
    IF prior.request_hash<>p_request_hash THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
    RETURN prior.result;
  END IF;
  SELECT * INTO c FROM server_capacity WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
  IF gpu<c.gpu_occupied THEN RAISE EXCEPTION 'GPU 容量不能低于已占 %',c.gpu_occupied USING ERRCODE='22023'; END IF;
  IF cpu<c.cpu_occupied THEN RAISE EXCEPTION 'CPU 容量不能低于已占 %',c.cpu_occupied USING ERRCODE='22023'; END IF;
  IF memory<c.memory_gib_occupied THEN RAISE EXCEPTION '内存容量不能低于已占 %',c.memory_gib_occupied USING ERRCODE='22023'; END IF;
  IF storage<c.storage_gib_occupied THEN RAISE EXCEPTION '存储容量不能低于已占 %',c.storage_gib_occupied USING ERRCODE='22023'; END IF;
  IF p IS NOT NULL THEN
    SELECT count(DISTINCT user_id) INTO target_count FROM catalog_active_price_targets WHERE server_id=p_id;
  END IF;
  -- 最终锁后校验完成，再捕获这一成功命令的时间。
  at:=clock_timestamp();
  IF p IS NOT NULL AND effective<at+(CASE WHEN target_count>0 THEN interval '24 hours' ELSE interval '0 seconds' END) THEN
    RAISE EXCEPTION '%',CASE WHEN target_count>0 THEN '受影响的运行中用户须提前至少 24 小时收到通知' ELSE '价格生效时间不能早于命令成功时间' END USING ERRCODE='22023';
  END IF;
  UPDATE server_capacity SET gpu_model=model,on_sale=sale,gpu_total=gpu,cpu_total=cpu,
    memory_gib_total=memory,storage_gib_total=storage,daily_rental_max_days=days,updated_at=at
    WHERE id=p_id RETURNING * INTO after_c;
  IF p IS NOT NULL THEN
    INSERT INTO catalog_price_versions(server_id,effective_at,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly)
      VALUES (p_id,effective,(p->>'gpuHourly')::numeric,(p->>'gpuDaily')::numeric,(p->>'cpuHourly')::numeric,
        (p->>'memoryGiBHourly')::numeric,(p->>'storageGiBHourly')::numeric) RETURNING * INTO price_row;
    price_result:=jsonb_build_object('versionId',price_row.id::text,'effectiveAt',price_row.effective_at,
      'gpuHourly',price_row.gpu_hourly::text,'gpuDaily',price_row.gpu_daily::text,
      'cpuHourly',price_row.cpu_hourly::text,'memoryGiBHourly',price_row.memory_gib_hourly::text,
      'storageGiBHourly',price_row.storage_gib_hourly::text);
    FOR target IN SELECT DISTINCT user_id FROM catalog_active_price_targets WHERE server_id=p_id ORDER BY user_id LOOP
      DECLARE notice_id uuid:=gen_random_uuid();
      BEGIN
        INSERT INTO catalog_notices(id,server_id,user_id,price_version_id,title,content,effective_at,created_at)
          VALUES (notice_id,p_id,target.user_id,price_row.id,'资源价格即将调整',
            c.name||' 的新价格将于 '||effective::text||' 生效；已成交的历史价格不追改。',effective,at);
        INSERT INTO catalog_notice_outbox(id,notice_id,available_at) VALUES (gen_random_uuid(),notice_id,at);
      END;
    END LOOP;
  END IF;
  server_result:=jsonb_build_object('id',after_c.id,'name',after_c.name,'gpuModel',after_c.gpu_model,'onSale',after_c.on_sale,
    'gpu',jsonb_build_object('total',after_c.gpu_total,'occupied',after_c.gpu_occupied,'available',after_c.gpu_total-after_c.gpu_occupied),
    'cpu',jsonb_build_object('total',after_c.cpu_total,'occupied',after_c.cpu_occupied,'available',after_c.cpu_total-after_c.cpu_occupied),
    'memoryGiB',jsonb_build_object('total',after_c.memory_gib_total,'occupied',after_c.memory_gib_occupied,'available',after_c.memory_gib_total-after_c.memory_gib_occupied),
    'storageGiB',jsonb_build_object('total',after_c.storage_gib_total,'occupied',after_c.storage_gib_occupied,'available',after_c.storage_gib_total-after_c.storage_gib_occupied),
    'dailyRentalMaxDays',after_c.daily_rental_max_days,'updatedAt',after_c.updated_at);
  result:=jsonb_build_object('server',server_result,'price',price_result,'affectedUsers',target_count,'occurredAt',at);
  INSERT INTO catalog_admin_audit(id,server_id,actor_user_id,request_id,reason,before_state,after_state,occurred_at)
    VALUES (gen_random_uuid(),p_id,p_actor,p_request_id,reason,to_jsonb(c),jsonb_build_object('server',to_jsonb(after_c),'price',price_result),at);
  INSERT INTO catalog_admin_idempotency(key_hash,request_hash,result) VALUES (p_key_hash,p_request_hash,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION catalog_admin_command(uuid,text,jsonb,bytea,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_admin_command(uuid,text,jsonb,bytea,bytea,text) TO gridline_runtime;

CREATE FUNCTION catalog_retry_notice(p_actor uuid,p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN
    RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501';
  END IF;
  UPDATE catalog_notice_outbox SET state='pending',available_at=clock_timestamp(),last_error=NULL
    WHERE id=p_id AND state='failed' RETURNING true INTO changed;
  RETURN coalesce(changed,false);
END $$;
REVOKE ALL ON FUNCTION catalog_retry_notice(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_retry_notice(uuid,uuid) TO gridline_runtime;
GRANT SELECT ON catalog_admin_audit,catalog_notices,catalog_notice_outbox,catalog_active_price_targets TO gridline_runtime;

-- 投递器使用独立数据库角色；API 运行角色不能领取或伪造投递结果。
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='gridline_notice_worker') THEN
    CREATE ROLE gridline_notice_worker NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO gridline_notice_worker;
CREATE FUNCTION catalog_claim_notices(p_limit integer)
RETURNS TABLE(outbox_id uuid,user_id uuid,title text,content text,attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM catalog_notice_outbox o WHERE o.state='pending' AND o.available_at<=clock_timestamp()
    ORDER BY o.available_at,o.id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE catalog_notice_outbox o SET state='sending',attempts=o.attempts+1
    FROM picked WHERE o.id=picked.id RETURNING o.id,o.notice_id,o.attempts
  ) SELECT claimed.id,n.user_id,n.title,n.content,claimed.attempts
    FROM claimed JOIN catalog_notices n ON n.id=claimed.notice_id;
END $$;
CREATE FUNCTION catalog_finish_notice(p_id uuid,p_success boolean,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
  IF p_success IS NULL OR (NOT p_success AND length(btrim(coalesce(p_error,''))) NOT BETWEEN 1 AND 1000) THEN
    RAISE EXCEPTION '投递结果无效' USING ERRCODE='22023';
  END IF;
  UPDATE catalog_notice_outbox SET state=CASE WHEN p_success THEN 'sent' ELSE 'failed' END,
    last_error=CASE WHEN p_success THEN NULL ELSE p_error END,
    delivered_at=CASE WHEN p_success THEN clock_timestamp() ELSE NULL END
  WHERE id=p_id AND state='sending' RETURNING true INTO changed;
  RETURN coalesce(changed,false);
END $$;
REVOKE ALL ON FUNCTION catalog_claim_notices(integer),catalog_finish_notice(uuid,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_claim_notices(integer),catalog_finish_notice(uuid,boolean,text) TO gridline_notice_worker;

-- 后续 Allocation 的购买/恢复事务先锁同一父行，再检查新售与四维余量。
-- 单独调用仅作为受控契约验证；不能代替未来订单事务的完整复核。
CREATE FUNCTION catalog_lock_for_new_sale(p_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE open_for_sale boolean;
BEGIN
  SELECT on_sale INTO open_for_sale FROM server_capacity WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
  IF NOT open_for_sale THEN RAISE EXCEPTION '服务器已暂停新售' USING ERRCODE='22023'; END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION catalog_lock_for_new_sale(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_lock_for_new_sale(text) TO gridline_runtime;
