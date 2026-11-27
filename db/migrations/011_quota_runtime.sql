-- 配额增量：购买共享锁入口、通知租约与限定读取函数。
-- 后续购买事务使用此锁入口，保持账户行与审批的相同串行点。
CREATE OR REPLACE FUNCTION quota_lock_account(p_user uuid) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_user AND u.disabled_at IS NULL AND r.role='student') THEN
    RAISE EXCEPTION '用户不存在' USING ERRCODE='P0002';
  END IF;
  INSERT INTO quota_accounts(user_id) VALUES (p_user) ON CONFLICT DO NOTHING;
  PERFORM 1 FROM quota_accounts WHERE user_id=p_user FOR UPDATE;
  RETURN clock_timestamp();
END $$;
REVOKE ALL ON FUNCTION quota_lock_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quota_lock_account(uuid) TO gridline_runtime;

ALTER TABLE quota_outbox DROP CONSTRAINT quota_outbox_state_check;
ALTER TABLE quota_outbox ADD CONSTRAINT quota_outbox_state_check CHECK (state IN ('pending','sending','sent','failed','cancelled'));
ALTER TABLE quota_outbox ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz, ADD COLUMN IF NOT EXISTS last_error text;
CREATE OR REPLACE FUNCTION quota_claim_notices(p_limit integer)
RETURNS TABLE(outbox_id uuid,user_id uuid,event text,request_id uuid,attempt integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
  UPDATE quota_outbox o SET state='cancelled' WHERE o.event='expiring' AND o.state IN ('pending','sending')
    AND NOT EXISTS (SELECT 1 FROM quota_grants g WHERE g.request_id=o.request_id AND g.replaced_at IS NULL AND g.expires_at>clock_timestamp());
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM quota_outbox o WHERE o.state IN ('pending','sending') AND o.available_at<=clock_timestamp()
    ORDER BY o.available_at,o.id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE quota_outbox o SET state='sending',attempts=o.attempts+1,available_at=clock_timestamp()+interval '5 minutes'
    FROM picked WHERE o.id=picked.id RETURNING o.id,o.user_id,o.event,o.request_id,o.attempts
  ) SELECT c.id,c.user_id,c.event,c.request_id,c.attempts FROM claimed c;
END $$;
CREATE OR REPLACE FUNCTION quota_finish_notice(p_id uuid,p_attempt integer,p_success boolean,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
  IF p_attempt IS NULL OR p_attempt<1 OR p_success IS NULL OR
    (NOT p_success AND length(btrim(coalesce(p_error,''))) NOT BETWEEN 1 AND 1000) THEN
    RAISE EXCEPTION '投递结果无效' USING ERRCODE='22023';
  END IF;
  UPDATE quota_outbox SET state=CASE WHEN p_success THEN 'sent' ELSE 'failed' END,
    last_error=CASE WHEN p_success THEN NULL ELSE p_error END,
    delivered_at=CASE WHEN p_success THEN clock_timestamp() ELSE NULL END
  WHERE id=p_id AND state='sending' AND attempts=p_attempt RETURNING true INTO changed;
  RETURN coalesce(changed,false);
END $$;
REVOKE ALL ON FUNCTION quota_claim_notices(integer),quota_finish_notice(uuid,integer,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quota_claim_notices(integer),quota_finish_notice(uuid,integer,boolean,text) TO gridline_notice_worker;

-- 运行角色只通过限定读取函数访问申请和授权；HTTP 仍负责会话对象绑定。
CREATE OR REPLACE FUNCTION quota_read_requests(p_actor uuid,p_owner uuid DEFAULT NULL,p_id uuid DEFAULT NULL)
RETURNS TABLE(id uuid,user_id uuid,extra_gpu integer,reason text,status text,created_at timestamptz,
  decided_at timestamptz,decision_reason text,decided_by uuid,starts_at timestamptz,expires_at timestamptz,
  replaced_at timestamptz,occupied_gpu integer,current_extra_gpu integer,applicant_email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor_role text;
BEGIN
  SELECT r.role INTO actor_role FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL;
  IF actor_role IS NULL OR (actor_role='student' AND p_owner IS DISTINCT FROM p_actor)
    OR actor_role NOT IN ('student','admin') THEN
    RAISE EXCEPTION '无权查看申请' USING ERRCODE='42501';
  END IF;
  RETURN QUERY SELECT r.id,r.user_id,r.extra_gpu,r.reason,r.status,r.created_at,
    r.decided_at,r.decision_reason,r.decided_by,g.starts_at,g.expires_at,g.replaced_at,
    coalesce(u.occupied_gpu,0)::integer,coalesce(active.extra_gpu,0)::integer,applicant.email
    FROM quota_requests r JOIN auth_users applicant ON applicant.id=r.user_id
    CROSS JOIN (SELECT statement_timestamp() AS at) snap
    LEFT JOIN quota_grants g ON g.request_id=r.id
    LEFT JOIN student_gpu_usage u ON u.user_id=r.user_id
    LEFT JOIN LATERAL (SELECT q.extra_gpu FROM quota_grants q WHERE q.user_id=r.user_id AND q.starts_at<=snap.at
      AND q.expires_at>snap.at AND (q.replaced_at IS NULL OR q.replaced_at>snap.at)
      ORDER BY q.starts_at DESC LIMIT 1) active ON true
    WHERE (p_owner IS NULL OR r.user_id=p_owner) AND (p_id IS NULL OR r.id=p_id)
    ORDER BY (r.status='pending') DESC,r.created_at DESC,r.id DESC LIMIT 100;
END $$;
CREATE OR REPLACE FUNCTION quota_current_grant(p_user uuid,p_at timestamptz)
RETURNS TABLE(extra_gpu integer,expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT g.extra_gpu,g.expires_at FROM quota_grants g WHERE g.user_id=p_user
    AND g.starts_at<=p_at AND g.expires_at>p_at AND (g.replaced_at IS NULL OR g.replaced_at>p_at)
    ORDER BY g.starts_at DESC LIMIT 1
$$;
CREATE OR REPLACE FUNCTION quota_policy_grants(p_user uuid)
RETURNS TABLE(extra_gpu integer,starts_at timestamptz,expires_at timestamptz,replaced_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT g.extra_gpu,g.starts_at,g.expires_at,g.replaced_at FROM quota_grants g WHERE g.user_id=p_user ORDER BY g.starts_at
$$;
REVOKE SELECT ON quota_accounts,quota_requests,quota_grants FROM gridline_runtime;
REVOKE ALL ON FUNCTION quota_read_requests(uuid,uuid,uuid),quota_current_grant(uuid,timestamptz),quota_policy_grants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quota_read_requests(uuid,uuid,uuid),quota_current_grant(uuid,timestamptz),quota_policy_grants(uuid) TO gridline_runtime;
