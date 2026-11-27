-- worker 领取设置五分钟租约；崩溃后超时重领，并用 attempts 防止旧领取者写回。
CREATE OR REPLACE FUNCTION catalog_claim_notices(p_limit integer)
RETURNS TABLE(outbox_id uuid,user_id uuid,title text,content text,attempts integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
  RETURN QUERY WITH picked AS (
    SELECT o.id FROM catalog_notice_outbox o
    WHERE o.state IN ('pending','sending') AND o.available_at<=clock_timestamp()
    ORDER BY o.available_at,o.id LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE catalog_notice_outbox o SET state='sending',attempts=o.attempts+1,
      available_at=clock_timestamp()+interval '5 minutes'
    FROM picked WHERE o.id=picked.id RETURNING o.id,o.notice_id,o.attempts
  ) SELECT claimed.id,n.user_id,n.title,n.content,claimed.attempts
    FROM claimed JOIN catalog_notices n ON n.id=claimed.notice_id;
END $$;
DROP FUNCTION catalog_finish_notice(uuid,boolean,text);
CREATE FUNCTION catalog_finish_notice(p_id uuid,p_attempt integer,p_success boolean,p_error text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
  IF p_attempt IS NULL OR p_attempt<1 OR p_success IS NULL OR
    (NOT p_success AND length(btrim(coalesce(p_error,''))) NOT BETWEEN 1 AND 1000) THEN
    RAISE EXCEPTION '投递结果无效' USING ERRCODE='22023';
  END IF;
  UPDATE catalog_notice_outbox SET state=CASE WHEN p_success THEN 'sent' ELSE 'failed' END,
    last_error=CASE WHEN p_success THEN NULL ELSE p_error END,
    delivered_at=CASE WHEN p_success THEN clock_timestamp() ELSE NULL END
  WHERE id=p_id AND state='sending' AND attempts=p_attempt RETURNING true INTO changed;
  RETURN coalesce(changed,false);
END $$;
REVOKE ALL ON FUNCTION catalog_finish_notice(uuid,integer,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_finish_notice(uuid,integer,boolean,text) TO gridline_notice_worker;
