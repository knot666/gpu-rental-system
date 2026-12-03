-- Story 7.1: append-only template releases and permanent instance provenance.
CREATE TABLE rental_template_publications (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 template_version_id bigint NOT NULL UNIQUE REFERENCES rental_template_versions(id),
 actor_user_id uuid NOT NULL REFERENCES auth_users(id),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 4 AND 500),
 published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER rental_template_publications_no_change BEFORE UPDATE OR DELETE ON rental_template_publications
 FOR EACH ROW EXECUTE FUNCTION rental_template_immutable();

CREATE TABLE rental_template_publish_keys (
 actor_user_id uuid NOT NULL REFERENCES auth_users(id), key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
 request_hash bytea NOT NULL CHECK(octet_length(request_hash)=32), result jsonb NOT NULL,
 PRIMARY KEY(actor_user_id,key_hash)
);
CREATE TRIGGER rental_template_publish_keys_no_change BEFORE UPDATE OR DELETE ON rental_template_publish_keys
 FOR EACH ROW EXECUTE FUNCTION rental_template_immutable();

CREATE OR REPLACE FUNCTION rental_template_publish(p_actor uuid,p_code text,p_title text,p_reason text,p_key_hash bytea,p_request_hash bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE next_version integer; published rental_template_versions; prior rental_template_publish_keys; result jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN
  RAISE EXCEPTION '仅管理员可发布模板' USING ERRCODE='42501'; END IF;
 IF p_code IS NULL OR p_code !~ '^[a-z][a-z0-9-]{1,31}$' OR
   p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 2 AND 120 OR
   p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 4 AND 500 OR
   octet_length(p_key_hash) IS DISTINCT FROM 32 OR octet_length(p_request_hash) IS DISTINCT FROM 32 THEN
  RAISE EXCEPTION '模板发布内容无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':template-publish:'||encode(p_key_hash,'hex'),0));
 SELECT * INTO prior FROM rental_template_publish_keys WHERE actor_user_id=p_actor AND key_hash=p_key_hash;
 IF FOUND THEN
  IF prior.request_hash<>p_request_hash THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('template:'||p_code,0));
 SELECT coalesce(max(version),0)+1 INTO next_version FROM rental_template_versions WHERE code=p_code;
 INSERT INTO rental_template_versions(code,version,title) VALUES(p_code,next_version,btrim(p_title)) RETURNING * INTO published;
 INSERT INTO rental_template_publications(template_version_id,actor_user_id,reason)
  VALUES(published.id,p_actor,btrim(p_reason));
 result:=jsonb_build_object('id',published.id::text,'code',published.code,'title',published.title,
  'version',published.version,'createdAt',published.created_at);
 INSERT INTO rental_template_publish_keys(actor_user_id,key_hash,request_hash,result)
  VALUES(p_actor,p_key_hash,p_request_hash,result);
 RETURN result;
END $$;

CREATE FUNCTION rental_templates_read(p_actor uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role IN ('student','admin')) THEN
  RAISE EXCEPTION '无权查看模板' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('id',t.id::text,'code',t.code,'title',t.title,
  'version',t.version,'createdAt',t.created_at) FROM rental_template_versions t
  ORDER BY t.code,t.version DESC;
END $$;

CREATE OR REPLACE FUNCTION rental_instance_versions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.template_version_id IS DISTINCT FROM OLD.template_version_id OR
    NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.server_id IS DISTINCT FROM OLD.server_id OR
    NEW.created_at IS DISTINCT FROM OLD.created_at THEN
  RAISE EXCEPTION '实例创建来源不可改写' USING ERRCODE='42501'; END IF;
 NEW.runtime_version:=OLD.runtime_version+CASE WHEN NEW.run_state IS DISTINCT FROM OLD.run_state THEN 1 ELSE 0 END;
 NEW.data_version:=OLD.data_version+CASE WHEN NEW.data_state IS DISTINCT FROM OLD.data_state OR
   NEW.retained_until IS DISTINCT FROM OLD.retained_until THEN 1 ELSE 0 END;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer,p_template_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; p catalog_price_versions; at timestamptz; rate numeric; balance bigint; frozen bigint; chosen rental_template_versions; used_gpu integer; quota_limit integer; gpu_daily numeric; base_daily numeric; scheduled_end timestamptz; available jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student')
 OR p_gpu NOT BETWEEN 0 AND 1024 OR (p_gpu=0 AND p_days IS NOT NULL) OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 THEN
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
 SELECT * INTO chosen FROM rental_template_versions WHERE id=p_template_version;
 IF NOT FOUND THEN RAISE EXCEPTION '模板版本不存在' USING ERRCODE='P0003'; END IF;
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
  'mode',CASE WHEN p_days IS NOT NULL THEN 'day' WHEN p_gpu=0 THEN 'none' ELSE 'hour' END,'hourlyPrice',rate::text,'priceVersionId',p.id::text,'templateVersionId',chosen.id::text,'templateCode',chosen.code,'templateTitle',chosen.title,'templateVersion',chosen.version,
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

