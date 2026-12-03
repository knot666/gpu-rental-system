-- Story 6.3: retained data has one holder until an owner or expiry command wins.
ALTER TABLE rental_instances DROP CONSTRAINT rental_instances_data_state_check;
ALTER TABLE rental_instances ADD CONSTRAINT rental_instances_data_state_check
 CHECK (data_state IN ('active_data','retained','cleaned'));

CREATE OR REPLACE FUNCTION rental_verify_storage_holder() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE iid uuid; holders integer; state text;
BEGIN
 IF TG_TABLE_NAME='rental_instances' THEN iid:=NEW.id;
 ELSIF TG_OP='DELETE' THEN iid:=OLD.instance_id;
 ELSE iid:=NEW.instance_id; END IF;
 SELECT data_state INTO state FROM rental_instances WHERE id=iid;
 SELECT count(*) INTO holders FROM rental_allocations WHERE instance_id=iid AND storage_holder;
 IF (state='cleaned' AND holders<>0) OR (state<>'cleaned' AND holders<>1) THEN
  RAISE EXCEPTION '实例存储持有者与数据态不一致'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rental_cleaned_holder_check AFTER UPDATE OF data_state ON rental_instances
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rental_verify_storage_holder();

CREATE TABLE retention_delete_keys (
 user_id uuid NOT NULL REFERENCES auth_users(id), key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
 request_hash bytea NOT NULL CHECK(octet_length(request_hash)=32), result jsonb NOT NULL,
 created_at timestamptz NOT NULL, PRIMARY KEY(user_id,key_hash)
);
CREATE TRIGGER retention_delete_keys_immutable BEFORE UPDATE OR DELETE ON retention_delete_keys
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TABLE retention_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id uuid NOT NULL REFERENCES rental_instances(id),
 actor_user_id uuid REFERENCES auth_users(id), source text NOT NULL CHECK(source IN ('owner','expiry')),
 event text NOT NULL CHECK(event IN ('cleaned','skipped')), reason text NOT NULL,
 occurred_at timestamptz NOT NULL, retained_until timestamptz NOT NULL, storage_released_gib integer NOT NULL
);
CREATE TRIGGER retention_audit_immutable BEFORE UPDATE OR DELETE ON retention_audit
 FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE UNIQUE INDEX retention_one_cleanup ON retention_audit(instance_id) WHERE event='cleaned';

CREATE TABLE retention_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id uuid NOT NULL REFERENCES rental_instances(id),
 user_id uuid NOT NULL REFERENCES auth_users(id), hours_before integer NOT NULL CHECK(hours_before IN (72,24)),
 retained_until timestamptz NOT NULL, created_at timestamptz NOT NULL,
 delivered_at timestamptz, UNIQUE(instance_id,retained_until,hours_before)
);
CREATE TABLE retention_notice_outbox (
 notice_id uuid PRIMARY KEY REFERENCES retention_notices(id), state text NOT NULL DEFAULT 'pending'
  CHECK(state IN ('pending','sending','sent','failed','skipped')),
 attempts integer NOT NULL DEFAULT 0, lease_until timestamptz NOT NULL DEFAULT '-infinity',
 last_error text, delivered_at timestamptz
);
CREATE TABLE retention_cleanup_claims (
 instance_id uuid PRIMARY KEY REFERENCES rental_instances(id), attempts bigint NOT NULL DEFAULT 0,
 lease_until timestamptz NOT NULL DEFAULT '-infinity', completed_at timestamptz
);
CREATE TABLE retention_failures (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), instance_id uuid NOT NULL REFERENCES rental_instances(id),
 attempt bigint NOT NULL, detail text NOT NULL, occurred_at timestamptz NOT NULL,
 alerted boolean NOT NULL DEFAULT true
);

