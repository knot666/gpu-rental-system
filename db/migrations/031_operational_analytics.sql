-- Story 9.4 仅从已归档的目录、租借和账务事实投影统计。
-- 使用顶级交易 ID 记录来源事件首次发布。历史行无需改写；迁移后记录与来源同事务提交。
CREATE TABLE operations_analytics_publication (
 source text NOT NULL,source_id text NOT NULL,lineage text NOT NULL,published_by xid8 NOT NULL,
 PRIMARY KEY(source,source_id)
);

CREATE FUNCTION operations_analytics_lineage() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT extract(epoch FROM pg_postmaster_start_time())::text||':'||oid::text
 FROM pg_database WHERE datname=current_database()
$$;

CREATE FUNCTION operations_analytics_publish() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE source_key text;
BEGIN
 IF TG_TABLE_NAME='rental_day_recognition_entries' THEN
  source_key:=NEW.rental_id::text||':'||NEW.day_index||':'||NEW.account;
 ELSE
  source_key:=NEW.id::text;
 END IF;
 INSERT INTO operations_analytics_publication(source,source_id,lineage,published_by)
 VALUES(TG_TABLE_NAME,source_key,operations_analytics_lineage(),pg_current_xact_id());
 RETURN NEW;
END $$;

CREATE TRIGGER operations_analytics_no_publication_change BEFORE UPDATE OR DELETE
 ON operations_analytics_publication FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