CREATE OR REPLACE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT rental_quote(p_user,p_server,p_gpu,p_cpu,p_memory,p_storage,p_days,
  (SELECT id FROM rental_template_versions WHERE code='gridline-ubuntu' ORDER BY version DESC LIMIT 1))
$$;

CREATE OR REPLACE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea,p_days integer,p_restore uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency; c server_capacity; p catalog_price_versions; at timestamptz;
 available bigint; seconds integer; reserve bigint; occupied bigint; quota_limit integer; rid uuid; iid uuid; result jsonb;
 due_id uuid; locked_server text; due_ids uuid[]; server_ids text[]; horizon integer; candidate integer; scheduled_end timestamptz; daily_rate numeric; upfront numeric; first_minor bigint;
 day_due_ids uuid[]; locked_user uuid; day_order hourly_rentals; restored rental_instances; retained_storage integer;
BEGIN
 IF (p_days IS NOT NULL AND p_days NOT BETWEEN 1 AND 365) OR octet_length(p_key_hash)<>32 OR octet_length(p_request_hash)<>32 OR
 p_gpu NOT BETWEEN 0 AND 1024 OR (p_gpu=0 AND p_days IS NOT NULL) OR p_cpu NOT BETWEEN 1 AND 100000 OR p_memory NOT BETWEEN 1 AND 1000000 OR p_storage NOT BETWEEN 1 AND 1000000 OR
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
 SELECT ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND
   (status='billing_pending' OR (status='active' AND paid_through<=clock_timestamp()+
   (SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton))) ORDER BY paid_through,id) INTO due_ids;
 SELECT ARRAY(SELECT server_id FROM (SELECT p_server AS server_id UNION
   SELECT server_id FROM hourly_rentals WHERE id=ANY(due_ids) OR id=ANY(day_due_ids)) servers ORDER BY server_id) INTO server_ids;
 FOR locked_server IN SELECT unnest(server_ids) LOOP
  PERFORM 1 FROM server_capacity WHERE id=locked_server FOR UPDATE;
 END LOOP;
 IF due_ids IS DISTINCT FROM ARRAY(SELECT id FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND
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
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借尚未连续续保，请重试' USING ERRCODE='40001'; END IF;
 IF p_restore IS NOT NULL THEN
  SELECT * INTO restored FROM rental_instances WHERE id=p_restore AND user_id=p_user AND server_id=p_server FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '原实例不存在或不属于本人' USING ERRCODE='P0002'; END IF;
  IF restored.data_state<>'retained' OR restored.retained_until IS NULL THEN
   RAISE EXCEPTION '原实例已恢复或不在保留态' USING ERRCODE='P0003'; END IF;
  SELECT storage_gib INTO retained_storage FROM rental_allocations WHERE instance_id=p_restore AND storage_holder FOR UPDATE;
  IF retained_storage IS NULL THEN RAISE EXCEPTION '保留存储归属异常' USING ERRCODE='P0003'; END IF;
  IF p_storage<retained_storage THEN RAISE EXCEPTION '新存储规格低于保留量，请保护原数据' USING ERRCODE='P0003'; END IF;
  IF p_template_version<>restored.template_version_id THEN RAISE EXCEPTION '恢复时不能更换原环境模板' USING ERRCODE='P0003'; END IF;
 END IF;
 SELECT * INTO c FROM server_capacity WHERE id=p_server FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '服务器不存在' USING ERRCODE='P0002'; END IF;
 IF NOT c.on_sale THEN RAISE EXCEPTION '服务器停售' USING ERRCODE='P0003'; END IF;
 IF c.gpu_total-c.gpu_occupied<p_gpu THEN RAISE EXCEPTION 'GPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.cpu_total-c.cpu_occupied<p_cpu THEN RAISE EXCEPTION 'CPU 容量不足' USING ERRCODE='P0003'; END IF;
 IF c.memory_gib_total-c.memory_gib_occupied<p_memory THEN RAISE EXCEPTION '内存容量不足' USING ERRCODE='P0003'; END IF;
 IF c.storage_gib_total-c.storage_gib_occupied<p_storage-coalesce(retained_storage,0) THEN RAISE EXCEPTION '存储容量不足' USING ERRCODE='P0003'; END IF;
 -- 用户账户锁使跨服务器购买和审批串行；此处核对权威 Rental，种子占用不计入个人权益。
 IF p_days IS NOT NULL AND p_days>c.daily_rental_max_days THEN
   RAISE EXCEPTION '日租上限已变化，请重新确认' USING ERRCODE='P0003';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM rental_template_versions WHERE id=p_template_version) THEN
   RAISE EXCEPTION '模板版本不存在' USING ERRCODE='P0003';
 END IF;
 INSERT INTO wallet_accounts(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
 SELECT balance_minor-reserved_minor INTO available FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND status='billing_pending') THEN RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 -- 钱包行锁后取唯一业务时刻，避免等锁跨过价格或配额生效边界。
 at:=clock_timestamp();
 IF p_restore IS NOT NULL AND at>=restored.retained_until THEN RAISE EXCEPTION '保留截止已过，不能恢复' USING ERRCODE='P0003'; END IF;
 occupied:=rental_booked_gpu(p_user,at);
 SELECT 2+coalesce((SELECT extra_gpu FROM quota_current_grant(p_user,at)),0) INTO quota_limit;
 IF p_gpu>0 AND occupied+p_gpu>quota_limit THEN RAISE EXCEPTION 'GPU 配额不足' USING ERRCODE='P0003'; END IF;
 SELECT * INTO p FROM catalog_price_versions WHERE server_id=p_server AND effective_at<=at ORDER BY effective_at DESC,id DESC LIMIT 1;
 IF p.id IS NULL OR p.id IS DISTINCT FROM p_price_version THEN RAISE EXCEPTION '价格已变化，请重新确认' USING ERRCODE='P0003'; END IF;
 IF p_restore IS NULL THEN
  INSERT INTO rental_instances(user_id,server_id,template_version_id,created_at,run_state)
   VALUES(p_user,p_server,p_template_version,at,CASE WHEN p_gpu=0 THEN 'cpu_running' ELSE 'gpu_running' END) RETURNING id INTO iid;
 ELSE
  iid:=p_restore;
  UPDATE rental_instances SET run_state=CASE WHEN p_gpu=0 THEN 'cpu_running' ELSE 'gpu_running' END,
   data_state='active_data',retained_until=NULL WHERE id=iid;
  UPDATE rental_allocations SET storage_holder=false WHERE instance_id=iid AND storage_holder;
 END IF;
 IF p_days IS NULL THEN
 SELECT horizon_seconds INTO horizon FROM rental_billing_policy WHERE singleton;
 seconds:=horizon;
 -- 先建立候选订单，再用整段不可变价格版本算冻结上界；任何跨段欠额都回缩为可付整数秒。
 INSERT INTO hourly_rentals(instance_id,user_id,server_id,initial_price_version_id,gpu,cpu,memory_gib,storage_gib,starts_at,paid_through,accounted_through,rental_mode)
  VALUES(iid,p_user,p_server,p.id,p_gpu,p_cpu,p_memory,p_storage,at,at+horizon*interval '1 second',at,CASE WHEN p_gpu=0 THEN 'none' ELSE 'hour' END) RETURNING id INTO rid;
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
 INSERT INTO rental_allocations(rental_id,instance_id,server_id,gpu,cpu,memory_gib,storage_gib) VALUES(rid,iid,p_server,p_gpu,p_cpu,p_memory,p_storage);
 UPDATE server_capacity SET gpu_occupied=gpu_occupied+p_gpu,cpu_occupied=cpu_occupied+p_cpu,
 memory_gib_occupied=memory_gib_occupied+p_memory,storage_gib_occupied=storage_gib_occupied+p_storage-coalesce(retained_storage,0),updated_at=at WHERE id=p_server;
 INSERT INTO student_gpu_usage(user_id,occupied_gpu,updated_at) VALUES(p_user,p_gpu,at) ON CONFLICT(user_id)
 DO UPDATE SET occupied_gpu=student_gpu_usage.occupied_gpu+excluded.occupied_gpu,updated_at=at;
 IF p_days IS NULL THEN
  UPDATE wallet_accounts SET reserved_minor=reserved_minor+reserve,updated_at=at WHERE user_id=p_user;
  INSERT INTO catalog_active_price_targets(rental_id,server_id,user_id,rental_kind) VALUES(rid,p_server,p_user,CASE WHEN p_gpu=0 THEN 'no_card' ELSE 'hourly_gpu' END);
 END IF;
 INSERT INTO rental_reservations(rental_id,user_id,amount_minor,updated_at) VALUES(rid,p_user,reserve,at);
 -- 冻结流水在 014 增量安装后统一补记：013 只建立初始预留，014 的触发器会自动记录。
 INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(rid,'purchase',p_user,at,jsonb_build_object('priceVersionId',p.id,'reservedMinor',reserve,'dayCount',p_days,'prepaidMinor',upfront));
 result:=jsonb_build_object('id',rid,'instanceId',iid,'userId',p_user,'serverId',p_server,'status','active',
 'startsAt',at,'paidThrough',coalesce(scheduled_end,at+seconds*interval '1 second'),'reservedMinor',reserve::text,'priceVersionId',p.id::text,
 'templateVersionId',p_template_version::text,'templateCode',(SELECT code FROM rental_template_versions WHERE id=p_template_version),'templateTitle',(SELECT title FROM rental_template_versions WHERE id=p_template_version),'templateVersion',(SELECT version FROM rental_template_versions WHERE id=p_template_version),'restored',p_restore IS NOT NULL,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage);
 IF p_gpu=0 THEN result:=result||jsonb_build_object('mode','none','runState','cpu_running','dataState','active_data'); END IF;
 IF p_days IS NOT NULL THEN
  result:=result||jsonb_build_object('mode','day','dayCount',p_days,'scheduledEndAt',scheduled_end,
    'dailyPrice',daily_rate::text,'prepaidMinor',upfront::text);
 END IF;
 IF p_restore IS NOT NULL THEN
  INSERT INTO rental_audit(rental_id,event,actor_user_id,occurred_at,detail) VALUES(rid,'restore',p_user,at,jsonb_build_object('instanceId',iid,'retainedStorageGiB',retained_storage));
 END IF;
 INSERT INTO rental_idempotency(key_hash,request_hash,user_id,result,created_at) VALUES(p_key_hash,p_request_hash,p_user,result,at);
 -- 锁等待、费用计算期间可能有另一单刚跨过 A 阈值；绝不在该状态提交新消费。
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND id<>rid AND status='billing_pending') THEN
  RAISE EXCEPTION '账务待核，暂缓新增消费' USING ERRCODE='P0003'; END IF;
 IF EXISTS (SELECT 1 FROM hourly_rentals WHERE user_id=p_user AND rental_mode IN ('hour','none') AND id<>rid AND status='active' AND
   paid_through<=clock_timestamp()+(SELECT advance_seconds*interval '1 second' FROM rental_billing_policy WHERE singleton)) THEN
  RAISE EXCEPTION '临近租借集合已变化，请重试' USING ERRCODE='40001'; END IF;
 RETURN result;