-- Discovery is advisory. The command below takes server, instance, holder locks and rechecks time.
CREATE FUNCTION retention_scan(p_limit integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target record; locked rental_instances; node integer; notice uuid; inserted integer:=0;
BEGIN
 IF p_limit NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION '扫描数量无效' USING ERRCODE='22023'; END IF;
 FOR target IN SELECT i.id,i.server_id FROM rental_instances i
  WHERE i.data_state='retained' AND i.retained_until>clock_timestamp()
   AND i.retained_until<=clock_timestamp()+interval '72 hours'
   AND EXISTS (SELECT 1 FROM (VALUES(72),(24)) v(hours_before)
    WHERE i.retained_until<=clock_timestamp()+v.hours_before*interval '1 hour'
     AND NOT EXISTS(SELECT 1 FROM retention_notices n WHERE n.instance_id=i.id
      AND n.retained_until=i.retained_until AND n.hours_before=v.hours_before))
  ORDER BY i.server_id,i.retained_until,i.id LIMIT p_limit
 LOOP
  BEGIN
   PERFORM 1 FROM server_capacity WHERE id=target.server_id FOR UPDATE;
   SELECT * INTO locked FROM rental_instances WHERE id=target.id FOR UPDATE;
   IF locked.server_id<>target.server_id THEN RAISE EXCEPTION '实例服务器已变化，请重试' USING ERRCODE='40001'; END IF;
   IF locked.data_state='retained' AND locked.retained_until>clock_timestamp() THEN
    FOREACH node IN ARRAY ARRAY[72,24] LOOP
     IF locked.retained_until<=clock_timestamp()+node*interval '1 hour' THEN
      INSERT INTO retention_notices(instance_id,user_id,hours_before,retained_until,created_at)
      VALUES(locked.id,locked.user_id,node,locked.retained_until,clock_timestamp())
      ON CONFLICT(instance_id,retained_until,hours_before) DO NOTHING RETURNING id INTO notice;
      IF notice IS NOT NULL THEN INSERT INTO retention_notice_outbox(notice_id) VALUES(notice);inserted:=inserted+1; END IF;
      notice:=NULL;
     END IF;
    END LOOP;
   END IF;
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
   RAISE WARNING '保留提醒目标 % 暂无法取锁，下轮重试',target.id;
  END;
 END LOOP;
 INSERT INTO retention_cleanup_claims(instance_id)
 SELECT i.id FROM rental_instances i WHERE i.data_state='retained' AND i.retained_until<=clock_timestamp()
  AND NOT EXISTS(SELECT 1 FROM retention_cleanup_claims c WHERE c.instance_id=i.id)
 ORDER BY i.retained_until,i.id LIMIT p_limit ON CONFLICT DO NOTHING;
 RETURN inserted;
END $$;

CREATE FUNCTION retention_claim_notices(p_limit integer)
RETURNS TABLE(notice_id uuid,attempt integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
 RETURN QUERY WITH picked AS (
  SELECT o.notice_id FROM retention_notice_outbox o
  WHERE o.state IN ('pending','failed','sending') AND o.lease_until<=clock_timestamp()
  ORDER BY o.notice_id LIMIT p_limit FOR UPDATE SKIP LOCKED
 ), claimed AS (
  UPDATE retention_notice_outbox o SET state='sending',attempts=o.attempts+1,
   lease_until=clock_timestamp()+interval '30 seconds'
  FROM picked WHERE o.notice_id=picked.notice_id RETURNING o.notice_id,o.attempts
 ) SELECT claimed.notice_id,claimed.attempts FROM claimed;
END $$;
CREATE FUNCTION retention_finish_notice(p_id uuid,p_attempt integer,p_success boolean,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean; at timestamptz; target record; locked rental_instances; skip_reason text;
BEGIN
 IF p_attempt<1 OR p_success IS NULL OR (NOT p_success AND length(btrim(coalesce(p_error,''))) NOT BETWEEN 1 AND 1000)
 THEN RAISE EXCEPTION '投递结果无效' USING ERRCODE='22023'; END IF;
 IF p_success THEN
  SELECT n.instance_id,n.retained_until,i.server_id INTO target
   FROM retention_notices n JOIN rental_instances i ON i.id=n.instance_id WHERE n.id=p_id;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM server_capacity WHERE id=target.server_id FOR UPDATE;
  SELECT * INTO locked FROM rental_instances WHERE id=target.instance_id FOR UPDATE;
  at:=clock_timestamp();
  IF locked.data_state<>'retained' OR locked.retained_until IS DISTINCT FROM target.retained_until THEN
   skip_reason:='retention_cycle_changed';
  ELSIF at>=locked.retained_until THEN skip_reason:='retention_expired'; END IF;
 END IF;
 at:=coalesce(at,clock_timestamp());
 UPDATE retention_notice_outbox SET state=CASE WHEN skip_reason IS NOT NULL THEN 'skipped' WHEN p_success THEN 'sent' ELSE 'failed' END,
  delivered_at=CASE WHEN p_success AND skip_reason IS NULL THEN at ELSE delivered_at END,
  last_error=CASE WHEN skip_reason IS NOT NULL THEN skip_reason WHEN p_success THEN NULL ELSE p_error END,
  lease_until=CASE WHEN p_success THEN 'infinity'::timestamptz ELSE at+interval '30 seconds' END
 WHERE notice_id=p_id AND state='sending' AND attempts=p_attempt AND lease_until>at
 RETURNING true INTO changed;
 IF changed AND p_success AND skip_reason IS NULL THEN UPDATE retention_notices SET delivered_at=at WHERE id=p_id; END IF;
 RETURN coalesce(changed,false) AND skip_reason IS NULL;
END $$;
CREATE FUNCTION retention_claim_cleanup(p_limit integer)
RETURNS TABLE(instance_id uuid,attempt bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
 RETURN QUERY WITH picked AS (
  SELECT c.instance_id FROM retention_cleanup_claims c JOIN rental_instances i ON i.id=c.instance_id
  WHERE c.completed_at IS NULL AND c.lease_until<=clock_timestamp()
   AND i.data_state='retained' AND i.retained_until<=clock_timestamp()
  ORDER BY i.retained_until,c.instance_id LIMIT p_limit FOR UPDATE OF c SKIP LOCKED
 ), claimed AS (
  UPDATE retention_cleanup_claims c SET attempts=c.attempts+1,lease_until=clock_timestamp()+interval '30 seconds'
  FROM picked WHERE c.instance_id=picked.instance_id RETURNING c.instance_id,c.attempts
 ) SELECT claimed.instance_id,claimed.attempts FROM claimed;
END $$;

-- Shared domain transition. p_actor NULL is reserved for the expiry worker.
CREATE FUNCTION retention_clean(p_instance uuid,p_actor uuid,p_attempt bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE sid text; i rental_instances; h rental_allocations; at timestamptz; source_name text;
BEGIN
 SELECT server_id INTO sid FROM rental_instances WHERE id=p_instance;
 IF NOT FOUND THEN RAISE EXCEPTION '实例不存在' USING ERRCODE='P0002'; END IF;
 IF p_actor IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rental_instances WHERE id=p_instance AND user_id=p_actor)
 THEN RAISE EXCEPTION '实例不存在或不属于本人' USING ERRCODE='P0002'; END IF;
 PERFORM 1 FROM server_capacity WHERE id=sid FOR UPDATE;
 SELECT * INTO i FROM rental_instances WHERE id=p_instance FOR UPDATE;
 IF i.server_id<>sid THEN RAISE EXCEPTION '实例服务器已变化，请重试' USING ERRCODE='40001'; END IF;
 IF p_actor IS NOT NULL AND i.user_id<>p_actor THEN RAISE EXCEPTION '实例不存在或不属于本人' USING ERRCODE='P0002'; END IF;
 IF p_actor IS NULL AND (p_attempt IS NULL OR NOT EXISTS (
  SELECT 1 FROM retention_cleanup_claims WHERE instance_id=p_instance AND attempts=p_attempt
   AND lease_until>clock_timestamp() AND completed_at IS NULL))
 THEN RAISE EXCEPTION '清理租约已失效' USING ERRCODE='40001'; END IF;
 IF i.data_state='cleaned' THEN RETURN jsonb_build_object('instanceId',i.id,'dataState','cleaned',
  'retainedUntil',i.retained_until,'alreadyCleaned',true); END IF;
 IF i.data_state<>'retained' OR i.retained_until IS NULL THEN
  RAISE EXCEPTION '实例已恢复或不在保留态' USING ERRCODE='P0003'; END IF;
 SELECT * INTO h FROM rental_allocations WHERE instance_id=p_instance AND storage_holder FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '保留存储归属异常' USING ERRCODE='P0003'; END IF;
 at:=clock_timestamp();
 IF p_actor IS NULL AND at<i.retained_until THEN RAISE EXCEPTION '保留截止未到' USING ERRCODE='P0003'; END IF;
 IF p_actor IS NOT NULL AND at>=i.retained_until THEN RAISE EXCEPTION '保留截止已到，请查看清理状态' USING ERRCODE='P0003'; END IF;
 source_name:=CASE WHEN p_actor IS NULL THEN 'expiry' ELSE 'owner' END;
 UPDATE rental_allocations SET storage_holder=false WHERE rental_id=h.rental_id;
 UPDATE server_capacity SET storage_gib_occupied=storage_gib_occupied-h.storage_gib,updated_at=at WHERE id=sid;
 UPDATE rental_instances SET data_state='cleaned',run_state='stopped' WHERE id=p_instance;
 INSERT INTO retention_audit(instance_id,actor_user_id,source,event,reason,occurred_at,retained_until,storage_released_gib)
 VALUES(p_instance,p_actor,source_name,'cleaned',CASE WHEN p_actor IS NULL THEN 'retention_expired' ELSE 'owner_confirmed_delete' END,
  at,i.retained_until,h.storage_gib);
 IF p_actor IS NULL THEN UPDATE retention_cleanup_claims SET completed_at=at,lease_until='infinity'
  WHERE instance_id=p_instance AND attempts=p_attempt; END IF;
 RETURN jsonb_build_object('instanceId',i.id,'dataState','cleaned','retainedUntil',i.retained_until,
  'alreadyCleaned',false,'storageReleasedGiB',h.storage_gib,'cleanedAt',at);
END $$;
CREATE FUNCTION retention_delete(p_user uuid,p_instance uuid,p_key bytea,p_request bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior retention_delete_keys; result jsonb;
BEGIN
 IF octet_length(p_key)<>32 OR octet_length(p_request)<>32 THEN RAISE EXCEPTION '删除参数无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||':delete:'||encode(p_key,'hex'),0));
 SELECT * INTO prior FROM retention_delete_keys WHERE user_id=p_user AND key_hash=p_key;
 IF FOUND THEN
  IF prior.request_hash<>p_request THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 result:=retention_clean(p_instance,p_user,NULL);
 INSERT INTO retention_delete_keys(user_id,key_hash,request_hash,result,created_at)
 VALUES(p_user,p_key,p_request,result,clock_timestamp());
 RETURN result;
END $$;
CREATE FUNCTION retention_process_cleanup(p_instance uuid,p_attempt bigint) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT retention_clean(p_instance,NULL::uuid,p_attempt)
$$;
CREATE FUNCTION retention_delete_result(p_user uuid,p_key bytea) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT result FROM retention_delete_keys WHERE user_id=p_user AND key_hash=p_key
$$;
CREATE FUNCTION retention_instance_read(p_user uuid,p_instance uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT rental_read(p_user,r.id) FROM hourly_rentals r
 WHERE r.instance_id=p_instance AND r.user_id=p_user ORDER BY r.starts_at DESC,r.id DESC LIMIT 1
$$;
CREATE FUNCTION retention_notices_read(p_user uuid) RETURNS SETOF jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('id',n.id,'instanceId',n.instance_id,'hoursBefore',n.hours_before,
  'reason','保留数据即将到期','retainedUntil',n.retained_until,'createdAt',n.created_at,
  'deliveredAt',n.delivered_at,'dataState',i.data_state,'serverId',i.server_id,
  'action',CASE WHEN i.data_state='retained' AND i.retained_until=n.retained_until
   AND clock_timestamp()<i.retained_until THEN 'restore_or_delete' ELSE 'view' END)
 FROM retention_notices n JOIN rental_instances i ON i.id=n.instance_id
 WHERE n.user_id=p_user AND n.delivered_at IS NOT NULL ORDER BY n.created_at DESC,n.id DESC LIMIT 100
$$;
CREATE FUNCTION retention_cleanup_failure(p_instance uuid,p_attempt bigint,p_detail text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
 UPDATE retention_cleanup_claims SET lease_until=clock_timestamp()+interval '30 seconds'
 WHERE instance_id=p_instance AND attempts=p_attempt AND completed_at IS NULL
  AND lease_until>clock_timestamp() RETURNING true INTO changed;
 IF changed THEN INSERT INTO retention_failures(instance_id,attempt,detail,occurred_at)
  VALUES(p_instance,p_attempt,left(coalesce(p_detail,'unknown'),1000),clock_timestamp()); END IF;
 RETURN coalesce(changed,false);
END $$;
CREATE FUNCTION retention_failures_read(p_admin uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_admin AND u.disabled_at IS NULL AND r.role='admin')
 THEN RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('id',f.id,'instanceId',f.instance_id,'attempt',f.attempt::text,
  'detail',f.detail,'occurredAt',f.occurred_at,'alerted',f.alerted,
  'status',CASE WHEN i.data_state='retained' THEN 'open' ELSE 'resolved' END,
  'dataState',i.data_state)
 FROM retention_failures f JOIN rental_instances i ON i.id=f.instance_id
 ORDER BY f.occurred_at DESC,f.id DESC LIMIT 100;
END $$;
REVOKE ALL ON retention_delete_keys,retention_audit,retention_notices,retention_notice_outbox,
 retention_cleanup_claims,retention_failures FROM PUBLIC;
REVOKE ALL ON FUNCTION retention_scan(integer),retention_claim_notices(integer),retention_finish_notice(uuid,integer,boolean,text),
 retention_claim_cleanup(integer),retention_clean(uuid,uuid,bigint),retention_process_cleanup(uuid,bigint),retention_delete(uuid,uuid,bytea,bytea),
 retention_delete_result(uuid,bytea),retention_instance_read(uuid,uuid),retention_notices_read(uuid),retention_cleanup_failure(uuid,bigint,text),
 retention_failures_read(uuid) FROM PUBLIC;
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='gridline_retention_worker')
 THEN CREATE ROLE gridline_retention_worker NOLOGIN; END IF; END $$;
GRANT USAGE ON SCHEMA public TO gridline_retention_worker;
GRANT EXECUTE ON FUNCTION retention_scan(integer),retention_claim_notices(integer),retention_finish_notice(uuid,integer,boolean,text),
 retention_claim_cleanup(integer),retention_process_cleanup(uuid,bigint),retention_cleanup_failure(uuid,bigint,text) TO gridline_retention_worker;
GRANT EXECUTE ON FUNCTION retention_delete(uuid,uuid,bytea,bytea),retention_delete_result(uuid,bytea),
 retention_instance_read(uuid,uuid),retention_notices_read(uuid),retention_failures_read(uuid) TO gridline_runtime;
