-- Story 7.3: aggregate image storage billing.  One minor unit is 2,000 GiB seconds
-- at the persisted default rate of 0.018 coin/GiB hour.  Carry is never rounded away.
CREATE TABLE image_billing_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 minor_per_gib_hour numeric(18,6) NOT NULL CHECK(minor_per_gib_hour>0),
 effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO image_billing_policy(singleton,minor_per_gib_hour) VALUES(true,1.8);
CREATE TRIGGER image_billing_policy_immutable BEFORE UPDATE OR DELETE ON image_billing_policy
 FOR EACH ROW EXECUTE FUNCTION rental_template_immutable();
ALTER TABLE image_accounts ADD COLUMN billed_through timestamptz,
 ADD COLUMN carried_units numeric NOT NULL DEFAULT 0 CHECK(carried_units>=0),
 ADD COLUMN charged_minor bigint NOT NULL DEFAULT 0 CHECK(charged_minor>=0),
 ADD COLUMN frozen_at timestamptz,
 ADD COLUMN resumed_at timestamptz,
 ADD COLUMN next_billing_attempt_at timestamptz,
 ADD COLUMN billing_claim_token uuid,
 ADD COLUMN billing_failures integer NOT NULL DEFAULT 0 CHECK(billing_failures>=0);
CREATE TABLE image_billing_periods (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES image_accounts(user_id),
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
 used_gib integer NOT NULL CHECK(used_gib>0),
 rate_minor_per_gib_hour numeric(18,6) NOT NULL CHECK(rate_minor_per_gib_hour>0),
 carry_before numeric NOT NULL, carry_after numeric NOT NULL,
 waived_units numeric NOT NULL DEFAULT 0 CHECK(waived_units>=0),
 charged_minor bigint NOT NULL CHECK(charged_minor>=0),
 frozen boolean NOT NULL DEFAULT false,
 UNIQUE(user_id,starts_at)
);
CREATE INDEX image_billing_periods_owner ON image_billing_periods(user_id,ends_at DESC);
ALTER TABLE image_billing_periods ADD CONSTRAINT image_period_owner_amount UNIQUE(id,user_id,charged_minor);
ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_kind_check, DROP CONSTRAINT wallet_rental_link;
ALTER TABLE wallet_transactions ADD COLUMN image_billing_period_id bigint REFERENCES image_billing_periods(id);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_image_period_owner_amount
 FOREIGN KEY(image_billing_period_id,target_user_id,amount_minor)
 REFERENCES image_billing_periods(id,user_id,charged_minor);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_kind_check
 CHECK(kind IN ('initial_grant','reversal','rental_charge','daily_prepay','daily_refund','image_charge')),
 ADD CONSTRAINT wallet_rental_link
 CHECK((kind IN ('rental_charge','daily_prepay','daily_refund'))=(rental_id IS NOT NULL)),
 ADD CONSTRAINT wallet_image_link CHECK((kind='image_charge')=(image_billing_period_id IS NOT NULL));
CREATE UNIQUE INDEX wallet_image_period_unique ON wallet_transactions(image_billing_period_id) WHERE image_billing_period_id IS NOT NULL;

