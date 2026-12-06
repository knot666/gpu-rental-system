-- Simulated observations are immutable evidence. Missing values stay NULL.
CREATE TABLE monitor_samples (
 rental_id uuid NOT NULL REFERENCES hourly_rentals(id), seq bigint NOT NULL CHECK(seq>0),
 sampled_at timestamptz NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 compute_util numeric(5,2) CHECK(compute_util BETWEEN 0 AND 100), compute_active boolean,
 memory_mib bigint CHECK(memory_mib>=0), memory_read_active boolean, memory_write_active boolean,
 util_valid boolean NOT NULL, compute_valid boolean NOT NULL, memory_valid boolean NOT NULL,
 read_valid boolean NOT NULL, write_valid boolean NOT NULL,
 source text NOT NULL DEFAULT 'simulated' CHECK(source='simulated'),
 PRIMARY KEY(rental_id,seq),
 CHECK (util_valid=(compute_util IS NOT NULL) AND compute_valid=(compute_active IS NOT NULL)
  AND memory_valid=(memory_mib IS NOT NULL) AND read_valid=(memory_read_active IS NOT NULL)
  AND write_valid=(memory_write_active IS NOT NULL))
);
CREATE INDEX monitor_samples_time ON monitor_samples(rental_id,sampled_at);
CREATE TABLE monitor_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), reason text NOT NULL,
 detail jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX monitor_events_recent ON monitor_events(rental_id,occurred_at DESC,id DESC);
CREATE TABLE monitor_claims (
 rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), lease_until timestamptz NOT NULL DEFAULT '-infinity',
 attempts bigint NOT NULL DEFAULT 0
);
CREATE TABLE monitor_alerts (
 rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), resolved_at timestamptz,
 attempts bigint NOT NULL DEFAULT 1, phase text NOT NULL CHECK(phase IN ('sampling','reclaim')), detail text NOT NULL
);
-- Validated append-only checkpoint. The original idle start is retained for display;
-- eligibility still rechecks a bounded five-hour suffix of immutable samples.
CREATE TABLE monitor_state (
 rental_id uuid PRIMARY KEY REFERENCES hourly_rentals(id), last_seq bigint, last_at timestamptz,
 idle_since timestamptz, reason text NOT NULL DEFAULT 'no_samples', reset_reason text,
 last_event_at timestamptz
);
CREATE FUNCTION monitor_on_sample() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE state monitor_state; why text; start_at timestamptz; conflicting boolean;
BEGIN
 PERFORM 1 FROM hourly_rentals WHERE id=NEW.rental_id FOR UPDATE;
 INSERT INTO monitor_state(rental_id) VALUES(NEW.rental_id) ON CONFLICT DO NOTHING;
 SELECT * INTO state FROM monitor_state WHERE rental_id=NEW.rental_id FOR UPDATE;
 conflicting:=EXISTS(SELECT 1 FROM monitor_samples x WHERE x.rental_id=NEW.rental_id AND x.seq<>NEW.seq
  AND x.sampled_at=NEW.sampled_at AND (
   (x.util_valid AND NEW.util_valid AND x.compute_util<>NEW.compute_util) OR
   (x.compute_valid AND NEW.compute_valid AND x.compute_active<>NEW.compute_active) OR
   (x.memory_valid AND NEW.memory_valid AND x.memory_mib<>NEW.memory_mib) OR
   (x.read_valid AND NEW.read_valid AND x.memory_read_active<>NEW.memory_read_active) OR
   (x.write_valid AND NEW.write_valid AND x.memory_write_active<>NEW.memory_write_active)));
 start_at:=state.idle_since;
 IF state.last_event_at IS NOT NULL AND (NEW.sampled_at<=state.last_event_at OR NEW.recorded_at<=state.last_event_at) THEN
  why:=state.reason;start_at:=NULL;
 ELSIF conflicting THEN why:='conflict';start_at:=NULL;
 ELSIF NOT (NEW.util_valid AND NEW.compute_valid AND NEW.memory_valid AND NEW.read_valid AND NEW.write_valid) THEN
  why:='invalid_metrics';start_at:=NULL;
 ELSIF state.last_seq IS NOT NULL AND (NEW.seq<=state.last_seq OR NEW.sampled_at<=state.last_at OR
   NEW.sampled_at-state.last_at>interval '2 minutes') THEN
  why:='missing_or_late';start_at:=NULL;
  IF NEW.compute_util=0 AND NOT NEW.compute_active AND NOT NEW.memory_read_active AND NOT NEW.memory_write_active
   AND NEW.seq>state.last_seq AND NEW.sampled_at>state.last_at THEN start_at:=NEW.sampled_at; END IF;
 ELSIF NEW.compute_util>0 OR NEW.compute_active OR NEW.memory_read_active OR NEW.memory_write_active THEN
  why:='activity';start_at:=NULL;
 ELSE why:='idle';start_at:=coalesce(start_at,NEW.sampled_at);
 END IF;
 UPDATE monitor_state SET last_seq=greatest(coalesce(last_seq,0),NEW.seq),last_at=NEW.sampled_at,
  idle_since=start_at,reason=why,
  reset_reason=CASE WHEN why='idle' THEN reset_reason ELSE why END WHERE rental_id=NEW.rental_id;
 RETURN NEW;
