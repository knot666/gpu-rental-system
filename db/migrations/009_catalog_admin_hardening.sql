-- 在已应用的 007/008 上增量收紧权限、并发版本和可审计重排。
ALTER TABLE server_capacity ADD COLUMN config_revision bigint NOT NULL DEFAULT 0 CHECK (config_revision>=0);
ALTER TABLE catalog_admin_audit ADD COLUMN event text NOT NULL DEFAULT 'server_update'
  CHECK (event IN ('server_update','notice_retry'));
REVOKE SELECT ON catalog_admin_audit,catalog_notices,catalog_notice_outbox,catalog_active_price_targets FROM gridline_runtime;

-- 旧签名的无审计重排入口必须失效。
REVOKE ALL ON FUNCTION catalog_retry_notice(uuid,uuid) FROM gridline_runtime;
DROP FUNCTION catalog_retry_notice(uuid,uuid);

CREATE OR REPLACE FUNCTION catalog_admin_command(p_actor uuid,p_id text,p_input jsonb,p_key_hash bytea,p_request_hash bytea,p_request_id text)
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
  IF NOT p_input ?& array['reason','gpuModel','onSale','gpuTotal','cpuTotal','memoryGiBTotal','storageGiBTotal','dailyRentalMaxDays','expectedRevision']
    OR (SELECT count(*) FROM jsonb_object_keys(p_input)) NOT IN (9,10)
    OR p_input->>'expectedRevision' !~ '^(0|[1-9][0-9]{0,18})$' THEN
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
  IF c.config_revision::text<>p_input->>'expectedRevision' THEN
    RAISE EXCEPTION '资源配置已变化，请刷新后重试' USING ERRCODE='P0003';
  END IF;
  IF gpu<c.gpu_occupied THEN RAISE EXCEPTION 'GPU 容量不能低于已占 %',c.gpu_occupied USING ERRCODE='22023'; END IF;
  IF cpu<c.cpu_occupied THEN RAISE EXCEPTION 'CPU 容量不能低于已占 %',c.cpu_occupied USING ERRCODE='22023'; END IF;
  IF memory<c.memory_gib_occupied THEN RAISE EXCEPTION '内存容量不能低于已占 %',c.memory_gib_occupied USING ERRCODE='22023'; END IF;
  IF storage<c.storage_gib_occupied THEN RAISE EXCEPTION '存储容量不能低于已占 %',c.storage_gib_occupied USING ERRCODE='22023'; END IF;
  IF p IS NOT NULL THEN
    SELECT count(DISTINCT user_id) INTO target_count FROM catalog_active_price_targets WHERE server_id=p_id;
  END IF;
  -- 最终锁后校验完成，再捕获这一成功命令的时间。
  at:=clock_timestamp();
  IF p IS NOT NULL AND effective<at+(CASE WHEN target_count>0 THEN interval '24 hours 5 minutes' ELSE interval '0 seconds' END) THEN
    RAISE EXCEPTION '%',CASE WHEN target_count>0 THEN '受影响的运行中用户须提前至少 24 小时收到通知' ELSE '价格生效时间不能早于命令成功时间' END USING ERRCODE='22023';
  END IF;
  SELECT * INTO old_price FROM catalog_price_versions WHERE server_id=p_id AND effective_at<=at
    ORDER BY effective_at DESC,id DESC LIMIT 1;
  UPDATE server_capacity SET config_revision=config_revision+1,gpu_model=model,on_sale=sale,gpu_total=gpu,cpu_total=cpu,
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
  IF p IS NOT NULL AND target_count>0 AND effective<clock_timestamp()+interval '24 hours 5 minutes' THEN
    RAISE EXCEPTION '受影响的运行中用户须提前至少 24 小时收到通知' USING ERRCODE='22023';
  END IF;
  server_result:=jsonb_build_object('configRevision',after_c.config_revision::text,'id',after_c.id,'name',after_c.name,'gpuModel',after_c.gpu_model,'onSale',after_c.on_sale,
    'gpu',jsonb_build_object('total',after_c.gpu_total,'occupied',after_c.gpu_occupied,'available',after_c.gpu_total-after_c.gpu_occupied),
    'cpu',jsonb_build_object('total',after_c.cpu_total,'occupied',after_c.cpu_occupied,'available',after_c.cpu_total-after_c.cpu_occupied),
    'memoryGiB',jsonb_build_object('total',after_c.memory_gib_total,'occupied',after_c.memory_gib_occupied,'available',after_c.memory_gib_total-after_c.memory_gib_occupied),
    'storageGiB',jsonb_build_object('total',after_c.storage_gib_total,'occupied',after_c.storage_gib_occupied,'available',after_c.storage_gib_total-after_c.storage_gib_occupied),
    'dailyRentalMaxDays',after_c.daily_rental_max_days,'updatedAt',after_c.updated_at);
  result:=jsonb_build_object('server',server_result,'price',price_result,'affectedUsers',target_count,'occurredAt',at);
  INSERT INTO catalog_admin_audit(id,server_id,actor_user_id,request_id,reason,before_state,after_state,occurred_at)
    VALUES (gen_random_uuid(),p_id,p_actor,p_request_id,reason,jsonb_build_object('server',to_jsonb(c),'price',to_jsonb(old_price)),
      jsonb_build_object('server',to_jsonb(after_c),'price',coalesce(price_result,to_jsonb(old_price))),at);
  INSERT INTO catalog_admin_idempotency(key_hash,request_hash,result) VALUES (p_key_hash,p_request_hash,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION catalog_admin_command(uuid,text,jsonb,bytea,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_admin_command(uuid,text,jsonb,bytea,bytea,text) TO gridline_runtime;

-- HTTP 负责本人对象过滤；运行角色不能直接全表 SELECT，但持有凭据者仍可伪造 p_user 调用此函数。
CREATE FUNCTION catalog_read_own_price_notices(p_user uuid)
RETURNS TABLE(id uuid,server_id text,title text,content text,effective_at timestamptz,created_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT n.id,n.server_id,n.title,n.content,n.effective_at,n.created_at
  FROM catalog_notices n WHERE n.user_id=p_user ORDER BY n.created_at DESC,n.id DESC LIMIT 100
$$;
REVOKE ALL ON FUNCTION catalog_read_own_price_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_read_own_price_notices(uuid) TO gridline_runtime;

-- 幂等键先于外发箱对象锁。只有失败状态可重排，审计记录包含前后状态。
CREATE FUNCTION catalog_retry_notice_command(p_actor uuid,p_id uuid,p_reason text,p_key_hash bytea,p_request_hash bytea,p_request_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior catalog_admin_idempotency; before_row catalog_notice_outbox; after_row catalog_notice_outbox;
  server_id text; result jsonb; at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN
    RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501';
  END IF;
  IF p_id IS NULL OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500 OR
    octet_length(p_key_hash)<>32 OR octet_length(p_request_hash)<>32 OR p_request_id IS NULL THEN
    RAISE EXCEPTION '重排请求无效' USING ERRCODE='22023';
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
  SELECT * INTO before_row FROM catalog_notice_outbox WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '通知外发箱记录不存在' USING ERRCODE='P0002'; END IF;
  IF before_row.state<>'failed' THEN RAISE EXCEPTION '只有失败投递可以重排' USING ERRCODE='P0003'; END IF;
  SELECT n.server_id INTO server_id FROM catalog_notices n WHERE n.id=before_row.notice_id;
  at:=clock_timestamp();
  UPDATE catalog_notice_outbox SET state='pending',available_at=at,last_error=NULL WHERE id=p_id RETURNING * INTO after_row;
  result:=jsonb_build_object('queued',true,'outboxId',p_id,'occurredAt',at);
  INSERT INTO catalog_admin_audit(id,server_id,actor_user_id,request_id,reason,before_state,after_state,occurred_at,event)
    VALUES (gen_random_uuid(),server_id,p_actor,p_request_id,btrim(p_reason),to_jsonb(before_row),to_jsonb(after_row),at,'notice_retry');
  INSERT INTO catalog_admin_idempotency(key_hash,request_hash,result) VALUES (p_key_hash,p_request_hash,result);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION catalog_retry_notice_command(uuid,uuid,text,bytea,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_retry_notice_command(uuid,uuid,text,bytea,bytea,text) TO gridline_runtime;
