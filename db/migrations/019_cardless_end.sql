-- Open the shared, idempotent end command for independent cardless rentals.
-- The hour/day paths and the final settlement/retention functions remain shared.
CREATE OR REPLACE FUNCTION rental_end_request(p_actor uuid,p_rental uuid,p_reason text,p_key bytea,p_request bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior rental_end_operations; response jsonb; r hourly_rentals; had_prior boolean;
BEGIN
 IF p_actor IS NULL OR p_reason NOT IN ('shutdown','terminate') OR octet_length(p_key)<>32 OR octet_length(p_request)<>32 THEN
  RAISE EXCEPTION '结束参数无效' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text||':end:'||encode(p_key,'hex'),0));
 SELECT * INTO prior FROM rental_end_operations WHERE user_id=p_actor AND key_hash=p_key;
 had_prior:=FOUND;
 IF FOUND AND (prior.rental_id<>p_rental OR prior.reason<>p_reason OR prior.request_hash<>p_request) THEN
  RAISE EXCEPTION '结束幂等键冲突' USING ERRCODE='23505'; END IF;
 IF had_prior AND EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND rental_mode='none') THEN
  RETURN prior.result||jsonb_build_object('reason',coalesce((SELECT end_reason FROM hourly_rentals WHERE id=p_rental),p_reason));
 END IF;
 IF p_reason='shutdown' AND EXISTS(SELECT 1 FROM hourly_rentals WHERE id=p_rental AND user_id=p_actor AND rental_mode='day') THEN
  RAISE EXCEPTION '日租关机须使用运行态切换' USING ERRCODE='P0003';
 END IF;
 response:=rental_end(p_actor,p_rental);
 SELECT * INTO r FROM hourly_rentals WHERE id=p_rental;
 IF r.rental_mode IN ('hour','none') AND NOT had_prior AND r.end_reason IS DISTINCT FROM 'balance_insufficient' AND
   NOT EXISTS(SELECT 1 FROM rental_end_operations WHERE rental_id=p_rental) THEN
  UPDATE hourly_rentals SET end_reason=p_reason WHERE id=p_rental;
  r.end_reason:=p_reason;
 END IF;
 IF NOT had_prior THEN
  INSERT INTO rental_end_operations(key_hash,request_hash,user_id,rental_id,reason,accepted_at,result)
   VALUES(p_key,p_request,p_actor,p_rental,p_reason,coalesce(r.accepted_end_at,r.ended_at,clock_timestamp()),response);
 END IF;
 RETURN response||jsonb_build_object('reason',coalesce(r.end_reason,p_reason));
END $$;