END $$;
CREATE TRIGGER monitor_sample_checkpoint AFTER INSERT ON monitor_samples FOR EACH ROW EXECUTE FUNCTION monitor_on_sample();
CREATE FUNCTION monitor_on_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE s monitor_samples; boundary timestamptz; previous_at timestamptz; start_at timestamptz;
 why text; reset_why text; conflicting boolean;
BEGIN
 PERFORM 1 FROM hourly_rentals WHERE id=NEW.rental_id FOR UPDATE;
 INSERT INTO monitor_state(rental_id) VALUES(NEW.rental_id) ON CONFLICT DO NOTHING;
 SELECT greatest(coalesce(last_event_at,'-infinity'::timestamptz),NEW.occurred_at) INTO boundary
  FROM monitor_state WHERE rental_id=NEW.rental_id FOR UPDATE;
 why:=NEW.reason;reset_why:=why;
 -- Event writes are rare. Replaying the suffix here moves the cost off the 30-second poll
 -- and handles a late-arriving event with an earlier occurrence time exactly.
 FOR s IN SELECT * FROM monitor_samples WHERE rental_id=NEW.rental_id
  AND sampled_at>boundary AND recorded_at>boundary ORDER BY seq LOOP
  conflicting:=EXISTS(SELECT 1 FROM monitor_samples x WHERE x.rental_id=NEW.rental_id AND x.seq<>s.seq
   AND x.sampled_at=s.sampled_at AND ((x.util_valid AND s.util_valid AND x.compute_util<>s.compute_util)
   OR (x.compute_valid AND s.compute_valid AND x.compute_active<>s.compute_active)
   OR (x.memory_valid AND s.memory_valid AND x.memory_mib<>s.memory_mib)
   OR (x.read_valid AND s.read_valid AND x.memory_read_active<>s.memory_read_active)
   OR (x.write_valid AND s.write_valid AND x.memory_write_active<>s.memory_write_active)));
  IF conflicting THEN why:='conflict';start_at:=NULL;
  ELSIF NOT (s.util_valid AND s.compute_valid AND s.memory_valid AND s.read_valid AND s.write_valid) THEN
   why:='invalid_metrics';start_at:=NULL;
  ELSIF previous_at IS NOT NULL AND (s.sampled_at<=previous_at OR s.sampled_at-previous_at>interval '2 minutes') THEN
   why:='missing_or_late';start_at:=NULL;
   IF s.compute_util=0 AND NOT s.compute_active AND NOT s.memory_read_active AND NOT s.memory_write_active
    AND s.sampled_at>previous_at THEN start_at:=s.sampled_at; END IF;
  ELSIF s.compute_util>0 OR s.compute_active OR s.memory_read_active OR s.memory_write_active THEN
   why:='activity';start_at:=NULL;
  ELSE why:='idle';start_at:=coalesce(start_at,s.sampled_at);
  END IF;
  IF why<>'idle' THEN reset_why:=why; END IF;
  previous_at:=s.sampled_at;
 END LOOP;
 UPDATE monitor_state SET idle_since=start_at,reason=why,reset_reason=reset_why,last_event_at=boundary
  WHERE rental_id=NEW.rental_id;
 RETURN NEW;