END $$;


CREATE OR REPLACE FUNCTION rental_read(p_user uuid,p_id uuid DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',r.id,'instanceId',r.instance_id,'serverId',r.server_id,
 'serverName',c.name,'gpuModel',c.gpu_model,
 'templateVersionId',t.id::text,'templateCode',t.code,'templateTitle',t.title,'templateVersion',t.version,
 'gpu',r.gpu,'cpu',r.cpu,'memoryGiB',r.memory_gib,'storageGiB',r.storage_gib,'status',r.status,
 'entitlementState',CASE WHEN r.status='ended' THEN 'ended' ELSE 'active' END,
 'billingState',CASE r.status WHEN 'billing_pending' THEN 'pending' WHEN 'ended' THEN 'settled' ELSE 'normal' END,
 'runState',i.run_state,'dataState',i.data_state,'entitlementVersion',r.entitlement_version::text,
 'runtimeVersion',i.runtime_version::text,'dataVersion',i.data_version::text,'retainedUntil',i.retained_until,
 'startsAt',r.starts_at,'paidThrough',r.paid_through,'accountedThrough',r.accounted_through,'endedAt',r.ended_at,
 'priceVersionId',r.initial_price_version_id::text,'mode',r.rental_mode,
 'dayCount',r.day_count,'scheduledEndAt',r.scheduled_end_at,'dailyPrice',r.daily_price::text,'prepaidMinor',r.prepaid_minor::text,
 'postedMinor',r.posted_minor::text,'refundedMinor',r.refunded_minor::text,'reservedMinor',z.amount_minor::text,
 'accruedCost',CASE WHEN r.rental_mode IN ('hour','none') THEN
   (rental_cost_units(r.id,greatest(r.starts_at,least(snap.at,r.paid_through,coalesce(r.accepted_end_at,'infinity'::timestamptz))))/36000000000000)::text ELSE NULL END,
 'costSnapshotAt',snap.at,
 'estimatedHourlyPrice',CASE WHEN r.rental_mode IN ('hour','none') THEN (SELECT (p.gpu_hourly*r.gpu+p.cpu_hourly*r.cpu+p.memory_gib_hourly*r.memory_gib+p.storage_gib_hourly*r.storage_gib)::text FROM catalog_price_versions p WHERE p.server_id=r.server_id AND p.effective_at<=clock_timestamp() ORDER BY p.effective_at DESC,p.id DESC LIMIT 1) ELSE NULL END,
 'acceptedEndAt',r.accepted_end_at,
 'billingPendingSince',r.billing_pending_since,'endReason',r.end_reason)
 FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id JOIN rental_reservations z ON z.rental_id=r.id
 JOIN server_capacity c ON c.id=r.server_id
 JOIN rental_template_versions t ON t.id=i.template_version_id
 CROSS JOIN LATERAL (SELECT clock_timestamp() AS at) snap
 WHERE r.user_id=p_user AND (p_id IS NULL OR r.id=p_id) ORDER BY r.starts_at DESC LIMIT 100