CREATE OR REPLACE FUNCTION wallet_verify_transaction() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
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
  LEFT JOIN image_billing_periods b ON b.id=t.image_billing_period_id
  WHERE t.id=tx AND w.user_id=t.target_user_id AND p.user_id IS NULL
   AND w.amount_minor=CASE WHEN t.kind IN ('initial_grant','daily_refund') THEN t.amount_minor ELSE -t.amount_minor END
   AND p.amount_minor=-w.amount_minor
   AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
   AND a.reason=t.reason AND a.occurred_at=t.occurred_at
   AND a.balance_after_minor=a.balance_before_minor+w.amount_minor
   AND (t.kind<>'image_charge' OR (b.user_id=t.target_user_id AND b.charged_minor=t.amount_minor AND t.amount_minor>0))
   AND (t.kind IN ('initial_grant','rental_charge','daily_prepay','daily_refund','image_charge') OR
      (o.kind='initial_grant' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
 ) THEN RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION image_bill_locked(p_user uuid,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a image_accounts; w wallet_accounts; rate numeric; elapsed numeric; due numeric;
 available bigint; amount bigint; boundary timestamptz; period_id bigint; tx uuid; seq bigint;
 frozen_now boolean:=false; carry numeric; waived numeric:=0; key_hash bytea;
BEGIN
 -- Every path that can also touch a wallet takes its row before the image row.
 SELECT * INTO w FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 SELECT * INTO a FROM image_accounts WHERE user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF a.frozen_at IS NOT NULL THEN RETURN jsonb_build_object('frozen',true,'frozenAt',a.frozen_at); END IF;
 IF a.used_gib=0 OR a.billed_through IS NULL THEN
  UPDATE image_accounts SET billed_through=p_at WHERE user_id=p_user;
  RETURN jsonb_build_object('frozen',false,'chargedMinor','0');
 END IF;
 IF p_at<=a.billed_through THEN RETURN jsonb_build_object('frozen',false,'chargedMinor','0'); END IF;
 SELECT minor_per_gib_hour INTO STRICT rate FROM image_billing_policy WHERE singleton;
 available:=greatest(0,coalesce(w.balance_minor,0)-coalesce(w.reserved_minor,0));
 elapsed:=extract(epoch FROM p_at-a.billed_through);
 due:=a.carried_units+rate*a.used_gib*elapsed/3600;
 boundary:=p_at;
 IF floor(due)>available THEN
  -- The first microsecond at which the next whole minor unit is unaffordable.
  boundary:=a.billed_through+make_interval(secs=>
   (ceil((available+1-a.carried_units)*3600000000/(rate*a.used_gib))/1000000)::double precision);
  boundary:=least(boundary,p_at);
  due:=a.carried_units+rate*a.used_gib*extract(epoch FROM boundary-a.billed_through)/3600;
  frozen_now:=true;
 END IF;
 amount:=least(available,floor(due)::bigint);
 IF frozen_now THEN waived:=greatest(0,floor(due)-amount); END IF;
 carry:=due-amount-waived;
 INSERT INTO image_billing_periods(user_id,starts_at,ends_at,used_gib,rate_minor_per_gib_hour,
  carry_before,carry_after,waived_units,charged_minor,frozen)
 VALUES(p_user,a.billed_through,boundary,a.used_gib,rate,a.carried_units,carry,waived,amount,frozen_now)
 RETURNING id INTO period_id;
 UPDATE image_accounts SET billed_through=boundary,carried_units=carry,
  charged_minor=charged_minor+amount,frozen_at=CASE WHEN frozen_now THEN boundary ELSE NULL END
 WHERE user_id=p_user;
 IF amount>0 THEN
  tx:=gen_random_uuid();seq:=w.last_sequence+1;
  UPDATE wallet_accounts SET balance_minor=w.balance_minor-amount,last_sequence=seq,updated_at=boundary WHERE user_id=p_user;
  INSERT INTO wallet_transactions(id,kind,target_user_id,actor_user_id,amount_minor,reason,occurred_at,wallet_sequence,image_billing_period_id)
   VALUES(tx,'image_charge',p_user,p_user,amount,'个人镜像聚合存储秒费',boundary,seq,period_id);
  INSERT INTO wallet_entries(transaction_id,side,user_id,amount_minor)
   VALUES(tx,'wallet',p_user,-amount),(tx,'platform',NULL,amount);
  INSERT INTO wallet_audit(id,transaction_id,actor_user_id,target_user_id,reason,balance_before_minor,balance_after_minor,request_id,occurred_at)
   VALUES(gen_random_uuid(),tx,p_user,p_user,'个人镜像聚合存储秒费',w.balance_minor,w.balance_minor-amount,gen_random_uuid(),boundary);
  key_hash:=sha256(convert_to('image-period:'||period_id::text,'UTF8'));
  INSERT INTO wallet_idempotency(key_hash,request_hash,transaction_id,result)
   VALUES(key_hash,key_hash,tx,jsonb_build_object('periodId',period_id,'amountMinor',amount::text));
 END IF;
 RETURN jsonb_build_object('frozen',frozen_now,'frozenAt',CASE WHEN frozen_now THEN boundary END,
  'chargedMinor',amount::text,'billedThrough',boundary);
END $$;

CREATE FUNCTION image_bill(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT rental_prepare_wallet_spend(p_user) THEN
  RAISE EXCEPTION '租借待核，暂停镜像消费' USING ERRCODE='P0003'; END IF;
 RETURN image_bill_locked(p_user,clock_timestamp());
END $$;

CREATE FUNCTION image_bill_current(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT rental_wallet_spend_allowed(p_user) THEN
  RAISE EXCEPTION '租借待核，暂停镜像消费' USING ERRCODE='P0003'; END IF;
 RETURN image_bill_locked(p_user,clock_timestamp());
END $$;

CREATE FUNCTION image_resume(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a image_accounts; available bigint; at timestamptz;
BEGIN
 IF NOT rental_prepare_wallet_spend(p_user) THEN
  RAISE EXCEPTION '租借待核，暂停镜像恢复' USING ERRCODE='P0003'; END IF;
 SELECT balance_minor-reserved_minor INTO available FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 SELECT * INTO a FROM image_accounts WHERE user_id=p_user FOR UPDATE;
 IF NOT FOUND OR a.frozen_at IS NULL THEN RETURN jsonb_build_object('resumed',false); END IF;
 IF coalesce(available,0)<1 THEN RETURN jsonb_build_object('resumed',false); END IF;
 at:=clock_timestamp();
 UPDATE image_accounts SET frozen_at=NULL,resumed_at=at,billed_through=at WHERE user_id=p_user;
 RETURN jsonb_build_object('resumed',true,'resumedAt',at);
END $$;

CREATE FUNCTION image_write_gate(p_user uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a image_accounts; available bigint;
BEGIN
 IF NOT rental_wallet_spend_allowed(p_user) THEN
  RAISE EXCEPTION '租借待核，暂停镜像消费' USING ERRCODE='P0003'; END IF;
 PERFORM 1 FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 INSERT INTO image_accounts(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
 PERFORM image_bill_locked(p_user,clock_timestamp());
 SELECT * INTO a FROM image_accounts WHERE user_id=p_user FOR UPDATE;
 SELECT balance_minor-reserved_minor INTO available FROM wallet_accounts WHERE user_id=p_user FOR UPDATE;
 IF a.frozen_at IS NOT NULL OR coalesce(available,0)<1 THEN
  RAISE EXCEPTION '镜像账户已冻结或余额不足' USING ERRCODE='P0003'; END IF;
END $$;

REVOKE ALL ON image_billing_policy,image_billing_periods FROM PUBLIC;
REVOKE ALL ON FUNCTION image_bill(uuid),image_bill_current(uuid),image_bill_locked(uuid,timestamptz),image_resume(uuid),image_write_gate(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION image_bill(uuid),image_bill_current(uuid),image_resume(uuid),image_write_gate(uuid) TO gridline_runtime;

CREATE FUNCTION image_due_users(p_limit integer) RETURNS TABLE(user_id uuid,frozen boolean,claim_token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 RETURN QUERY WITH candidates AS (
  SELECT a.user_id FROM image_accounts a JOIN wallet_accounts w ON w.user_id=a.user_id
  WHERE a.used_gib>0 AND (a.frozen_at IS NULL OR w.balance_minor-w.reserved_minor>0)
   AND (a.next_billing_attempt_at IS NULL OR a.next_billing_attempt_at<=clock_timestamp())
  ORDER BY a.billed_through NULLS FIRST,a.user_id LIMIT greatest(0,least(p_limit,100))
  FOR UPDATE OF a SKIP LOCKED
 ), claimed AS (
  UPDATE image_accounts a SET next_billing_attempt_at=clock_timestamp()+interval '30 seconds',billing_claim_token=gen_random_uuid()
  FROM candidates c WHERE a.user_id=c.user_id
  RETURNING a.user_id,a.frozen_at IS NOT NULL AS frozen,a.billing_claim_token
 ) SELECT c.user_id,c.frozen,c.billing_claim_token FROM claimed c;
END
$$;
CREATE FUNCTION image_billing_attempt_finished(p_user uuid,p_token uuid,p_success boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE image_accounts SET
  billing_failures=CASE WHEN p_success THEN 0 ELSE least(billing_failures+1,12) END,
  next_billing_attempt_at=CASE WHEN p_success THEN clock_timestamp()+interval '30 seconds' ELSE
   clock_timestamp()+make_interval(secs=>least(3600,5*power(2,least(billing_failures,9)))::integer) END,
  billing_claim_token=NULL
 WHERE user_id=p_user AND billing_claim_token=p_token;
END $$;
REVOKE ALL ON FUNCTION image_due_users(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION image_due_users(integer) TO gridline_rental_worker;
REVOKE ALL ON FUNCTION image_billing_attempt_finished(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION image_billing_attempt_finished(uuid,uuid,boolean) TO gridline_rental_worker;
GRANT EXECUTE ON FUNCTION image_bill(uuid),image_resume(uuid) TO gridline_rental_worker;

CREATE FUNCTION image_source_owned(p_user uuid,p_source uuid,p_image boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN p_image THEN EXISTS(SELECT 1 FROM private_images WHERE id=p_source AND user_id=p_user)
 ELSE EXISTS(SELECT 1 FROM rental_instances WHERE id=p_source AND user_id=p_user) END
$$;
REVOKE ALL ON FUNCTION image_source_owned(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION image_source_owned(uuid,uuid,boolean) TO gridline_runtime;

-- Resolve committed retries before mutable ownership, balance, and freeze checks.
CREATE FUNCTION private_image_save_replay(p_user uuid,p_key bytea,p_request bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior private_image_save_keys;
BEGIN
 SELECT * INTO prior FROM private_image_save_keys WHERE user_id=p_user AND key_hash=p_key;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF prior.request_hash<>p_request THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
 RETURN prior.result;
END $$;
CREATE FUNCTION rental_purchase_replay(p_user uuid,p_key bytea,p_request bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency;
BEGIN
 SELECT * INTO prior FROM rental_idempotency WHERE user_id=p_user AND key_hash=p_key;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF prior.request_hash<>p_request THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
 RETURN prior.result;
END $$;
REVOKE ALL ON FUNCTION private_image_save_replay(uuid,bytea,bytea),rental_purchase_replay(uuid,bytea,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private_image_save_replay(uuid,bytea,bytea),rental_purchase_replay(uuid,bytea,bytea) TO gridline_runtime;

-- Replacements of the Story 7.2 entry points, with shared account gate.
CREATE OR REPLACE FUNCTION private_image_save(p_user uuid,p_instance uuid,p_name text,p_key bytea,p_request bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE account image_accounts; source rental_instances; prior private_image_save_keys; size integer;
 image private_images; result jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student') THEN
  RAISE EXCEPTION '仅本人可保存镜像' USING ERRCODE='42501'; END IF;
 IF p_instance IS NULL OR p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 2 AND 120 OR
  octet_length(p_key) IS DISTINCT FROM 32 OR octet_length(p_request) IS DISTINCT FROM 32 THEN
  RAISE EXCEPTION '镜像名称或幂等键无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text||':image-save:'||encode(p_key,'hex'),0));
 SELECT * INTO prior FROM private_image_save_keys WHERE user_id=p_user AND key_hash=p_key;
 IF FOUND THEN
  IF prior.request_hash<>p_request THEN RAISE EXCEPTION '幂等键已用于不同请求' USING ERRCODE='23505'; END IF;
  RETURN prior.result;
 END IF;
 PERFORM image_write_gate(p_user);
 SELECT * INTO account FROM image_accounts WHERE user_id=p_user FOR UPDATE;
 SELECT * INTO source FROM rental_instances WHERE id=p_instance AND user_id=p_user;
 IF NOT FOUND THEN RAISE EXCEPTION '来源实例不存在或不属于本人' USING ERRCODE='P0002'; END IF;
 IF source.data_state='cleaned' THEN RAISE EXCEPTION '来源实例已清理' USING ERRCODE='P0003'; END IF;
 SELECT storage_gib INTO size FROM rental_allocations WHERE instance_id=p_instance AND storage_holder;
 IF size IS NULL THEN RAISE EXCEPTION '来源存储不存在或已清理' USING ERRCODE='P0003'; END IF;
 -- Recheck after the account lock; cleanup can still win before the source row lock.
 PERFORM 1 FROM rental_instances WHERE id=p_instance AND user_id=p_user FOR UPDATE;
 SELECT * INTO source FROM rental_instances WHERE id=p_instance;
 IF source.data_state='cleaned' THEN RAISE EXCEPTION '来源实例已清理' USING ERRCODE='P0003'; END IF;
 SELECT storage_gib INTO size FROM rental_allocations WHERE instance_id=p_instance AND storage_holder;
 IF size IS NULL THEN RAISE EXCEPTION '来源存储不存在或已清理' USING ERRCODE='P0003'; END IF;
 IF account.used_gib+size>account.quota_gib THEN RAISE EXCEPTION '个人镜像额度不足' USING ERRCODE='P0003'; END IF;
 INSERT INTO private_images(user_id,name,size_gib,template_version_id,source_image_id,source_instance_id,
  source_server_id,source_created_at,snapshot)
 VALUES(p_user,btrim(p_name),size,source.template_version_id,source.source_image_id,source.id,
  source.server_id,source.created_at,jsonb_build_object('kind','virtual-disk-environment','storageGiB',size,
  'templateVersionId',source.template_version_id::text,'sourceImageId',source.source_image_id,
  'sourceImageSnapshot',source.source_image_snapshot)) RETURNING * INTO image;
 UPDATE image_accounts SET used_gib=used_gib+size WHERE user_id=p_user;
 INSERT INTO private_image_audit(image_id,actor_user_id,event,detail) VALUES(image.id,p_user,'saved',
  jsonb_build_object('sourceInstanceId',source.id,'sizeGiB',size));
 result:=jsonb_build_object('id',image.id,'name',image.name,'sizeGiB',size,
  'templateVersionId',image.template_version_id::text,'sourceInstanceId',source.id,
  'sourceServerId',source.server_id,'sourceCreatedAt',source.created_at,
  'createdAt',image.created_at,'snapshot',image.snapshot);
 INSERT INTO private_image_save_keys(user_id,key_hash,request_hash,result) VALUES(p_user,p_key,p_request,result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private_image_library_read(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student') THEN
  RAISE EXCEPTION '仅本人可查看镜像' USING ERRCODE='42501'; END IF;
 -- Account and rows are projected by one SQL statement and share one MVCC snapshot.
 SELECT jsonb_build_object('account',jsonb_build_object(
    'quotaGiB',coalesce(a.quota_gib,500),'usedGiB',coalesce(a.used_gib,0),
    'remainingGiB',greatest(0,coalesce(a.quota_gib,500)-coalesce(a.used_gib,0)),
    'overQuotaGiB',greatest(0,coalesce(a.used_gib,0)-coalesce(a.quota_gib,500)),
    'writesOpen',false,'notice','正式入口待 Story 7.4 删除与调额闭环验收后开放',
    'billingState',CASE WHEN a.frozen_at IS NOT NULL THEN 'frozen' ELSE 'active' END,
    'rateMinorPerGiBHour',(SELECT minor_per_gib_hour::text FROM image_billing_policy WHERE singleton),
    'chargedMinor',coalesce(a.charged_minor,0)::text,'frozenAt',a.frozen_at,'resumedAt',a.resumed_at,
    'billedThrough',a.billed_through),
   'images',coalesce((SELECT jsonb_agg(jsonb_build_object(
     'id',i.id,'name',i.name,'sizeGiB',i.size_gib,
     'templateVersionId',i.template_version_id::text,'templateCode',t.code,
     'templateTitle',t.title,'templateVersion',t.version,'sourceImageId',i.source_image_id,
     'sourceInstanceId',i.source_instance_id,'sourceServerId',i.source_server_id,
     'sourceCreatedAt',i.source_created_at,'sourceDataState',s.data_state,
     'createdAt',i.created_at,'snapshot',i.snapshot) ORDER BY i.created_at DESC,i.id DESC)
     FROM private_images i JOIN rental_template_versions t ON t.id=i.template_version_id
     JOIN rental_instances s ON s.id=i.source_instance_id WHERE i.user_id=p_user),'[]'::jsonb))
 INTO result FROM auth_users u LEFT JOIN image_accounts a ON a.user_id=u.id WHERE u.id=p_user;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private_image_account_read(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a image_accounts;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student') THEN
  RAISE EXCEPTION '仅本人可查看镜像额度' USING ERRCODE='42501'; END IF;
 SELECT * INTO a FROM image_accounts WHERE user_id=p_user;
 RETURN jsonb_build_object('quotaGiB',coalesce(a.quota_gib,500),'usedGiB',coalesce(a.used_gib,0),
  'remainingGiB',greatest(0,coalesce(a.quota_gib,500)-coalesce(a.used_gib,0)),'overQuotaGiB',greatest(0,coalesce(a.used_gib,0)-coalesce(a.quota_gib,500)),
  'writesOpen',false,'notice','正式入口待 Story 7.4 删除与调额闭环验收后开放',
    'billingState',CASE WHEN a.frozen_at IS NOT NULL THEN 'frozen' ELSE 'active' END,
    'rateMinorPerGiBHour',(SELECT minor_per_gib_hour::text FROM image_billing_policy WHERE singleton),
    'chargedMinor',coalesce(a.charged_minor,0)::text,'frozenAt',a.frozen_at,'resumedAt',a.resumed_at,
    'billedThrough',a.billed_through);
END $$;

CREATE OR REPLACE FUNCTION rental_quote(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,p_days integer,p_template_version bigint,p_image uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE c server_capacity; p catalog_price_versions; at timestamptz; rate numeric; balance bigint; frozen bigint; chosen rental_template_versions; chosen_image private_images; used_gpu integer; quota_limit integer; gpu_daily numeric; base_daily numeric; scheduled_end timestamptz; available jsonb;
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
 IF p_image IS NOT NULL THEN
  SELECT * INTO chosen_image FROM private_images WHERE id=p_image AND user_id=p_user;
  IF NOT FOUND THEN RAISE EXCEPTION '镜像不存在或不属于本人' USING ERRCODE='P0002'; END IF;
  IF EXISTS(SELECT 1 FROM image_accounts WHERE user_id=p_user AND frozen_at IS NOT NULL) OR
    coalesce(balance,0)-coalesce(frozen,0)<1 THEN
    RAISE EXCEPTION '镜像账户已冻结或余额不足' USING ERRCODE='P0003'; END IF;
  IF chosen_image.template_version_id<>p_template_version THEN RAISE EXCEPTION '镜像模板版本不符' USING ERRCODE='P0003'; END IF;
  IF p_storage<chosen_image.size_gib THEN RAISE EXCEPTION '实例存储规格低于镜像快照大小' USING ERRCODE='P0003'; END IF;
 END IF;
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
  'mode',CASE WHEN p_days IS NOT NULL THEN 'day' WHEN p_gpu=0 THEN 'none' ELSE 'hour' END,'hourlyPrice',rate::text,'priceVersionId',p.id::text,'templateVersionId',chosen.id::text,'templateCode',chosen.code,'templateTitle',chosen.title,'templateVersion',chosen.version,'sourceImageId',p_image,'sourceImageName',chosen_image.name,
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

CREATE OR REPLACE FUNCTION rental_purchase(p_user uuid,p_server text,p_gpu integer,p_cpu integer,p_memory integer,p_storage integer,
 p_price_version bigint,p_template_version bigint,p_key_hash bytea,p_request_hash bytea,p_days integer,p_restore uuid,p_image uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_idempotency; c server_capacity; p catalog_price_versions; at timestamptz;
 available bigint; seconds integer; reserve bigint; occupied bigint; quota_limit integer; rid uuid; iid uuid; result jsonb;
 due_id uuid; locked_server text; due_ids uuid[]; server_ids text[]; horizon integer; candidate integer; scheduled_end timestamptz; daily_rate numeric; upfront numeric; first_minor bigint;
 day_due_ids uuid[]; locked_user uuid; day_order hourly_rentals; restored rental_instances; retained_storage integer; chosen_image private_images;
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
 -- Settle accrued storage fees before any purchase can reserve or debit this wallet.
 -- Rental protection above has already taken priority; the wallet is locked first.
 PERFORM image_bill_locked(p_user,clock_timestamp());
 IF p_image IS NOT NULL THEN
  IF p_restore IS NOT NULL THEN RAISE EXCEPTION '恢复时不能更换原镜像来源' USING ERRCODE='P0003'; END IF;
  INSERT INTO image_accounts(user_id) VALUES(p_user) ON CONFLICT DO NOTHING;
  PERFORM image_write_gate(p_user);
  SELECT * INTO chosen_image FROM private_images WHERE id=p_image AND user_id=p_user FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '镜像不存在或不属于本人' USING ERRCODE='P0002'; END IF;
  IF chosen_image.template_version_id<>p_template_version THEN RAISE EXCEPTION '镜像模板版本不符' USING ERRCODE='P0003'; END IF;
  IF p_storage<chosen_image.size_gib THEN RAISE EXCEPTION '实例存储规格低于镜像快照大小' USING ERRCODE='P0003'; END IF;
 END IF;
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
  INSERT INTO rental_instances(user_id,server_id,template_version_id,source_image_id,source_image_snapshot,created_at,run_state)
   VALUES(p_user,p_server,p_template_version,p_image,
    CASE WHEN p_image IS NULL THEN NULL ELSE jsonb_build_object('id',chosen_image.id,'name',chosen_image.name,
     'sizeGiB',chosen_image.size_gib,'createdAt',chosen_image.created_at,'snapshot',chosen_image.snapshot) END,
    at,CASE WHEN p_gpu=0 THEN 'cpu_running' ELSE 'gpu_running' END) RETURNING id INTO iid;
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
 'templateVersionId',p_template_version::text,'templateCode',(SELECT code FROM rental_template_versions WHERE id=p_template_version),'templateTitle',(SELECT title FROM rental_template_versions WHERE id=p_template_version),'templateVersion',(SELECT version FROM rental_template_versions WHERE id=p_template_version),'sourceImageId',CASE WHEN p_restore IS NULL THEN p_image ELSE restored.source_image_id END,'sourceImageName',CASE WHEN p_restore IS NULL THEN chosen_image.name ELSE restored.source_image_snapshot->>'name' END,'restored',p_restore IS NOT NULL,'gpu',p_gpu,'cpu',p_cpu,'memoryGiB',p_memory,'storageGiB',p_storage);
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