END $$;
CREATE TRIGGER monitor_event_checkpoint AFTER INSERT ON monitor_events FOR EACH ROW EXECUTE FUNCTION monitor_on_event();
CREATE FUNCTION monitor_on_sample_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 DELETE FROM monitor_state WHERE rental_id=OLD.rental_id;
 RETURN OLD;
END $$;
CREATE TRIGGER monitor_sample_deleted AFTER DELETE ON monitor_samples FOR EACH ROW EXECUTE FUNCTION monitor_on_sample_delete();
ALTER TABLE hourly_rentals DROP CONSTRAINT IF EXISTS hourly_rentals_end_reason_check;
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='hourly_rentals'::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%end_reason%' LOOP
  EXECUTE format('ALTER TABLE hourly_rentals DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE hourly_rentals ADD CONSTRAINT hourly_rentals_end_reason_check
 CHECK(end_reason IS NULL OR end_reason IN ('shutdown','terminate','balance_insufficient','expired','idle_reclaimed'));

CREATE FUNCTION monitor_record(p_rental uuid,p_seq bigint,p_at timestamptz,p_util numeric,p_compute boolean,
 p_memory bigint,p_read boolean,p_write boolean,p_util_valid boolean,p_compute_valid boolean,
 p_memory_valid boolean,p_read_valid boolean,p_write_valid boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE last_sample monitor_samples; r hourly_rentals;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 IF NOT FOUND OR r.status='ended' THEN RETURN false; END IF;
 IF p_at<r.starts_at OR p_at>clock_timestamp()+interval '2 minutes' THEN
  INSERT INTO monitor_events(rental_id,reason,detail) VALUES(p_rental,'late_or_out_of_window',jsonb_build_object('seq',p_seq,'sampledAt',p_at));
  RETURN false;
 END IF;
 SELECT * INTO last_sample FROM monitor_samples WHERE rental_id=p_rental ORDER BY seq DESC LIMIT 1;
 IF FOUND AND p_seq<=last_sample.seq THEN
  IF EXISTS(SELECT 1 FROM monitor_samples WHERE rental_id=p_rental AND seq=p_seq AND sampled_at=p_at
   AND compute_util IS NOT DISTINCT FROM p_util AND compute_active IS NOT DISTINCT FROM p_compute
   AND memory_mib IS NOT DISTINCT FROM p_memory AND memory_read_active IS NOT DISTINCT FROM p_read
   AND memory_write_active IS NOT DISTINCT FROM p_write) THEN RETURN true; END IF;
  INSERT INTO monitor_events(rental_id,reason,detail) VALUES(p_rental,'late_or_conflicting_sequence',jsonb_build_object('seq',p_seq,'sampledAt',p_at));
  RETURN false;
 END IF;
 INSERT INTO monitor_samples(rental_id,seq,sampled_at,compute_util,compute_active,memory_mib,memory_read_active,memory_write_active,
  util_valid,compute_valid,memory_valid,read_valid,write_valid)
 VALUES(p_rental,p_seq,p_at,p_util,p_compute,p_memory,p_read,p_write,p_util_valid,p_compute_valid,p_memory_valid,p_read_valid,p_write_valid);
 UPDATE monitor_alerts SET resolved_at=clock_timestamp(),updated_at=clock_timestamp()
  WHERE rental_id=p_rental AND phase='sampling' AND resolved_at IS NULL AND p_at>updated_at;
 RETURN true;
END $$;

CREATE FUNCTION monitor_evidence(p_rental uuid,p_now timestamptz DEFAULT clock_timestamp()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE state monitor_state; s monitor_samples; idle_at timestamptz; latest_at timestamptz;
 reason text:='missing_or_stale'; reset_reason text; seconds numeric:=0;
 cutoff timestamptz; prior_at timestamptz; first_at timestamptz; checked integer:=0;
 suffix_valid boolean:=true; event_at timestamptz;
BEGIN
 SELECT * INTO state FROM monitor_state WHERE rental_id=p_rental;
 IF FOUND THEN
  latest_at:=state.last_at;idle_at:=state.idle_since;reason:=state.reason;reset_reason:=state.reset_reason;
 END IF;
 IF latest_at IS NULL OR latest_at>p_now OR p_now-latest_at>interval '2 minutes' THEN
  idle_at:=NULL;reason:='missing_or_stale';reset_reason:=reason;
 END IF;
 IF idle_at IS NOT NULL THEN seconds:=extract(epoch FROM latest_at-idle_at); END IF;
 -- The checkpoint preserves the exact first idle sample. Revalidate only the bounded
 -- five-hour suffix before a system end; dense or incomplete windows fail closed.
 IF idle_at IS NOT NULL AND seconds>=18000 THEN
  cutoff:=latest_at-interval '5 hours';
  SELECT e.occurred_at INTO event_at FROM monitor_events e WHERE e.rental_id=p_rental
   ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1;
  IF event_at IS NOT NULL AND event_at>=idle_at THEN suffix_valid:=false; END IF;
  FOR s IN SELECT * FROM (SELECT * FROM monitor_samples m WHERE m.rental_id=p_rental
    AND m.sampled_at>=greatest(idle_at,cutoff-interval '2 minutes') AND m.sampled_at<=p_now
    ORDER BY m.seq DESC LIMIT 721) recent ORDER BY recent.seq LOOP
   checked:=checked+1;
   first_at:=coalesce(first_at,s.sampled_at);
   IF NOT (s.util_valid AND s.compute_valid AND s.memory_valid AND s.read_valid AND s.write_valid)
    OR s.compute_util>0 OR s.compute_active OR s.memory_read_active OR s.memory_write_active
    OR (prior_at IS NOT NULL AND (s.sampled_at<=prior_at OR s.sampled_at-prior_at>interval '2 minutes'))
    OR (state.last_event_at IS NOT NULL AND (s.recorded_at<=state.last_event_at OR s.sampled_at<=state.last_event_at))
    OR EXISTS(SELECT 1 FROM monitor_samples x WHERE x.rental_id=p_rental AND x.seq<>s.seq
      AND x.sampled_at=s.sampled_at AND ((x.util_valid AND s.util_valid AND x.compute_util<>s.compute_util)
      OR (x.compute_valid AND s.compute_valid AND x.compute_active<>s.compute_active)
      OR (x.memory_valid AND s.memory_valid AND x.memory_mib<>s.memory_mib)
      OR (x.read_valid AND s.read_valid AND x.memory_read_active<>s.memory_read_active)
      OR (x.write_valid AND s.write_valid AND x.memory_write_active<>s.memory_write_active))) THEN suffix_valid:=false; END IF;
   prior_at:=s.sampled_at;
  END LOOP;
  IF checked=0 OR checked>=721 OR first_at>cutoff OR prior_at<>latest_at OR
   NOT EXISTS(SELECT 1 FROM monitor_samples WHERE rental_id=p_rental AND seq=state.last_seq AND sampled_at=latest_at)
  THEN suffix_valid:=false; END IF;
 END IF;
 RETURN jsonb_build_object('rentalId',p_rental,'source','simulated','reason',reason,'resetReason',reset_reason,'idleSince',idle_at,
  'latestAt',latest_at,'idleSeconds',seconds,'eligible',idle_at IS NOT NULL AND seconds>=18000
  AND latest_at>=idle_at+interval '5 hours' AND latest_at<=p_now AND suffix_valid);
END $$;

CREATE FUNCTION monitor_read(p_user uuid,p_rental uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE result jsonb; mode text; rental_status text; rental_end_reason text;
BEGIN
 SELECT rental_mode,status,end_reason INTO mode,rental_status,rental_end_reason FROM hourly_rentals WHERE id=p_rental AND user_id=p_user;
 IF NOT FOUND THEN RAISE EXCEPTION '订单不存在' USING ERRCODE='P0002'; END IF;
 SELECT jsonb_build_object('mode',mode,'rentalStatus',rental_status,'endReason',rental_end_reason,'evidence',monitor_evidence(p_rental),
  'samples',coalesce(jsonb_agg(jsonb_build_object('seq',seq,'sampledAt',sampled_at,'source',source,
   'computeUtil',compute_util,'computeActive',compute_active,'memoryMiB',memory_mib,'conflict',conflict,
   'memoryReadActive',memory_read_active,'memoryWriteActive',memory_write_active,
   'valid',jsonb_build_object('util',util_valid,'compute',compute_valid,'memory',memory_valid,
    'read',read_valid,'write',write_valid)) ORDER BY seq),'[]'::jsonb)) INTO result
 FROM (SELECT s.*,EXISTS(SELECT 1 FROM monitor_samples x WHERE x.rental_id=s.rental_id AND x.seq<>s.seq
   AND x.sampled_at=s.sampled_at AND ((x.util_valid AND s.util_valid AND x.compute_util<>s.compute_util)
   OR (x.compute_valid AND s.compute_valid AND x.compute_active<>s.compute_active)
   OR (x.memory_valid AND s.memory_valid AND x.memory_mib<>s.memory_mib)
   OR (x.read_valid AND s.read_valid AND x.memory_read_active<>s.memory_read_active)
   OR (x.write_valid AND s.write_valid AND x.memory_write_active<>s.memory_write_active))) AS conflict
   FROM monitor_samples s WHERE s.rental_id=p_rental ORDER BY s.seq DESC LIMIT 360) s;
 RETURN result;
END $$;

CREATE FUNCTION monitor_due_ids(p_limit integer) RETURNS TABLE(id uuid,attempt bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE picked uuid;
BEGIN
 INSERT INTO monitor_claims(rental_id) SELECT r.id FROM hourly_rentals r
  WHERE r.rental_mode='hour' AND r.status='active' AND (monitor_evidence(r.id)->>'eligible')::boolean
  ON CONFLICT DO NOTHING;
 FOR picked IN SELECT c.rental_id FROM monitor_claims c JOIN hourly_rentals r ON r.id=c.rental_id
  WHERE c.lease_until<=clock_timestamp() AND r.rental_mode='hour' AND r.status='active'
   AND (monitor_evidence(r.id)->>'eligible')::boolean
  ORDER BY c.rental_id LIMIT greatest(0,least(p_limit,100)) FOR UPDATE OF c SKIP LOCKED LOOP
  UPDATE monitor_claims SET lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1
   WHERE rental_id=picked RETURNING rental_id,attempts INTO id,attempt;
  RETURN NEXT;
 END LOOP;
END $$;
CREATE FUNCTION monitor_sample_targets(p_limit integer,p_now timestamptz DEFAULT clock_timestamp())
RETURNS TABLE(id uuid,seq bigint,sampled_at timestamptz,run_state text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.id,t.seq,r.starts_at+(t.seq-1)*interval '1 minute',i.run_state
 FROM hourly_rentals r JOIN rental_instances i ON i.id=r.instance_id
 CROSS JOIN LATERAL (SELECT floor(extract(epoch FROM p_now-r.starts_at)/60)::bigint+1 AS seq) t
 LEFT JOIN LATERAL (SELECT s.recorded_at FROM monitor_samples s WHERE s.rental_id=r.id ORDER BY s.seq DESC LIMIT 1) recent ON true
 WHERE r.status='active' AND r.rental_mode IN ('hour','day') AND r.starts_at<=p_now
  AND NOT EXISTS(SELECT 1 FROM monitor_samples s WHERE s.rental_id=r.id AND s.seq=t.seq)
 ORDER BY recent.recorded_at NULLS FIRST,r.id LIMIT greatest(0,least(p_limit,100))
$$;
CREATE FUNCTION monitor_release_claim(p_rental uuid,p_attempt bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE monitor_claims SET lease_until='-infinity' WHERE rental_id=p_rental AND attempts=p_attempt;
 RETURN FOUND;
END $$;
CREATE FUNCTION monitor_process(p_rental uuid,p_attempt bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; evidence jsonb; result jsonb; at timestamptz;
BEGIN
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','missing'); END IF;
 PERFORM rental_lock_existing_quota_account(r.user_id);
 PERFORM 1 FROM server_capacity WHERE id=r.server_id FOR UPDATE;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental FOR UPDATE;
 IF r.rental_mode<>'hour' OR r.status<>'active' OR r.accepted_end_at IS NOT NULL THEN
  RETURN jsonb_build_object('status','skipped'); END IF;
 IF NOT EXISTS(SELECT 1 FROM monitor_claims WHERE rental_id=p_rental AND attempts=p_attempt
  AND lease_until>clock_timestamp()) THEN RETURN jsonb_build_object('status','stale_claim'); END IF;
 evidence:=monitor_evidence(p_rental);at:=clock_timestamp();
 IF NOT (evidence->>'eligible')::boolean THEN RETURN jsonb_build_object('status','insufficient_evidence','evidence',evidence); END IF;
 result:=rental_advance(p_rental,NULL,true);
 IF result->>'status'='ended' THEN
  UPDATE hourly_rentals SET end_reason='idle_reclaimed' WHERE id=p_rental;
  INSERT INTO rental_audit(rental_id,event,occurred_at,detail) VALUES(p_rental,'idle_reclaimed',at,
   jsonb_build_object('source','system','reason','five_hours_valid_idle','evidence',evidence,'result',result));
  UPDATE monitor_alerts SET resolved_at=at,updated_at=at WHERE rental_id=p_rental AND resolved_at IS NULL;
 END IF;
 RETURN result;
END $$;
ALTER TABLE rental_audit DROP CONSTRAINT rental_audit_event_check;
ALTER TABLE rental_audit ADD CONSTRAINT rental_audit_event_check
 CHECK(event IN ('purchase','settle','end','pending','recover','end_request','escalate','runtime_switch','restore','idle_reclaimed'));
CREATE FUNCTION monitor_mark_failure(p_rental uuid,p_attempt bigint,p_detail text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF (p_attempt IS NULL AND EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND status='active'))
  OR EXISTS(SELECT 1 FROM monitor_claims WHERE rental_id=p_rental AND attempts=p_attempt) THEN
  INSERT INTO monitor_events(rental_id,reason,detail) VALUES(p_rental,'worker_error',jsonb_build_object('message',left(p_detail,500)));
  INSERT INTO monitor_alerts(rental_id,phase,detail) VALUES(p_rental,CASE WHEN p_attempt IS NULL THEN 'sampling' ELSE 'reclaim' END,left(p_detail,500))
   ON CONFLICT(rental_id) DO UPDATE SET updated_at=clock_timestamp(),resolved_at=NULL,
    attempts=monitor_alerts.attempts+1,phase=excluded.phase,detail=excluded.detail;
 END IF;
END $$;
CREATE FUNCTION monitor_alert_read(p_actor uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth_users u JOIN auth_user_roles ar ON ar.user_id=u.id
  WHERE u.id=p_actor AND u.disabled_at IS NULL AND ar.role='admin') THEN
  RAISE EXCEPTION '无权查看监测异常' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('rentalId',a.rental_id,'openedAt',a.opened_at,
  'updatedAt',a.updated_at,'resolvedAt',a.resolved_at,'attempts',a.attempts,'phase',a.phase,
  'detail',a.detail,'nextAction','检查监测进程与数据库，恢复后重试；空闲证据从下一有效样本重建',
  'orderStatus',r.status,'lastSampleAt',
  (SELECT max(s.sampled_at) FROM monitor_samples s WHERE s.rental_id=a.rental_id))
  FROM monitor_alerts a JOIN hourly_rentals r ON r.id=a.rental_id
  ORDER BY (a.resolved_at IS NULL) DESC,a.updated_at DESC LIMIT 100;
END $$;
REVOKE ALL ON TABLE monitor_samples,monitor_events,monitor_claims,monitor_alerts,monitor_state FROM PUBLIC;
REVOKE ALL ON FUNCTION monitor_record(uuid,bigint,timestamptz,numeric,boolean,bigint,boolean,boolean,boolean,boolean,boolean,boolean,boolean),
 monitor_evidence(uuid,timestamptz),monitor_read(uuid,uuid),monitor_sample_targets(integer,timestamptz),monitor_due_ids(integer),monitor_release_claim(uuid,bigint),
 monitor_process(uuid,bigint),monitor_mark_failure(uuid,bigint,text),monitor_alert_read(uuid),
 monitor_on_sample(),monitor_on_event(),monitor_on_sample_delete() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitor_read(uuid,uuid),monitor_alert_read(uuid) TO gridline_runtime;
GRANT EXECUTE ON FUNCTION monitor_record(uuid,bigint,timestamptz,numeric,boolean,bigint,boolean,boolean,boolean,boolean,boolean,boolean,boolean),
 monitor_sample_targets(integer,timestamptz),monitor_due_ids(integer),monitor_release_claim(uuid,bigint),monitor_process(uuid,bigint),monitor_mark_failure(uuid,bigint,text)
 TO gridline_rental_worker;
