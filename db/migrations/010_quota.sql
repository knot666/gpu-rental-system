-- 配额命令由受限函数执行；运行账号不直接写申请、授权或审计。
CREATE TABLE quota_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth_users(id),
  base_gpu integer NOT NULL DEFAULT 2 CHECK (base_gpu=2)
);
CREATE TABLE quota_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth_users(id),
  extra_gpu integer NOT NULL CHECK (extra_gpu BETWEEN 1 AND 2147483645),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','withdrawn','approved','rejected')),
  created_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid REFERENCES auth_users(id),
  decision_reason text,
  CHECK ((status='pending' AND decided_at IS NULL AND decided_by IS NULL AND decision_reason IS NULL)
    OR (status='withdrawn' AND decided_at IS NOT NULL AND decided_by IS NULL AND decision_reason IS NULL)
    OR (status IN ('approved','rejected') AND decided_at IS NOT NULL AND decided_by IS NOT NULL AND length(btrim(decision_reason)) BETWEEN 1 AND 500))
);
CREATE UNIQUE INDEX quota_one_pending ON quota_requests(user_id) WHERE status='pending';
CREATE INDEX quota_requests_owner ON quota_requests(user_id,created_at DESC);
CREATE TABLE quota_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE REFERENCES quota_requests(id),
  user_id uuid NOT NULL REFERENCES auth_users(id),
  extra_gpu integer NOT NULL CHECK (extra_gpu BETWEEN 1 AND 2147483645),
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  replaced_at timestamptz,
  CHECK (expires_at>starts_at AND (replaced_at IS NULL OR replaced_at>=starts_at))
);
CREATE INDEX quota_grants_owner ON quota_grants(user_id,starts_at DESC);
CREATE TABLE quota_idempotency (
  key_hash bytea PRIMARY KEY CHECK (octet_length(key_hash)=32),
  request_hash bytea NOT NULL CHECK (octet_length(request_hash)=32),
  result jsonb NOT NULL
);
CREATE TABLE quota_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES auth_users(id),
  target_user_id uuid NOT NULL REFERENCES auth_users(id),
  request_id uuid NOT NULL REFERENCES quota_requests(id),
  event text NOT NULL CHECK (event IN ('apply','withdraw','approve','reject')),
  reason text NOT NULL,
  before_gpu integer NOT NULL,
  after_gpu integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  http_request_id text NOT NULL
);
CREATE TABLE quota_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES quota_requests(id),
  event text NOT NULL CHECK (event IN ('approved','rejected','expiring')),
  user_id uuid NOT NULL REFERENCES auth_users(id),
  available_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','failed')),
  UNIQUE (request_id,event)
);
CREATE FUNCTION quota_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'quota audit is immutable'; END $$;
CREATE TRIGGER quota_audit_no_change BEFORE UPDATE OR DELETE ON quota_audit FOR EACH ROW EXECUTE FUNCTION quota_audit_immutable();

CREATE FUNCTION quota_month_end(p_at timestamptz) RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
  WITH local AS (SELECT p_at AT TIME ZONE 'Asia/Shanghai' AS t),
  next AS (SELECT t,date_trunc('month',t)+interval '1 month' AS first_day FROM local)
  SELECT (first_day + (least(extract(day FROM t),extract(day FROM first_day+interval '1 month - 1 day'))-1)*interval '1 day'
    + (t-date_trunc('day',t))) AT TIME ZONE 'Asia/Shanghai' FROM next