$$;


CREATE OR REPLACE FUNCTION rental_restore_quote(p_user uuid,p_instance uuid,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE i rental_instances; prior_storage integer; q jsonb;
BEGIN
 SELECT * INTO i FROM rental_instances WHERE id=p_instance AND user_id=p_user;
 IF NOT FOUND THEN RAISE EXCEPTION '原实例不存在或不属于本人' USING ERRCODE='P0002'; END IF;
 IF i.data_state<>'retained' OR i.retained_until IS NULL OR clock_timestamp()>=i.retained_until THEN
  RAISE EXCEPTION '保留截止已过或实例已恢复' USING ERRCODE='P0003'; END IF;
 SELECT storage_gib INTO prior_storage FROM rental_allocations WHERE instance_id=i.id AND storage_holder;
 IF prior_storage IS NULL THEN RAISE EXCEPTION '保留存储归属异常' USING ERRCODE='P0003'; END IF;
 IF p_storage<prior_storage THEN RAISE EXCEPTION '新存储规格低于保留量，请保护原数据' USING ERRCODE='P0003'; END IF;
 q:=rental_quote(p_user,i.server_id,p_gpu,p_cpu,p_memory,p_storage,p_days,i.template_version_id);
 RETURN q||jsonb_build_object('restoreInstanceId',i.id,'retainedStorageGiB',prior_storage,
  'retainedUntil',i.retained_until,
  'available',(q->'available')||jsonb_build_object('storageGiB',(q->'available'->>'storageGiB')::integer+prior_storage));
END $$;

REVOKE ALL ON rental_template_publications,rental_template_publish_keys FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_template_publish(uuid,text,text,text,bytea,bytea),rental_templates_read(uuid),
 rental_quote(uuid,text,integer,integer,integer,integer,integer,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_template_publish(uuid,text,text,text,bytea,bytea),rental_templates_read(uuid),
 rental_quote(uuid,text,integer,integer,integer,integer,integer,bigint) TO gridline_runtime;
