-- One transactional event per business reminder; delivery is a separate, retryable transaction.
CREATE TABLE notice_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_key text NOT NULL UNIQUE,
 recipient_id uuid NOT NULL REFERENCES auth_users(id), audience text NOT NULL CHECK(audience IN ('student','admin')),
 kind text NOT NULL, object_kind text NOT NULL, object_id text NOT NULL,
 title text NOT NULL, reason text NOT NULL, occurred_at timestamptz NOT NULL,
 target_at timestamptz NOT NULL, available_at timestamptz NOT NULL,
 source text NOT NULL, source_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX notice_events_recipient ON notice_events(recipient_id,occurred_at DESC,id DESC);
CREATE TABLE notice_outbox (
 event_id uuid PRIMARY KEY REFERENCES notice_events(id), state text NOT NULL DEFAULT 'pending'
  CHECK(state IN ('pending','sending','sent','failed')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0), lease_until timestamptz NOT NULL DEFAULT '-infinity',
 last_error text, delivered_at timestamptz, alerted_at timestamptz
);
CREATE INDEX notice_outbox_due ON notice_outbox(lease_until,event_id) WHERE state IN ('pending','sending','failed');
CREATE TABLE notice_inbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL UNIQUE REFERENCES notice_events(id),
 recipient_id uuid NOT NULL REFERENCES auth_users(id), delivered_at timestamptz NOT NULL,
 read_at timestamptz
);
CREATE INDEX notice_inbox_owner ON notice_inbox(recipient_id,delivered_at DESC,id DESC);
CREATE TABLE notice_delivery_attempts (
 event_id uuid NOT NULL REFERENCES notice_events(id), attempt integer NOT NULL,
 state text NOT NULL CHECK(state IN ('sending','sent','failed','expired')),
 started_at timestamptz NOT NULL, finished_at timestamptz, error text,
 PRIMARY KEY(event_id,attempt)
);