$$;
-- 锁序：原键摘要 → 用户账户 → 旧授权 → 申请。业务时刻在锁后捕获。
CREATE FUNCTION quota_command(p_actor uuid,p_owner uuid,p_request uuid,p_action text,p_extra integer,p_reason text,
  p_key_hash bytea,p_request_hash bytea,p_http_request_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior quota_idempotency; account quota_accounts; old_grant quota_grants; target quota_requests;
  at timestamptz; before_limit integer; after_limit integer; result jsonb; new_id uuid;
  actor_role text; end_at timestamptz;
BEGIN
  SELECT r.role INTO actor_role FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL;
  IF actor_role IS NULL OR p_owner IS NULL OR p_action NOT IN ('apply','withdraw','approve','reject')
     OR (p_action IN ('apply','withdraw') AND (actor_role<>'student' OR p_actor<>p_owner))
     OR (p_action IN ('approve','reject') AND actor_role<>'admin') THEN
    RAISE EXCEPTION '无权处理配额' USING ERRCODE='42501';
  END IF;
  IF (p_action='apply' AND (p_extra IS NULL OR p_extra NOT BETWEEN 1 AND 2147483645 OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500 OR p_request IS NOT NULL))
    OR (p_action IN ('approve','reject') AND length(btrim(coalesce(p_reason,''))) NOT BETWEEN 1 AND 500)
    OR (p_action<>'apply' AND p_request IS NULL) OR octet_length(p_key_hash)<>32
    OR octet_length(p_request_hash)<>32 OR p_http_request_id IS NULL THEN
    RAISE EXCEPTION '配额输入无效' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(('x'||encode(substring(p_key_hash FROM 1 FOR 8),'hex'))::bit(64)::bigint);
  SELECT * INTO prior FROM quota_idempotency WHERE key_hash=p_key_hash;
  IF FOUND THEN
    IF prior.request_hash<>p_request_hash THEN RAISE EXCEPTION '幂等键冲突' USING ERRCODE='23505'; END IF;
    RETURN prior.result;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_owner AND u.disabled_at IS NULL AND r.role='student') THEN
    RAISE EXCEPTION '申请不存在' USING ERRCODE='P0002';
  END IF;
  INSERT INTO quota_accounts(user_id) VALUES (p_owner) ON CONFLICT DO NOTHING;
  SELECT * INTO account FROM quota_accounts WHERE user_id=p_owner FOR UPDATE;
  SELECT * INTO old_grant FROM quota_grants WHERE user_id=p_owner AND replaced_at IS NULL
    ORDER BY starts_at DESC LIMIT 1 FOR UPDATE;
  IF p_action<>'apply' THEN
    SELECT * INTO target FROM quota_requests WHERE id=p_request AND user_id=p_owner FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION '申请不存在' USING ERRCODE='P0002'; END IF;
    IF target.status<>'pending' THEN RAISE EXCEPTION '申请已有最终结果' USING ERRCODE='P0003'; END IF;
  END IF;
  at:=clock_timestamp();
  before_limit:=2+CASE WHEN old_grant.id IS NOT NULL AND old_grant.starts_at<=at AND old_grant.expires_at>at THEN old_grant.extra_gpu ELSE 0 END;
  after_limit:=before_limit;
  IF p_action='apply' THEN
    INSERT INTO quota_requests(user_id,extra_gpu,reason,created_at) VALUES (p_owner,p_extra,btrim(p_reason),at) RETURNING * INTO target;
  ELSIF p_action='withdraw' THEN
    UPDATE quota_requests SET status='withdrawn',decided_at=at WHERE id=p_request RETURNING * INTO target;
  ELSE
    UPDATE quota_requests SET status=CASE WHEN p_action='approve' THEN 'approved' ELSE 'rejected' END,
      decided_at=at,decided_by=p_actor,decision_reason=btrim(p_reason) WHERE id=p_request RETURNING * INTO target;
    IF p_action='approve' THEN
      IF old_grant.id IS NOT NULL THEN UPDATE quota_grants SET replaced_at=at WHERE id=old_grant.id; END IF;
      end_at:=quota_month_end(at);
      INSERT INTO quota_grants(request_id,user_id,extra_gpu,starts_at,expires_at)
        VALUES (target.id,p_owner,target.extra_gpu,at,end_at);
      after_limit:=2+target.extra_gpu;
      INSERT INTO quota_outbox(request_id,event,user_id,available_at) VALUES (target.id,'expiring',p_owner,end_at-interval '72 hours');
    END IF;
    INSERT INTO quota_outbox(request_id,event,user_id,available_at) VALUES (target.id,target.status,p_owner,at);
  END IF;
  INSERT INTO quota_audit(actor_user_id,target_user_id,request_id,event,reason,before_gpu,after_gpu,occurred_at,http_request_id)
    VALUES (p_actor,p_owner,target.id,p_action,coalesce(nullif(btrim(p_reason),''),'本人撤回'),before_limit,after_limit,at,p_http_request_id);
  result:=jsonb_build_object('id',target.id,'userId',p_owner,'extraGpu',target.extra_gpu,'reason',target.reason,
    'status',target.status,'createdAt',target.created_at,'decidedAt',target.decided_at,'decisionReason',target.decision_reason,
    'effectiveAt',CASE WHEN p_action='approve' THEN at ELSE NULL END,'expiresAt',end_at,'beforeGpuLimit',before_limit,
    'afterGpuLimit',after_limit);
  INSERT INTO quota_idempotency(key_hash,request_hash,result) VALUES (p_key_hash,p_request_hash,result);
  RETURN result;
END $$;
REVOKE ALL ON TABLE quota_accounts,quota_requests,quota_grants,quota_idempotency,quota_audit,quota_outbox FROM PUBLIC;
REVOKE ALL ON FUNCTION quota_command(uuid,uuid,uuid,text,integer,text,bytea,bytea,text) FROM PUBLIC;
GRANT SELECT ON quota_accounts,quota_requests,quota_grants TO gridline_runtime;
GRANT EXECUTE ON FUNCTION quota_command(uuid,uuid,uuid,text,integer,text,bytea,bytea,text) TO gridline_runtime;