DO $$
DECLARE source text;
BEGIN
 FOREACH source IN ARRAY array['catalog_admin_audit','rental_audit','retention_audit',
   'wallet_transactions','rental_day_recognition_entries','rental_emergency_actions'] LOOP
  EXECUTE format('CREATE TRIGGER operations_analytics_publish AFTER INSERT ON %I
   FOR EACH ROW EXECUTE FUNCTION operations_analytics_publish()',source);
 END LOOP;
END $$;

CREATE FUNCTION operations_analytics_visible(p_source text,p_id text,p_snapshot pg_snapshot,p_lineage text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT NOT EXISTS(SELECT 1 FROM operations_analytics_publication p
  WHERE p.source=p_source AND p.source_id=p_id AND p.lineage=p_lineage
   AND NOT pg_visible_in_snapshot(p.published_by,p_snapshot))
$$;

CREATE FUNCTION operations_analytics_config(p_snapshot pg_snapshot,p_lineage text)
RETURNS TABLE(server_id text,since timestamptz,until timestamptz,name text,model text,
 gpu_total integer,cpu_total integer,memory_total integer,storage_total integer,
 base_gpu integer,base_cpu integer,base_memory integer,base_storage integer,known boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
WITH audit AS (
 SELECT a.id,a.server_id,a.occurred_at,
  coalesce(a.before_state->'server',a.before_state) AS before_config,
  coalesce(a.after_state->'server',a.after_state) AS after_config
 FROM catalog_admin_audit a WHERE a.event='server_update'
), seed AS (
 SELECT c.id AS server_id,b.gpu,b.cpu,b.memory_gib,b.storage_gib,
  coalesce(first.before_config,to_jsonb(c)) AS config,
  (SELECT applied_at FROM schema_migrations WHERE name='006_catalog.sql') AS since,
  b.server_id IS NOT NULL AND (
    coalesce((latest.after_config->>'config_revision')::bigint,0)=c.config_revision
    AND coalesce(latest.after_config->>'gpu_model',c.gpu_model)=c.gpu_model
    AND coalesce((latest.after_config->>'gpu_total')::int,c.gpu_total)=c.gpu_total
    AND coalesce((latest.after_config->>'cpu_total')::int,c.cpu_total)=c.cpu_total
    AND coalesce((latest.after_config->>'memory_gib_total')::int,c.memory_gib_total)=c.memory_gib_total
    AND coalesce((latest.after_config->>'storage_gib_total')::int,c.storage_gib_total)=c.storage_gib_total
    AND (SELECT count(*) FROM audit a WHERE a.server_id=c.id AND a.after_config ? 'config_revision')=c.config_revision
  ) AS known
 FROM server_capacity c LEFT JOIN rental_capacity_baseline b ON b.server_id=c.id
 LEFT JOIN LATERAL (SELECT a.before_config FROM audit a WHERE a.server_id=c.id
  ORDER BY a.occurred_at,coalesce((a.after_config->>'config_revision')::bigint,0),a.id LIMIT 1) first ON true
 LEFT JOIN LATERAL (SELECT a.after_config FROM audit a WHERE a.server_id=c.id
  ORDER BY a.occurred_at DESC,coalesce((a.after_config->>'config_revision')::bigint,0) DESC,a.id DESC LIMIT 1) latest ON true
), versions AS (
 SELECT server_id,since,config,-1::bigint AS revision,NULL::uuid AS audit_id FROM seed
 UNION ALL
 SELECT a.server_id,a.occurred_at,a.after_config,coalesce((a.after_config->>'config_revision')::bigint,0),a.id FROM audit a
 WHERE operations_analytics_visible('catalog_admin_audit',a.id::text,p_snapshot,p_lineage)
)
SELECT v.server_id,v.since,lead(v.since) OVER(PARTITION BY v.server_id ORDER BY v.since,v.revision,v.audit_id) AS until,
 v.config->>'name' AS name,v.config->>'gpu_model' AS model,
 (v.config->>'gpu_total')::int AS gpu_total,(v.config->>'cpu_total')::int AS cpu_total,
 (v.config->>'memory_gib_total')::int AS memory_total,(v.config->>'storage_gib_total')::int AS storage_total,
 s.gpu AS base_gpu,s.cpu AS base_cpu,s.memory_gib AS base_memory,s.storage_gib AS base_storage,s.known
FROM versions v JOIN seed s USING(server_id)
$$;

CREATE INDEX operations_analytics_rental_window ON hourly_rentals(server_id,starts_at,id);
CREATE INDEX operations_analytics_release ON rental_audit(rental_id,occurred_at,id) WHERE event='end';
CREATE INDEX operations_analytics_purchase ON rental_audit(rental_id) INCLUDE(id) WHERE event='purchase';
CREATE INDEX operations_analytics_rental_instance ON hourly_rentals(instance_id,starts_at,id);
CREATE INDEX operations_analytics_wallet_time ON wallet_transactions(occurred_at,id);
CREATE INDEX operations_analytics_recognition_time ON rental_day_recognition_entries(occurred_at,rental_id) WHERE account='revenue';
CREATE INDEX operations_analytics_catalog_time ON catalog_admin_audit(server_id,occurred_at,id) WHERE event='server_update';

CREATE FUNCTION operations_analytics_rentals(p_snapshot pg_snapshot,p_lineage text)
RETURNS TABLE(id uuid,instance_id uuid,user_id uuid,server_id text,rental_mode text,status text,
 starts_at timestamptz,ended_at timestamptz,end_reason text,gpu integer,cpu integer,memory_gib integer,storage_gib integer,
 released_at timestamptz,release_audit_id uuid,storage_ends_at timestamptz,model text,missing_end_evidence boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
WITH orders AS MATERIALIZED (
 SELECT r.* FROM hourly_rentals r WHERE NOT EXISTS (
  SELECT 1 FROM rental_audit purchase WHERE purchase.rental_id=r.id AND purchase.event='purchase'
   AND NOT operations_analytics_visible('rental_audit',purchase.id::text,p_snapshot,p_lineage))
)

SELECT r.id,r.instance_id,r.user_id,r.server_id,r.rental_mode,r.status,r.starts_at,r.ended_at,r.end_reason,
 a.gpu,a.cpu,a.memory_gib,a.storage_gib,
 CASE WHEN e.visible THEN e.occurred_at END AS released_at,CASE WHEN e.visible THEN e.id END AS release_audit_id,
 coalesce(next.starts_at,clean.occurred_at) AS storage_ends_at,
 cfg.model,r.ended_at IS NOT NULL AND e.id IS NULL
FROM orders r
LEFT JOIN rental_allocations a ON a.rental_id=r.id
LEFT JOIN LATERAL (SELECT audit.occurred_at,audit.id,operations_analytics_visible('rental_audit',audit.id::text,p_snapshot,p_lineage) AS visible
 FROM rental_audit audit
 WHERE audit.rental_id=r.id AND audit.event='end' ORDER BY audit.occurred_at,audit.id LIMIT 1) e ON true
LEFT JOIN LATERAL (SELECT other.starts_at FROM orders other WHERE other.instance_id=r.instance_id
 AND (other.starts_at,other.id)>(r.starts_at,r.id) ORDER BY other.starts_at,other.id LIMIT 1) next ON true
LEFT JOIN retention_audit clean ON clean.instance_id=r.instance_id AND clean.event='cleaned'
 AND operations_analytics_visible('retention_audit',clean.id::text,p_snapshot,p_lineage)
LEFT JOIN operations_analytics_config(p_snapshot,p_lineage) cfg ON cfg.server_id=r.server_id AND cfg.known
 AND cfg.since<=r.starts_at AND (cfg.until>r.starts_at OR cfg.until IS NULL)
$$;

CREATE FUNCTION operations_analytics_end_kind(p_released timestamptz,p_reason text,p_as_of timestamptz)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN p_released IS NULL OR p_released>=p_as_of THEN 'active'
   WHEN p_reason='emergency' THEN 'emergency' ELSE 'normal' END
$$;

-- 容量积分别用目录版本和租借持有者的实际交集。日租切换运行态不释放配额。
CREATE FUNCTION operations_analytics_capacity(p_from timestamptz,p_to timestamptz,p_as_of timestamptz,
 p_server text,p_model text,p_mode text,p_end_kind text,p_reason text,p_snapshot pg_snapshot,p_lineage text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH intervals AS (
  SELECT 0 AS id,p_from AS start_at,p_to AS end_at
  UNION ALL
  SELECT n,greatest(p_from,p_to-n*interval '1 hour'),p_to-(n-1)*interval '1 hour'
  FROM generate_series(1,24) n WHERE p_to-(n-1)*interval '1 hour'>p_from
 ), boundary AS (
  SELECT applied_at AS start_at FROM schema_migrations WHERE name='013_rental_purchase.sql'
 ), clips AS (
  SELECT i.id,c.*,greatest(i.start_at,c.since,b.start_at) AS start_at,
   least(i.end_at,coalesce(c.until,i.end_at)) AS end_at
  FROM intervals i CROSS JOIN boundary b JOIN operations_analytics_config(p_snapshot,p_lineage) c
   ON c.known AND c.since<i.end_at AND (c.until IS NULL OR c.until>i.start_at)
  WHERE (p_server IS NULL OR c.server_id=p_server) AND (p_model IS NULL OR c.model=p_model)
 ), spans AS (
  SELECT c.*,extract(epoch FROM end_at-start_at) AS seconds FROM clips c WHERE end_at>start_at
 ), activity AS MATERIALIZED (
  SELECT r.* FROM operations_analytics_rentals(p_snapshot,p_lineage) r
  WHERE r.starts_at<p_to AND (p_server IS NULL OR r.server_id=p_server)
   AND (p_mode IS NULL OR r.rental_mode=p_mode)
   AND (p_end_kind IS NULL OR operations_analytics_end_kind(r.released_at,r.end_reason,p_as_of)=p_end_kind)
   AND (p_reason IS NULL OR r.end_reason=p_reason AND r.released_at<p_as_of)
 ), pool AS (
  SELECT s.id,
   sum(s.gpu_total*s.seconds) AS gpu_total,sum(s.cpu_total*s.seconds) AS cpu_total,
   sum(s.memory_total*s.seconds) AS memory_total,sum(s.storage_total*s.seconds) AS storage_total,
   sum(s.base_gpu*s.seconds) AS gpu_base,sum(s.base_cpu*s.seconds) AS cpu_base,
   sum(s.base_memory*s.seconds) AS memory_base,sum(s.base_storage*s.seconds) AS storage_base
  FROM spans s GROUP BY s.id
 ), occupancy AS (
  SELECT s.id,
   sum(a.gpu*v.compute) AS gpu,sum(a.cpu*v.compute) AS cpu,sum(a.memory_gib*v.compute) AS memory,
   sum(a.storage_gib*v.storage) AS storage,
   sum(a.storage_gib*v.retained) AS retained
  FROM spans s JOIN activity a ON a.server_id=s.server_id AND a.starts_at<s.end_at
   AND coalesce(a.storage_ends_at,p_as_of)>s.start_at
  CROSS JOIN LATERAL (
   SELECT greatest(0,extract(epoch FROM least(s.end_at,coalesce(a.released_at,p_as_of))-greatest(s.start_at,a.starts_at))) AS compute,
    greatest(0,extract(epoch FROM least(s.end_at,coalesce(a.storage_ends_at,p_as_of))-greatest(s.start_at,a.starts_at))) AS storage,
    CASE WHEN a.released_at IS NOT NULL THEN greatest(0,extract(epoch FROM
     least(s.end_at,coalesce(a.storage_ends_at,p_as_of))-greatest(s.start_at,a.released_at))) ELSE 0 END AS retained
  ) v
  GROUP BY s.id
 ), per_interval AS (
  SELECT i.id,i.start_at,i.end_at,jsonb_object_agg(v.dimension,jsonb_build_object(
   'totalUnitSeconds',trim_scale(v.total)::text,
   'occupiedUnitSeconds',CASE WHEN v.total IS NOT NULL THEN trim_scale(v.occupied)::text END,
   'baselineUnitSeconds',CASE WHEN v.total IS NOT NULL THEN trim_scale(v.baseline)::text END,
   'retainedUnitSeconds',CASE WHEN v.dimension='storageGiB' AND v.total IS NOT NULL THEN trim_scale(coalesce(o.retained,0))::text END,
   'ratePercent',CASE WHEN v.total>0 THEN trim_scale(round(v.occupied*100/v.total,6))::text END
  )) AS capacity
  FROM intervals i LEFT JOIN pool p USING(id) LEFT JOIN occupancy o USING(id)
  CROSS JOIN LATERAL (
   SELECT dimension,total,coalesce(occupied,0)+base AS occupied,base AS baseline FROM (
    SELECT dimension,total,occupied,
     CASE WHEN p_mode IS NULL AND p_end_kind IS NULL AND p_reason IS NULL THEN coalesce(baseline,0) ELSE 0 END AS base
    FROM (VALUES
     ('gpu',p.gpu_total,o.gpu,p.gpu_base),('cpu',p.cpu_total,o.cpu,p.cpu_base),
     ('memoryGiB',p.memory_total,o.memory,p.memory_base),('storageGiB',p.storage_total,o.storage,p.storage_base)
    ) vals(dimension,total,occupied,baseline)
   ) unit
  ) v GROUP BY i.id,i.start_at,i.end_at
 )
 SELECT jsonb_build_object(
  'capacity',(SELECT capacity FROM per_interval WHERE id=0),
  'trends',(SELECT coalesce(jsonb_agg(jsonb_build_object('from',start_at,'to',end_at,'capacity',capacity)
    ORDER BY start_at),'[]'::jsonb) FROM per_interval WHERE id<>0))
$$;

REVOKE ALL ON operations_analytics_publication FROM PUBLIC;
REVOKE ALL ON FUNCTION operations_analytics_lineage(),operations_analytics_publish(),
 operations_analytics_visible(text,text,pg_snapshot,text),operations_analytics_config(pg_snapshot,text),
 operations_analytics_rentals(pg_snapshot,text),operations_analytics_end_kind(timestamptz,text,timestamptz),
 operations_analytics_capacity(timestamptz,timestamptz,timestamptz,text,text,text,text,text,pg_snapshot,text) FROM PUBLIC;


CREATE FUNCTION operations_analytics(p_actor uuid,p_from timestamptz,p_to timestamptz,p_as_of timestamptz,
 p_server text,p_model text,p_mode text,p_end_kind text,p_reason text,p_section text,p_before timestamptz,p_before_id text,
 p_snapshot pg_snapshot DEFAULT NULL,p_lineage text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
 v_now timestamptz:=statement_timestamp();
 v_lineage text:=operations_analytics_lineage();
 v_snapshot pg_snapshot:=coalesce(p_snapshot,pg_current_snapshot());
 v_as_of timestamptz:=coalesce(p_as_of,v_now);
 v_from timestamptz:=coalesce(p_from,v_as_of-interval '168 hours');
 v_to timestamptz:=coalesce(p_to,v_as_of);
 v_end timestamptz:=least(v_to,v_as_of);
 v_coverage timestamptz;
 v_capacity jsonb;
 v_result jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND r.role='admin') THEN
  RAISE EXCEPTION '仅管理员可查看运营数据' USING ERRCODE='42501';
 END IF;
 IF NOT (isfinite(v_from) AND isfinite(v_to) AND isfinite(v_as_of)) OR v_to<=v_from OR v_as_of>v_now
  OR p_mode NOT IN ('hour','day','none') OR p_end_kind NOT IN ('normal','emergency','active')
  OR p_reason NOT IN ('shutdown','terminate','balance_insufficient','expired','idle_reclaimed','emergency')
  OR p_section NOT IN ('rentals','ledger','users')
  OR (p_before IS NULL)<>(p_before_id IS NULL)
  OR p_snapshot IS NOT NULL AND (p_lineage IS DISTINCT FROM v_lineage OR p_as_of IS NULL)
  OR p_before IS NOT NULL AND p_snapshot IS NULL THEN
  RAISE EXCEPTION '报表时间、筛选或游标无效' USING ERRCODE='22023';
 END IF;
 SELECT applied_at INTO v_coverage FROM schema_migrations WHERE name='013_rental_purchase.sql';
 v_capacity:=operations_analytics_capacity(v_from,v_end,v_as_of,p_server,p_model,p_mode,p_end_kind,p_reason,v_snapshot,v_lineage);

 WITH rental_snapshot AS (
  SELECT r.*,operations_analytics_end_kind(r.released_at,r.end_reason,v_as_of) AS end_kind,
    CASE WHEN r.released_at<v_as_of THEN r.ended_at END AS effective_end
  FROM operations_analytics_rentals(v_snapshot,v_lineage) r
  WHERE r.starts_at<v_as_of AND (p_server IS NULL OR r.server_id=p_server)
   AND (p_model IS NULL OR r.model=p_model) AND (p_mode IS NULL OR r.rental_mode=p_mode)
 ), scope AS MATERIALIZED (
  SELECT * FROM rental_snapshot
  WHERE (p_end_kind IS NULL OR end_kind=p_end_kind)
   AND (p_reason IS NULL OR end_reason=p_reason AND effective_end IS NOT NULL)
 ), activity AS MATERIALIZED (
  SELECT s.*,s.starts_at>=v_from AND s.starts_at<v_end AS start_in_range,
   coalesce(s.effective_end>=v_from AND s.effective_end<v_end,false) AS end_in_range,
   greatest(0,extract(epoch FROM least(v_end,coalesce(s.effective_end,v_end))-greatest(v_from,s.starts_at))) AS duration
  FROM scope s WHERE v_end>v_from AND s.starts_at<v_end AND (s.effective_end IS NULL OR s.effective_end>=v_from)
 ), ledger AS (
  SELECT t.id::text AS id,t.kind,coalesce(o.kind,t.kind) AS source_kind,t.occurred_at,
   COALESCE(t.rental_id,o.rental_id) AS order_id,coalesce(t.image_billing_period_id,o.image_billing_period_id) AS image_period_id,
   t.original_transaction_id,t.target_user_id AS user_id,-e.amount_minor::numeric AS wallet_minor,
   CASE WHEN coalesce(o.kind,t.kind) IN ('rental_charge','image_charge') THEN -e.amount_minor::numeric ELSE 0 END AS revenue_minor
  FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
  LEFT JOIN wallet_transactions o ON o.id=t.original_transaction_id
  WHERE t.occurred_at>=v_from AND t.occurred_at<v_end
   AND coalesce(o.kind,t.kind) IN ('rental_charge','daily_prepay','daily_refund','image_charge')
   AND operations_analytics_visible('wallet_transactions',t.id::text,v_snapshot,v_lineage)
 ), financial AS MATERIALIZED (
  SELECT l.*,s.server_id,s.model,
   COALESCE(s.rental_mode,'image') AS mode,
   CASE WHEN l.kind='daily_refund' THEN coalesce(x.future_refund_minor,-l.wallet_minor) ELSE 0 END AS deferred_refund_minor,
   (x.rental_id IS NOT NULL) AS emergency_refund
  FROM ledger l LEFT JOIN scope s ON s.id=l.order_id
  LEFT JOIN rental_emergency_actions x ON x.rental_id=l.order_id
  WHERE s.id IS NOT NULL OR (l.image_period_id IS NOT NULL AND p_server IS NULL AND p_model IS NULL
    AND p_mode IS NULL AND p_end_kind IS NULL AND p_reason IS NULL)
  UNION ALL
  SELECT d.rental_id::text||':'||d.day_index,'day_recognition','day_recognition',d.occurred_at,d.rental_id,NULL,NULL,
   s.user_id,0,d.amount_minor,s.server_id,s.model,s.rental_mode,0,false
  FROM rental_day_recognition_entries d JOIN scope s ON s.id=d.rental_id
  WHERE d.account='revenue' AND d.occurred_at>=v_from AND d.occurred_at<v_end
   AND operations_analytics_visible('rental_day_recognition_entries',d.rental_id::text||':'||d.day_index||':'||d.account,v_snapshot,v_lineage)
  UNION ALL
  SELECT x.id::text,'emergency_revenue_adjustment','emergency_revenue_adjustment',x.occurred_at,x.rental_id,NULL,NULL,
   s.user_id,0,-x.revenue_refund_minor,s.server_id,s.model,s.rental_mode,0,true
  FROM rental_emergency_actions x JOIN scope s ON s.id=x.rental_id
  WHERE x.revenue_refund_minor>0 AND x.occurred_at>=v_from AND x.occurred_at<v_end
   AND operations_analytics_visible('rental_emergency_actions',x.id::text,v_snapshot,v_lineage)
 ), categorized AS (
  SELECT group_name,key,
   count(*) FILTER(WHERE start_in_range) AS starts,
   count(*) FILTER(WHERE end_in_range AND end_kind='normal') AS normal_ends,
   count(*) FILTER(WHERE end_in_range AND end_kind='emergency') AS emergency_ends,
   coalesce(sum(duration),0) AS duration,coalesce(sum(revenue_minor),0) AS revenue,
   coalesce(sum(wallet_minor),0) AS spend
  FROM (
   SELECT g.group_name,g.key,a.start_in_range,a.end_in_range,a.end_kind,a.duration,0 AS revenue_minor,0 AS wallet_minor
   FROM activity a CROSS JOIN LATERAL (VALUES('model',a.model),('mode',a.rental_mode)) g(group_name,key)
   UNION ALL
   SELECT g.group_name,g.key,false,false,NULL,0,f.revenue_minor,f.wallet_minor
   FROM financial f CROSS JOIN LATERAL (VALUES('model',f.model),('mode',f.mode)) g(group_name,key)
   WHERE g.group_name<>'model' OR f.mode<>'image'
  ) grouped GROUP BY group_name,key
 ), totals AS (
  SELECT count(*) FILTER(WHERE start_in_range) AS starts,
   count(*) FILTER(WHERE end_in_range AND end_kind='normal') AS normal_ends,
   count(*) FILTER(WHERE end_in_range AND end_kind='emergency') AS emergency_ends,
   coalesce(sum(duration),0) AS duration
  FROM activity
 ), money AS (
  SELECT coalesce(sum(revenue_minor),0) AS revenue,coalesce(sum(wallet_minor),0) AS spend,
   coalesce(sum(revenue_minor) FILTER(WHERE kind='rental_charge' AND mode='hour'),0) AS hours,
   coalesce(sum(revenue_minor) FILTER(WHERE kind='rental_charge' AND mode='none'),0) AS cardless,
   coalesce(sum(revenue_minor) FILTER(WHERE kind='image_charge'),0) AS images,
   coalesce(sum(revenue_minor) FILTER(WHERE kind='day_recognition'),0) AS day_recognized,
   coalesce(-sum(revenue_minor) FILTER(WHERE kind='emergency_revenue_adjustment'),0) AS day_adjustment,
   coalesce(sum(deferred_refund_minor) FILTER(WHERE emergency_refund),0) AS future_refunds,
   coalesce(sum(deferred_refund_minor) FILTER(WHERE NOT emergency_refund),0) AS normal_refunds,
   coalesce(sum(wallet_minor) FILTER(WHERE kind='daily_prepay'),0) AS prepay,
   coalesce(sum(revenue_minor) FILTER(WHERE kind='reversal'),0) AS compensation,
   coalesce(sum(wallet_minor) FILTER(WHERE kind='reversal' AND source_kind IN ('daily_prepay','daily_refund')),0) AS deferred_compensation
  FROM financial
 ), detail AS (
  SELECT id::text,starts_at AS cursor_at,jsonb_build_object(
   'id',id,'userId',user_id,'instanceId',instance_id,'serverId',server_id,'gpuModel',model,'mode',rental_mode,
   'startsAt',starts_at,'endedAt',effective_end,'releasedAt',CASE WHEN effective_end IS NOT NULL THEN released_at END,
   'releaseAuditId',CASE WHEN effective_end IS NOT NULL THEN release_audit_id END,
   'endKind',end_kind,'endReason',CASE WHEN effective_end IS NOT NULL THEN end_reason END,
   'durationSeconds',trim_scale(duration)::text,'gpu',gpu,'cpu',cpu,'memoryGiB',memory_gib,'storageGiB',storage_gib)
  AS item FROM activity WHERE p_section='rentals'
  UNION ALL
  SELECT f.id,f.occurred_at,jsonb_build_object(
   'id',f.id,'kind',f.kind,'sourceKind',f.source_kind,'occurredAt',f.occurred_at,'userId',f.user_id,
   'serverId',f.server_id,'gpuModel',f.model,'mode',f.mode,'orderId',f.order_id,
   'imagePeriodId',f.image_period_id::text,'originalTransactionId',f.original_transaction_id,
   'walletSpendMinor',f.wallet_minor::text,'revenueMinor',f.revenue_minor::text)
  FROM financial f WHERE p_section='ledger'
  UNION ALL
  SELECT f.user_id::text,v_as_of,jsonb_build_object('id',f.user_id,'userId',f.user_id,'userEmail',u.email,
   'netSpendMinor',sum(f.wallet_minor)::text,'revenueMinor',sum(f.revenue_minor)::text)
  FROM financial f JOIN auth_users u ON u.id=f.user_id WHERE p_section='users' GROUP BY f.user_id,u.email
 ), page AS (
  SELECT * FROM detail
  WHERE p_before IS NULL OR (cursor_at,id)<(p_before,p_before_id)
  ORDER BY cursor_at DESC,id DESC LIMIT 51
 ), config_period AS (
  SELECT c.* FROM operations_analytics_config(v_snapshot,v_lineage) c
  WHERE (p_server IS NULL OR c.server_id=p_server) AND (p_model IS NULL OR c.model=p_model)
   AND c.since<v_end AND (c.until IS NULL OR c.until>v_from)
 ), coverage AS (
  SELECT v_coverage IS NULL OR v_from<v_coverage
    OR EXISTS(SELECT 1 FROM config_period c WHERE NOT c.known)
    OR EXISTS(SELECT 1 FROM scope s WHERE (s.gpu IS NULL OR s.missing_end_evidence)
     AND (s.ended_at IS NULL OR s.ended_at>=v_from)) AS partial,
   (v_capacity#>>'{capacity,gpu,totalUnitSeconds}' IS NOT NULL
    OR EXISTS(SELECT 1 FROM activity) OR EXISTS(SELECT 1 FROM financial)) AS has_data
 )
 SELECT jsonb_build_object(
  '_snapshot',v_snapshot::text,'_lineage',v_lineage,
  'range',jsonb_build_object('from',v_from,'to',v_to,'effectiveTo',v_end,'asOf',v_as_of),
  'choices',jsonb_build_object(
   'servers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) ORDER BY c.display_order),'[]'::jsonb) FROM server_capacity c),
   'gpuModels',(SELECT coalesce(jsonb_agg(x.model ORDER BY x.model),'[]'::jsonb) FROM (
     SELECT DISTINCT c.model FROM operations_analytics_config(v_snapshot,v_lineage) c WHERE c.model IS NOT NULL) x)),
  'coverage',jsonb_build_object('from',v_coverage,'partial',coverage.partial,'hasData',coverage.has_data,
   'status',CASE WHEN NOT coverage.has_data THEN 'no-data' WHEN coverage.partial THEN 'partial' ELSE 'complete' END),
  'summary',jsonb_build_object('rentalCount',totals.starts,'durationSeconds',trim_scale(totals.duration)::text,
   'normalEnds',totals.normal_ends,'emergencyEnds',totals.emergency_ends,
   'revenueMinor',money.revenue::text,'netSpendMinor',money.spend::text),
  'currentGpu',CASE WHEN p_snapshot IS NULL THEN (SELECT jsonb_build_object('total',sum(c.gpu_total),'occupied',sum(c.gpu_occupied))
   FROM server_capacity c WHERE (p_server IS NULL OR c.id=p_server) AND (p_model IS NULL OR c.gpu_model=p_model)) END,
  'attention',CASE WHEN p_snapshot IS NULL THEN jsonb_build_object('pendingQuota',(SELECT count(*) FROM quota_requests WHERE status='pending'),
   'monitorAlerts',(SELECT count(*) FROM monitor_alerts WHERE resolved_at IS NULL),
   'reconciliationHolds',(SELECT count(*) FROM reconciliation_holds)) END,
  'models',(SELECT coalesce(jsonb_agg(jsonb_build_object('gpuModel',key,'rentalCount',starts,'normalEnds',normal_ends,
    'emergencyEnds',emergency_ends,'durationSeconds',trim_scale(duration)::text,'revenueMinor',revenue::text,'netSpendMinor',spend::text)
    ORDER BY key NULLS LAST),'[]'::jsonb) FROM categorized WHERE group_name='model'),
  'modes',(SELECT coalesce(jsonb_agg(jsonb_build_object('mode',key,'rentalCount',starts,'normalEnds',normal_ends,
    'emergencyEnds',emergency_ends,'durationSeconds',trim_scale(duration)::text,'revenueMinor',revenue::text,'netSpendMinor',spend::text)
    ORDER BY key),'[]'::jsonb) FROM categorized WHERE group_name='mode'),
  'endReasons',(SELECT coalesce(jsonb_agg(jsonb_build_object('reason',e.end_reason,'endKind',e.end_kind,'count',e.total)
    ORDER BY e.end_kind,e.end_reason),'[]'::jsonb)
    FROM (SELECT end_reason,end_kind,count(*) AS total FROM activity WHERE end_in_range GROUP BY end_reason,end_kind) e),
  'revenue',jsonb_build_object('hourMinor',money.hours::text,'noneMinor',money.cardless::text,'imageMinor',money.images::text,
   'dayRecognizedMinor',money.day_recognized::text,'emergencyRevenueRefundMinor',money.day_adjustment::text,
   'emergencyFutureRefundMinor',money.future_refunds::text,'normalDeferredRefundMinor',money.normal_refunds::text,
   'dailyPrepayMinor',money.prepay::text,'recognizedCompensationMinor',money.compensation::text,
   'deferredCompensationMinor',money.deferred_compensation::text),
  'detail',jsonb_build_object('section',p_section,'items',(SELECT coalesce(jsonb_agg(p.item||jsonb_build_object(
   'cursorAt',to_char(p.cursor_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   ORDER BY p.cursor_at DESC,p.id DESC),'[]'::jsonb) FROM page p))
 )||v_capacity INTO v_result FROM totals CROSS JOIN money CROSS JOIN coverage;
 RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION operations_analytics(uuid,timestamptz,timestamptz,timestamptz,text,text,text,text,text,text,timestamptz,text,pg_snapshot,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations_analytics(uuid,timestamptz,timestamptz,timestamptz,text,text,text,text,text,text,timestamptz,text,pg_snapshot,text) TO gridline_runtime;