CREATE FUNCTION notice_enqueue(p_recipient uuid,p_audience text,p_kind text,p_object_kind text,p_object_id text,
 p_title text,p_reason text,p_occurred timestamptz,p_target timestamptz,p_available timestamptz,
 p_source text,p_source_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE eid uuid;
BEGIN
 IF p_recipient IS NULL OR p_target IS NULL OR p_occurred IS NULL OR p_available IS NULL OR
  p_audience NOT IN ('student','admin') OR length(p_object_id)=0 THEN
  RAISE EXCEPTION '通知事件无效' USING ERRCODE='22023'; END IF;
 INSERT INTO notice_events(business_key,recipient_id,audience,kind,object_kind,object_id,title,reason,
  occurred_at,target_at,available_at,source,source_id)
 VALUES(concat_ws(':',p_recipient,p_kind,p_object_kind,p_object_id,to_char(p_target AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US')),
  p_recipient,p_audience,p_kind,p_object_kind,p_object_id,p_title,p_reason,p_occurred,p_target,p_available,p_source,p_source_id)
 ON CONFLICT(business_key) DO NOTHING RETURNING id INTO eid;
 IF eid IS NOT NULL THEN INSERT INTO notice_outbox(event_id) VALUES(eid); END IF;
END $$;

CREATE FUNCTION notice_catalog_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM notice_enqueue(NEW.user_id,'student','price_change','server',NEW.server_id,NEW.title,NEW.content,
  NEW.created_at,NEW.effective_at,NEW.created_at,'catalog',NEW.id::text);
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_catalog AFTER INSERT ON catalog_notices FOR EACH ROW EXECUTE FUNCTION notice_catalog_source();

CREATE FUNCTION notice_quota_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE expiry timestamptz;
BEGIN
 SELECT g.expires_at INTO expiry FROM quota_grants g WHERE g.request_id=NEW.request_id;
 PERFORM notice_enqueue(NEW.user_id,'student',CASE WHEN NEW.event='expiring' THEN 'quota_expiring' ELSE 'quota_'||NEW.event END,
  'quota',NEW.request_id::text,'临时配额'||CASE NEW.event WHEN 'approved' THEN '已批准' WHEN 'rejected' THEN '未批准' ELSE '即将失效' END,
  CASE NEW.event WHEN 'expiring' THEN '批准的临时增额即将到期' ELSE '配额申请已有决定' END,
  NEW.available_at,coalesce(expiry,NEW.available_at),NEW.available_at,'quota',NEW.id::text);
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_quota AFTER INSERT ON quota_outbox FOR EACH ROW EXECUTE FUNCTION notice_quota_source();

CREATE FUNCTION notice_retention_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 PERFORM notice_enqueue(NEW.user_id,'student','retention_'||NEW.hours_before,'instance',NEW.instance_id::text,
  '保留数据即将清理','保留截止前 '||NEW.hours_before||' 小时提醒',NEW.created_at,NEW.retained_until,
  NEW.created_at,'retention',NEW.id::text);
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_retention AFTER INSERT ON retention_notices FOR EACH ROW EXECUTE FUNCTION notice_retention_source();

CREATE FUNCTION notice_rental_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; k text; t timestamptz; a timestamptz; label text;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=NEW.rental_id;
 -- Audits are appended after wallet reservations and rental state commit together.
 IF NEW.event IN ('purchase','settle','recover') AND r.status='active' AND r.rental_mode IN ('hour','none')
  AND r.paid_through>NEW.occurred_at AND r.paid_through<NEW.occurred_at+interval '60 seconds' THEN
  PERFORM notice_enqueue(r.user_id,'student','balance_risk','rental',r.id::text,'模拟余额即将耗尽',
   '当前余额无法保障完整的后续 60 秒，请查看余额与订单',NEW.occurred_at,r.paid_through,
   NEW.occurred_at,'rental_audit',NEW.id::text);
 END IF;
 IF NEW.event='purchase' AND r.rental_mode='day' THEN
  k:='daily_expiring';t:=r.scheduled_end_at;a:=greatest(NEW.occurred_at,t-interval '24 hours');label:='日租即将到期';
 ELSIF NEW.event='idle_reclaimed' THEN
  k:='idle_reclaimed';t:=NEW.occurred_at;a:=t;label:='连续空闲回收';
 ELSIF NEW.event='settle' AND r.rental_mode<>'day' THEN
  k:='hourly_charge';t:=NEW.occurred_at;a:=t;label:='小时费用已结算';
 ELSIF NEW.event='end' AND r.end_reason='balance_insufficient' THEN
  k:='balance_insufficient';t:=coalesce(r.ended_at,NEW.occurred_at);a:=NEW.occurred_at;label:='余额不足，租借已结束';
 ELSIF NEW.event='end' AND r.rental_mode='day' THEN
  k:='daily_ended';t:=coalesce(r.ended_at,NEW.occurred_at);a:=NEW.occurred_at;label:='日租已结束';
 ELSIF NEW.event='pending' THEN
  k:='billing_pending';t:=NEW.occurred_at;a:=t;label:='账务待核';
 ELSE RETURN NEW; END IF;
 PERFORM notice_enqueue(r.user_id,'student',k,'rental',r.id::text,label,
  CASE k WHEN 'daily_expiring' THEN '已购买的连续 24 小时日租块即将结束' WHEN 'idle_reclaimed' THEN '连续五小时有效空闲'
   WHEN 'daily_ended' THEN '日租权益已按准确结束时刻结算' WHEN 'hourly_charge' THEN '按已使用秒数结算费用' WHEN 'balance_insufficient' THEN '模拟余额无法覆盖下一秒费用'
   ELSE '费用或权益暂时无法核对' END,NEW.occurred_at,t,a,'rental_audit',NEW.id::text);
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_rental AFTER INSERT ON rental_audit FOR EACH ROW EXECUTE FUNCTION notice_rental_source();

CREATE FUNCTION notice_cleanup_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owner_id uuid;
BEGIN
 IF NEW.event='cleaned' THEN
  SELECT user_id INTO owner_id FROM rental_instances WHERE id=NEW.instance_id;
  PERFORM notice_enqueue(owner_id,'student','data_cleaned','instance',NEW.instance_id::text,'保留数据已清理',
   NEW.reason,NEW.occurred_at,NEW.retained_until,NEW.occurred_at,'retention_audit',NEW.id::text);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_cleanup AFTER INSERT ON retention_audit FOR EACH ROW EXECUTE FUNCTION notice_cleanup_source();

CREATE FUNCTION notice_admin_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE admin_id uuid; object_id text; event_at timestamptz; kind text; label text; source_id text;
BEGIN
 IF TG_TABLE_NAME='monitor_alerts' THEN
  IF TG_OP='UPDATE' AND NEW.attempts=OLD.attempts THEN RETURN NEW; END IF;
  source_id:=NEW.rental_id::text||':'||NEW.attempts::text;
  object_id:=NEW.rental_id::text;event_at:=NEW.updated_at;kind:='monitor_exception';label:='模拟监测异常';
 ELSIF TG_TABLE_NAME='rental_incident_actions' THEN
  IF NEW.action<>'alert' THEN RETURN NEW; END IF;
  source_id:=NEW.id::text;object_id:=NEW.rental_id::text;event_at:=NEW.occurred_at;kind:='billing_exception';label:='租借账务异常';
 ELSE
  source_id:=NEW.id::text;object_id:=NEW.instance_id::text;event_at:=NEW.occurred_at;kind:='retention_exception';label:='保留清理异常';
 END IF;
 FOR admin_id IN SELECT u.id FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE ar.role='admin' AND u.disabled_at IS NULL LOOP
  PERFORM notice_enqueue(admin_id,'admin',kind,'incident',object_id,label,
   '系统任务需要检查；仅显示异常对象元数据',event_at,event_at,event_at,TG_TABLE_NAME,
   source_id);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER notice_from_monitor_alert AFTER INSERT OR UPDATE ON monitor_alerts FOR EACH ROW EXECUTE FUNCTION notice_admin_source();
CREATE TRIGGER notice_from_billing_incident AFTER INSERT ON rental_incident_actions FOR EACH ROW EXECUTE FUNCTION notice_admin_source();
CREATE TRIGGER notice_from_retention_failure AFTER INSERT ON retention_failures FOR EACH ROW EXECUTE FUNCTION notice_admin_source();

-- Existing source rows are imported with their original business times and unique keys.
INSERT INTO notice_events(business_key,recipient_id,audience,kind,object_kind,object_id,title,reason,occurred_at,target_at,available_at,source,source_id)
SELECT concat_ws(':',n.user_id,'price_change','server',n.server_id,to_char(n.effective_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US')),
 n.user_id,'student','price_change','server',n.server_id,n.title,n.content,n.created_at,n.effective_at,n.created_at,'catalog',n.id::text
FROM catalog_notices n WHERE true ON CONFLICT(business_key) DO NOTHING;
INSERT INTO notice_events(business_key,recipient_id,audience,kind,object_kind,object_id,title,reason,occurred_at,target_at,available_at,source,source_id)
SELECT concat_ws(':',q.user_id,CASE WHEN q.event='expiring' THEN 'quota_expiring' ELSE 'quota_'||q.event END,
 'quota',q.request_id,to_char(coalesce(g.expires_at,q.available_at) AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US')),
 q.user_id,'student',CASE WHEN q.event='expiring' THEN 'quota_expiring' ELSE 'quota_'||q.event END,
 'quota',q.request_id::text,'临时配额'||CASE q.event WHEN 'approved' THEN '已批准' WHEN 'rejected' THEN '未批准' ELSE '即将失效' END,
 CASE q.event WHEN 'expiring' THEN '批准的临时增额即将到期' ELSE '配额申请已有决定' END,
 q.available_at,coalesce(g.expires_at,q.available_at),q.available_at,'quota',q.id::text
FROM quota_outbox q LEFT JOIN quota_grants g ON g.request_id=q.request_id WHERE true ON CONFLICT(business_key) DO NOTHING;
INSERT INTO notice_events(business_key,recipient_id,audience,kind,object_kind,object_id,title,reason,occurred_at,target_at,available_at,source,source_id)
SELECT concat_ws(':',n.user_id,'retention_'||n.hours_before,'instance',n.instance_id,to_char(n.retained_until AT TIME ZONE 'UTC','YYYYMMDDHH24MISS.US')),
 n.user_id,'student','retention_'||n.hours_before,'instance',n.instance_id::text,'保留数据即将清理',
 '保留截止前 '||n.hours_before||' 小时提醒',n.created_at,n.retained_until,n.created_at,'retention',n.id::text
FROM retention_notices n WHERE true ON CONFLICT(business_key) DO NOTHING;
INSERT INTO notice_outbox(event_id) SELECT id FROM notice_events ON CONFLICT DO NOTHING;

-- Preserve reminders for daily rentals purchased before this migration.
DO $$ DECLARE r hourly_rentals; BEGIN
 FOR r IN SELECT * FROM hourly_rentals WHERE rental_mode='day' AND status='active' LOOP
  PERFORM notice_enqueue(r.user_id,'student','daily_expiring','rental',r.id::text,'日租即将到期',
   '已购买的连续 24 小时日租块即将结束',r.starts_at,r.scheduled_end_at,
   greatest(r.starts_at,r.scheduled_end_at-interval '24 hours'),'daily_backfill',r.id::text);
 END LOOP;
END $$;

-- Bring unresolved administrator alerts into the new center during upgrades.
SELECT notice_enqueue(u.id,'admin','monitor_exception','incident',m.rental_id::text,'模拟监测异常',
 '系统任务需要检查；仅显示异常对象元数据',m.updated_at,m.updated_at,m.updated_at,
 'monitor_alerts',m.rental_id::text||':'||m.attempts::text)
FROM monitor_alerts m CROSS JOIN auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
WHERE m.resolved_at IS NULL AND ar.role='admin' AND u.disabled_at IS NULL;
SELECT notice_enqueue(u.id,'admin','billing_exception','incident',a.rental_id::text,'租借账务异常',
 '系统任务需要检查；仅显示异常对象元数据',a.occurred_at,a.occurred_at,a.occurred_at,
 'rental_incident_actions',a.id::text)
FROM rental_incident_actions a JOIN hourly_rentals r ON r.id=a.rental_id
CROSS JOIN auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
WHERE a.action='alert' AND r.status='billing_pending' AND ar.role='admin' AND u.disabled_at IS NULL;
SELECT notice_enqueue(u.id,'admin','retention_exception','incident',f.instance_id::text,'保留清理异常',
 '系统任务需要检查；仅显示异常对象元数据',f.occurred_at,f.occurred_at,f.occurred_at,
 'retention_failures',f.id::text)
FROM retention_failures f JOIN rental_instances ri ON ri.id=f.instance_id
CROSS JOIN auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
WHERE ri.data_state='retained' AND ar.role='admin' AND u.disabled_at IS NULL;

CREATE FUNCTION notice_claim(p_limit integer) RETURNS TABLE(event_id uuid,attempt integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION '领取数量无效' USING ERRCODE='22023'; END IF;
 RETURN QUERY WITH picked AS (
  SELECT o.event_id,o.attempts,o.state FROM notice_outbox o JOIN notice_events e ON e.id=o.event_id
  WHERE o.state IN ('pending','failed','sending') AND o.lease_until<=clock_timestamp() AND e.available_at<=clock_timestamp()
  ORDER BY e.available_at,o.event_id LIMIT p_limit FOR UPDATE OF o SKIP LOCKED
 ), expired AS (
  UPDATE notice_delivery_attempts a SET state='expired',finished_at=clock_timestamp(),error='投递租约超时，重新领取'
  FROM picked WHERE a.event_id=picked.event_id AND a.attempt=picked.attempts AND picked.state='sending'
  RETURNING a.event_id
 ), claimed AS (
  UPDATE notice_outbox o SET state='sending',attempts=o.attempts+1,
   lease_until=clock_timestamp()+interval '30 seconds',
   alerted_at=CASE WHEN picked.state='sending' THEN clock_timestamp() ELSE o.alerted_at END,
   last_error=CASE WHEN picked.state='sending' THEN '投递租约超时，重新领取' ELSE o.last_error END
  FROM picked WHERE o.event_id=picked.event_id RETURNING o.event_id,o.attempts
 ), recorded AS (
  INSERT INTO notice_delivery_attempts(event_id,attempt,state,started_at)
  SELECT claimed.event_id,claimed.attempts,'sending',clock_timestamp() FROM claimed
  RETURNING notice_delivery_attempts.event_id
 ) SELECT claimed.event_id,claimed.attempts FROM claimed;
END $$;
CREATE FUNCTION notice_finish(p_event uuid,p_attempt integer,p_success boolean,p_error text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE e notice_events; changed boolean; at timestamptz:=clock_timestamp();
BEGIN
 IF p_attempt<1 OR p_success IS NULL OR (NOT p_success AND length(btrim(coalesce(p_error,''))) NOT BETWEEN 1 AND 1000)
 THEN RAISE EXCEPTION '投递结果无效' USING ERRCODE='22023'; END IF;
 SELECT * INTO e FROM notice_events WHERE id=p_event;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE notice_outbox SET state=CASE WHEN p_success THEN 'sent' ELSE 'failed' END,
  last_error=CASE WHEN p_success THEN NULL ELSE left(p_error,1000) END,
  alerted_at=CASE WHEN NOT p_success OR p_attempt>=3 THEN at ELSE alerted_at END,
  delivered_at=CASE WHEN p_success THEN at ELSE delivered_at END,
  lease_until=CASE WHEN p_success THEN 'infinity'::timestamptz ELSE at+interval '30 seconds' END
 WHERE event_id=p_event AND state='sending' AND attempts=p_attempt AND lease_until>at RETURNING true INTO changed;
 IF NOT coalesce(changed,false) THEN RETURN false; END IF;
 UPDATE notice_delivery_attempts SET state=CASE WHEN p_success THEN 'sent' ELSE 'failed' END,
  finished_at=at,error=CASE WHEN p_success THEN NULL ELSE left(p_error,1000) END
 WHERE event_id=p_event AND attempt=p_attempt;
 IF p_success THEN
  INSERT INTO notice_inbox(event_id,recipient_id,delivered_at) VALUES(p_event,e.recipient_id,at)
   ON CONFLICT(event_id) DO NOTHING;
 END IF;
 RETURN true;
END $$;
CREATE FUNCTION notice_read(p_actor uuid,p_audience text,p_id uuid DEFAULT NULL,p_after uuid DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role=p_audience) THEN
  RAISE EXCEPTION '通知无权限' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('id',i.id,'kind',e.kind,'objectKind',e.object_kind,'objectId',e.object_id,
  'title',e.title,'reason',e.reason,'occurredAt',e.occurred_at,'targetAt',e.target_at,
  'deliveredAt',i.delivered_at,'readAt',i.read_at,
  'incidentState',CASE WHEN e.audience='admin' THEN CASE
    WHEN e.kind='monitor_exception' THEN CASE WHEN EXISTS(SELECT 1 FROM monitor_alerts m
     WHERE m.rental_id=e.object_id::uuid AND m.resolved_at IS NULL) THEN 'open' ELSE 'resolved' END
    WHEN e.kind='billing_exception' THEN CASE WHEN EXISTS(SELECT 1 FROM hourly_rentals r
     WHERE r.id=e.object_id::uuid AND r.status='billing_pending') THEN 'open' ELSE 'resolved' END
    WHEN e.kind='retention_exception' THEN CASE WHEN EXISTS(SELECT 1 FROM rental_instances ri
     WHERE ri.id=e.object_id::uuid AND ri.data_state='retained') THEN 'open' ELSE 'resolved' END
   END ELSE NULL END,
  'action',
   CASE WHEN e.audience='admin' THEN 'view'
    WHEN e.object_kind='server' THEN 'view'
    WHEN e.object_kind='quota' THEN CASE WHEN EXISTS(SELECT 1 FROM quota_grants g
      WHERE g.request_id=e.object_id::uuid AND g.replaced_at IS NULL AND g.expires_at>clock_timestamp()) THEN 'view_quota' ELSE 'view' END
    WHEN e.object_kind='rental' THEN CASE WHEN EXISTS(SELECT 1 FROM hourly_rentals r
      WHERE r.id=e.object_id::uuid AND r.user_id=p_actor AND r.status='active'
       AND (e.kind<>'daily_expiring' OR (r.scheduled_end_at>clock_timestamp() AND r.scheduled_end_at=e.target_at)))
      THEN 'view_rental' ELSE 'view' END
    WHEN e.object_kind='instance' THEN CASE WHEN EXISTS(SELECT 1 FROM rental_instances ri
      WHERE ri.id=e.object_id::uuid AND ri.user_id=p_actor AND ri.data_state='retained'
       AND ri.retained_until>clock_timestamp() AND ri.retained_until=e.target_at) THEN 'restore_or_delete' ELSE 'view' END
    ELSE 'view' END)
 FROM notice_inbox i JOIN notice_events e ON e.id=i.event_id
 WHERE i.recipient_id=p_actor AND e.audience=p_audience AND (p_id IS NULL OR i.id=p_id)
  AND (p_after IS NULL OR (i.delivered_at,i.id)<(
   SELECT cursor_row.delivered_at,cursor_row.id FROM notice_inbox cursor_row
    JOIN notice_events cursor_event ON cursor_event.id=cursor_row.event_id
   WHERE cursor_row.id=p_after AND cursor_row.recipient_id=p_actor AND cursor_event.audience=p_audience))
  AND (e.object_kind NOT IN ('rental','instance') OR
   (e.object_kind='rental' AND EXISTS(SELECT 1 FROM hourly_rentals r WHERE r.id=e.object_id::uuid AND r.user_id=p_actor)) OR
   (e.object_kind='instance' AND EXISTS(SELECT 1 FROM rental_instances ri WHERE ri.id=e.object_id::uuid AND ri.user_id=p_actor)))
 ORDER BY i.delivered_at DESC,i.id DESC LIMIT 100;
END $$;
CREATE FUNCTION notice_mark_read(p_actor uuid,p_audience text,p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE changed boolean;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM notice_read(p_actor,p_audience,p_id)) THEN RETURN false; END IF;
 UPDATE notice_inbox SET read_at=coalesce(read_at,clock_timestamp()) WHERE id=p_id AND recipient_id=p_actor
  RETURNING true INTO changed;
 RETURN coalesce(changed,false);
END $$;
CREATE FUNCTION notice_failures_read(p_actor uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN
  RAISE EXCEPTION '无管理员权限' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('eventId',e.id,'kind',e.kind,'objectKind',e.object_kind,
  'objectId',e.object_id,'state',o.state,'attempts',o.attempts,'lastError',o.last_error,
  'leaseUntil',o.lease_until,'alertedAt',o.alerted_at,
  'history',coalesce((SELECT jsonb_agg(jsonb_build_object('attempt',a.attempt,'state',a.state,
    'startedAt',a.started_at,'finishedAt',a.finished_at,'error',a.error) ORDER BY a.attempt)
    FROM notice_delivery_attempts a WHERE a.event_id=o.event_id AND a.state IN ('expired','failed')),'[]'::jsonb))
 FROM notice_outbox o JOIN notice_events e ON e.id=o.event_id
 WHERE o.state='failed' OR (o.state='sending' AND o.lease_until<=clock_timestamp()) OR o.alerted_at IS NOT NULL
 ORDER BY o.alerted_at DESC NULLS LAST,e.id LIMIT 100;
END $$;
REVOKE ALL ON notice_events,notice_outbox,notice_inbox,notice_delivery_attempts FROM PUBLIC;
REVOKE ALL ON FUNCTION notice_enqueue(uuid,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,text,text),
 notice_claim(integer),notice_finish(uuid,integer,boolean,text),notice_read(uuid,text,uuid,uuid),
 notice_mark_read(uuid,text,uuid),notice_failures_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notice_claim(integer),notice_finish(uuid,integer,boolean,text) TO gridline_notice_worker;
GRANT EXECUTE ON FUNCTION notice_read(uuid,text,uuid,uuid),notice_mark_read(uuid,text,uuid),notice_failures_read(uuid) TO gridline_runtime;
