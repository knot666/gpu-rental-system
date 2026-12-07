-- Story 9.1: owner-scoped, read-only historical billing evidence.
CREATE FUNCTION billing_orders(p_user uuid,p_mode text,p_status text,p_from timestamptz,p_to timestamptz,
 p_before timestamptz,p_before_id text) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 WITH orders AS (
 SELECT r.id::text AS id,r.rental_mode AS mode,r.status,r.starts_at,r.ended_at,r.server_id,
  r.instance_id::text AS object_id,r.posted_minor::text AS charged_minor,coalesce(r.prepaid_minor,0)::text AS prepaid_minor,
  r.gpu,r.cpu,r.memory_gib,r.storage_gib
 FROM hourly_rentals r WHERE r.user_id=p_user
 UNION ALL
 SELECT 'image-'||p.id,'image',CASE WHEN p.frozen THEN 'frozen' ELSE 'settled' END,p.starts_at,p.ends_at,NULL,
  p.id::text,p.charged_minor::text,'0',NULL,NULL,NULL,p.used_gib FROM image_billing_periods p WHERE p.user_id=p_user
 )
 SELECT jsonb_build_object('id',id,'mode',mode,'status',status,'startsAt',starts_at,'endsAt',ended_at,
  'serverId',server_id,'objectId',object_id,'chargedMinor',charged_minor,'prepaidMinor',prepaid_minor,
  'gpu',gpu,'cpu',cpu,'memoryGiB',memory_gib,'storageGiB',storage_gib,
  'cursorAt',to_char(starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
 FROM orders WHERE (p_mode IS NULL OR mode=p_mode) AND (p_status IS NULL OR status=p_status)
  AND (p_from IS NULL OR starts_at>=p_from) AND (p_to IS NULL OR starts_at<p_to)
  AND (p_before IS NULL OR (starts_at,id)<(p_before,p_before_id))
 ORDER BY starts_at DESC,id DESC LIMIT 51
$$;

CREATE FUNCTION billing_detail(p_user uuid,p_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE r hourly_rentals; img image_billing_periods; result jsonb; transactions jsonb; segments jsonb;
BEGIN
 IF p_id LIKE 'image-%' THEN
  SELECT * INTO img FROM image_billing_periods WHERE id=substring(p_id FROM 7)::bigint AND user_id=p_user;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,'amountMinor',e.amount_minor::text,
   'occurredAt',t.occurred_at,'reason',t.reason,'originalTransactionId',t.original_transaction_id) ORDER BY t.occurred_at,t.id),'[]')
   INTO transactions FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
   WHERE t.image_billing_period_id=img.id AND t.target_user_id=p_user;
  RETURN jsonb_build_object('id',p_id,'mode','image','status',CASE WHEN img.frozen THEN 'frozen' ELSE 'settled' END,
   'startsAt',img.starts_at,'endsAt',img.ends_at,'usedGiB',img.used_gib,'rateMinorPerGiBHour',img.rate_minor_per_gib_hour::text,
   'policyEffectiveAt',(SELECT effective_at FROM image_billing_policy WHERE singleton),
   'seconds',extract(epoch FROM img.ends_at-img.starts_at)::text,'carryBeforeMinor',img.carry_before::text,
   'carryAfterMinor',img.carry_after::text,'waivedMinor',img.waived_units::text,'chargedMinor',img.charged_minor::text,
   'exactPeriodMinor',(img.used_gib*img.rate_minor_per_gib_hour*extract(epoch FROM img.ends_at-img.starts_at)/3600)::text,
   'transactions',transactions,'rounding','镜像累计向下取整，余数结转；冻结豁免另列');
 END IF;
 SELECT * INTO r FROM hourly_rentals WHERE id=p_id::uuid AND user_id=p_user;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',t.id,'kind',t.kind,'amountMinor',e.amount_minor::text,
  'occurredAt',t.occurred_at,'reason',t.reason,'originalTransactionId',t.original_transaction_id,
  'relatedPrepayId',(SELECT o.id FROM wallet_transactions o WHERE t.kind='daily_refund' AND o.kind='daily_prepay'
    AND o.rental_id=t.rental_id AND o.target_user_id=p_user)) ORDER BY t.occurred_at,t.id),'[]')
 INTO transactions FROM wallet_transactions t JOIN wallet_entries e ON e.transaction_id=t.id AND e.side='wallet'
 WHERE t.target_user_id=p_user AND (t.rental_id=r.id OR t.original_transaction_id IN
  (SELECT id FROM wallet_transactions WHERE rental_id=r.id AND target_user_id=p_user));
 WITH prices AS (
  SELECT p.*,lead(p.effective_at) OVER(ORDER BY p.effective_at,p.id) AS next_at
  FROM catalog_price_versions p WHERE p.server_id=r.server_id
 ), spans AS (
 SELECT p.*,greatest(r.starts_at,p.effective_at) AS start_at,
  least(r.accounted_through,coalesce(p.next_at,r.accounted_through)) AS end_at,
  (p.gpu_hourly*r.gpu+p.cpu_hourly*r.cpu+p.memory_gib_hourly*r.memory_gib+p.storage_gib_hourly*r.storage_gib) AS hourly
 FROM prices p
 ), costs AS (
 SELECT s.*,coalesce((SELECT sum(extract(epoch FROM least(s.end_at,w.ends_at)-greatest(s.start_at,w.starts_at)))
  FROM rental_waived_periods w WHERE w.rental_id=r.id AND w.ends_at>s.start_at AND w.starts_at<s.end_at),0) AS waived
 FROM spans s WHERE end_at>start_at
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('priceVersionId',id::text,'startsAt',start_at,'endsAt',end_at,
  'seconds',extract(epoch FROM end_at-start_at)::text,'waivedSeconds',waived::text,'hourlyPrice',hourly::text,
  'gpuHourly',gpu_hourly::text,'cpuHourly',cpu_hourly::text,'memoryGiBHourly',memory_gib_hourly::text,
  'storageGiBHourly',storage_gib_hourly::text,'exactMinor',((extract(epoch FROM end_at-start_at)-waived)*hourly*100/3600)::text)
  ORDER BY start_at,id),'[]') INTO segments FROM costs;
 result:=jsonb_build_object('id',r.id,'mode',r.rental_mode,'status',r.status,'serverId',r.server_id,'instanceId',r.instance_id,
  'startsAt',r.starts_at,'endsAt',r.ended_at,'scheduledEndAt',r.scheduled_end_at,'accountedThrough',r.accounted_through,
  'paidThrough',r.paid_through,'endReason',r.end_reason,'initialPriceVersionId',r.initial_price_version_id::text,
  'gpu',r.gpu,'cpu',r.cpu,'memoryGiB',r.memory_gib,'storageGiB',r.storage_gib,
  'chargedMinor',r.posted_minor::text,'prepaidMinor',coalesce(r.prepaid_minor,0)::text,
  'refundedMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM wallet_transactions WHERE rental_id=r.id AND kind='daily_refund'),
  'reservedMinor',(SELECT coalesce(sum(amount_minor),0)::text FROM rental_reservations WHERE rental_id=r.id),
  'exactMinor',CASE WHEN r.rental_mode='day' THEN r.exact_cost_minor::text ELSE (r.cost_units/360000000000)::text END,
  'costUnits',r.cost_units::text,'costUnitDivisor','360000000000',
  'transactions',transactions,'priceSegments',CASE WHEN r.rental_mode='day' THEN '[]'::jsonb ELSE segments END,
  'rounding',CASE WHEN r.rental_mode='day' THEN '成交日价冻结；累计日费按 HALF_UP 舍入，单块金额为相邻累计金额之差；预扣、确认费用及退款分别记录' ELSE '周期累计向下取整；订单终结对累计费用 HALF_UP 一次' END);
 RETURN result||jsonb_build_object('dayBlocks',(SELECT coalesce(jsonb_agg(jsonb_build_object('index',b.day_index,
  'startsAt',b.starts_at,'endsAt',b.ends_at,'priceVersionId',b.price_version_id::text,'dailyPrice',b.daily_price::text,
  'amountMinor',b.amount_minor::text,'gpuDaily',p.gpu_daily::text,'cpuHourly',p.cpu_hourly::text,
  'memoryGiBHourly',p.memory_gib_hourly::text,'storageGiBHourly',p.storage_gib_hourly::text) ORDER BY b.day_index),'[]')
   FROM rental_day_blocks b JOIN catalog_price_versions p ON p.id=b.price_version_id WHERE b.rental_id=r.id),
  'reservations',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'occurredAt',e.occurred_at,
   'deltaMinor',e.delta_minor::text,'reason',e.reason) ORDER BY e.occurred_at,e.id),'[]') FROM rental_reservation_events e WHERE e.rental_id=r.id),
  'waivedPeriods',(SELECT coalesce(jsonb_agg(jsonb_build_object('startsAt',w.starts_at,'endsAt',w.ends_at,'reason',w.reason)),'[]')
   FROM rental_waived_periods w WHERE w.rental_id=r.id));
END $$;
REVOKE ALL ON FUNCTION billing_orders(uuid,text,text,timestamptz,timestamptz,timestamptz,text),billing_detail(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_orders(uuid,text,text,timestamptz,timestamptz,timestamptz,text),billing_detail(uuid,text) TO gridline_runtime;
