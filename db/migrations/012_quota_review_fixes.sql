-- 受限队列：有限领取、失败重试、过期提醒取消，输出可直接投递的去敏内容。
DROP FUNCTION quota_claim_notices(integer);
CREATE FUNCTION quota_claim_notices(p_limit integer)
RETURNS TABLE(outbox_id uuid,user_id uuid,event text,request_id uuid,attempt integer,title text,content text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
  UPDATE quota_outbox o SET state='cancelled' WHERE o.event='expiring' AND o.state IN ('pending','sending','failed')
    AND NOT EXISTS (SELECT 1 FROM quota_grants g WHERE g.request_id=o.request_id AND g.replaced_at IS NULL AND g.expires_at>clock_timestamp());
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM quota_outbox o WHERE o.state IN ('pending','sending','failed')
      AND o.available_at<=clock_timestamp() AND o.attempts<5
    ORDER BY o.available_at,o.id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE quota_outbox o SET state='sending',attempts=o.attempts+1,available_at=clock_timestamp()+interval '5 minutes'
    FROM picked WHERE o.id=picked.id RETURNING o.id,o.user_id,o.event,o.request_id,o.attempts
  ) SELECT c.id,c.user_id,c.event,c.request_id,c.attempts,
    CASE c.event WHEN 'approved' THEN '临时 GPU 增额已批准' WHEN 'rejected' THEN '临时 GPU 增额未获批准' ELSE '临时 GPU 增额即将失效' END,
    CASE c.event WHEN 'approved' THEN '个人 GPU 增额 +'||r.extra_gpu||' 张已生效，至 '||to_char(g.expires_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')||'（Asia/Shanghai）截止。'
      WHEN 'rejected' THEN '临时 GPU 增额申请已驳回，请查看本人配额申请记录。'
      ELSE '个人 GPU 增额 +'||r.extra_gpu||' 张将于 '||to_char(g.expires_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS')||'（Asia/Shanghai）失效。' END
    FROM claimed c JOIN quota_requests r ON r.id=c.request_id
    LEFT JOIN quota_grants g ON g.request_id=r.id;
END $$;
REVOKE ALL ON FUNCTION quota_claim_notices(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quota_claim_notices(integer) TO gridline_notice_worker;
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
    delivered_at=CASE WHEN p_success THEN clock_timestamp() ELSE NULL END,
    available_at=CASE WHEN p_success THEN available_at ELSE clock_timestamp() + (least(60,2^least(attempts,5))) * interval '1 minute' END
  WHERE id=p_id AND state='sending' AND attempts=p_attempt RETURNING true INTO changed;
  RETURN coalesce(changed,false);
END $$;

-- 时间加主键游标，遍历全部历史；单次读取上限 101（多一行判断下一页）。
CREATE FUNCTION quota_read_requests_page(p_actor uuid,p_owner uuid,p_id uuid,p_cursor_at text,p_cursor_id uuid,p_limit integer)
RETURNS TABLE(id uuid,user_id uuid,extra_gpu integer,reason text,status text,created_at timestamptz,
  decided_at timestamptz,decision_reason text,decided_by uuid,starts_at timestamptz,expires_at timestamptz,
  replaced_at timestamptz,occupied_gpu integer,current_extra_gpu integer,applicant_email text,snapshot_at timestamptz,created_at_cursor text,display_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor_role text;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 OR (p_cursor_at IS NULL) IS DISTINCT FROM (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION '申请列表参数无效' USING ERRCODE='22023';
  END IF;
  SELECT r.role INTO actor_role FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
    WHERE u.id=p_actor AND u.disabled_at IS NULL;
  IF actor_role IS NULL OR (actor_role='student' AND p_owner IS DISTINCT FROM p_actor)
    OR actor_role NOT IN ('student','admin') THEN RAISE EXCEPTION '无权查看申请' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT r.id,r.user_id,r.extra_gpu,r.reason,r.status,r.created_at,
    r.decided_at,r.decision_reason,r.decided_by,g.starts_at,g.expires_at,g.replaced_at,
    coalesce(u.occupied_gpu,0)::integer,coalesce(active.extra_gpu,0)::integer,applicant.email,snap.at,to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    CASE WHEN r.status='approved' AND g.replaced_at IS NOT NULL THEN 'replaced'
      WHEN r.status='approved' AND g.expires_at<=snap.at THEN 'expired' ELSE r.status END
    FROM quota_requests r JOIN auth_users applicant ON applicant.id=r.user_id
    CROSS JOIN (SELECT statement_timestamp() AS at) snap
    LEFT JOIN quota_grants g ON g.request_id=r.id
    LEFT JOIN student_gpu_usage u ON u.user_id=r.user_id
    LEFT JOIN LATERAL (SELECT q.extra_gpu FROM quota_grants q WHERE q.user_id=r.user_id AND q.starts_at<=snap.at
      AND q.expires_at>snap.at AND (q.replaced_at IS NULL OR q.replaced_at>snap.at)
      ORDER BY q.starts_at DESC LIMIT 1) active ON true
    WHERE (p_owner IS NULL OR r.user_id=p_owner) AND (p_id IS NULL OR r.id=p_id)
      AND (p_cursor_at IS NULL OR (r.created_at,r.id)<(p_cursor_at::timestamptz,p_cursor_id))
    ORDER BY r.created_at DESC,r.id DESC LIMIT p_limit;
END $$;
REVOKE EXECUTE ON FUNCTION quota_read_requests(uuid,uuid,uuid) FROM gridline_runtime;
REVOKE ALL ON FUNCTION quota_read_requests_page(uuid,uuid,uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION quota_read_requests_page(uuid,uuid,uuid,text,uuid,integer) TO gridline_runtime;
