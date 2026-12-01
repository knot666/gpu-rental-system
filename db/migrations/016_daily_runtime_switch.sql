-- Story 4.2: 日租期间只改变实例运行态，容量和账务仍由订单持有。
ALTER TABLE rental_instances DROP CONSTRAINT rental_instances_run_state_check;
ALTER TABLE rental_instances ADD CONSTRAINT rental_instances_run_state_check
  CHECK (run_state IN ('gpu_running', 'cpu_running', 'stopped'));

ALTER TABLE rental_audit DROP CONSTRAINT rental_audit_event_check;
ALTER TABLE rental_audit ADD CONSTRAINT rental_audit_event_check
  CHECK (event IN ('purchase', 'settle', 'end', 'pending', 'recover', 'end_request', 'escalate', 'runtime_switch'));

CREATE TABLE rental_runtime_operations (
  user_id uuid NOT NULL REFERENCES auth_users(id),
  key_hash bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  request_hash bytea NOT NULL CHECK (octet_length(request_hash) = 32),
  rental_id uuid NOT NULL REFERENCES hourly_rentals(id),
  result jsonb NOT NULL,
  PRIMARY KEY (user_id, key_hash)
);
CREATE TRIGGER rental_runtime_operations_immutable BEFORE UPDATE OR DELETE ON rental_runtime_operations
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

CREATE FUNCTION rental_switch_runtime(
  p_actor uuid, p_rental uuid, p_state text, p_version bigint, p_key bytea, p_request bytea
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  order_row hourly_rentals;
  instance_row rental_instances;
  prior rental_runtime_operations;
  effective_at timestamptz;
  previous_state text;
  receipt jsonb;
BEGIN
  IF p_actor IS NULL OR p_rental IS NULL OR p_state IS NULL
    OR p_state NOT IN ('gpu_running', 'cpu_running', 'stopped')
    OR p_version IS NULL OR p_version < 1
    OR octet_length(p_key) IS DISTINCT FROM 32 OR octet_length(p_request) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION '运行态切换参数无效' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text || ':runtime:' || encode(p_key, 'hex'), 0));

  -- 先读出固定锁集合，再获取配额、服务器、订单和实例的锁。
  SELECT * INTO order_row FROM hourly_rentals WHERE id = p_rental AND user_id = p_actor;
  IF NOT FOUND THEN
    RAISE EXCEPTION '订单不存在' USING ERRCODE = 'P0002';
  END IF;

  PERFORM quota_lock_account(p_actor);
  IF NOT wallet_lock_student(p_actor) THEN
    RAISE EXCEPTION '无权处理订单' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO prior FROM rental_runtime_operations WHERE user_id = p_actor AND key_hash = p_key;
  IF FOUND THEN
    IF prior.rental_id <> p_rental OR prior.request_hash <> p_request THEN
      RAISE EXCEPTION '运行态切换幂等键冲突' USING ERRCODE = '23505';
    END IF;
    RETURN prior.result;
  END IF;

  PERFORM 1 FROM server_capacity WHERE id = order_row.server_id FOR UPDATE;
  SELECT * INTO order_row FROM hourly_rentals WHERE id = p_rental AND user_id = p_actor FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '订单不存在' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO instance_row FROM rental_instances WHERE id = order_row.instance_id FOR UPDATE;
  effective_at := clock_timestamp();

  IF order_row.rental_mode <> 'day' THEN
    RAISE EXCEPTION '仅日租订单可切换运行状态' USING ERRCODE = 'P0003';
  END IF;
  IF order_row.status <> 'active' OR instance_row.data_state <> 'active_data'
    OR effective_at < order_row.starts_at OR effective_at >= order_row.scheduled_end_at THEN
    RAISE EXCEPTION '订单已不在有效日租期内' USING ERRCODE = 'P0003';
  END IF;
  IF instance_row.runtime_version <> p_version THEN
    RAISE EXCEPTION '实例运行状态已变化，请刷新后重试' USING ERRCODE = 'P0003';
  END IF;

  previous_state := instance_row.run_state;
  IF previous_state <> p_state THEN
    UPDATE rental_instances SET run_state = p_state WHERE id = instance_row.id
      RETURNING * INTO instance_row;
    INSERT INTO rental_audit(rental_id, event, actor_user_id, occurred_at, detail)
      VALUES (p_rental, 'runtime_switch', p_actor, effective_at,
        jsonb_build_object('from', previous_state, 'to', p_state, 'runtimeVersion', instance_row.runtime_version::text));
  END IF;

  receipt := jsonb_build_object(
    'id', p_rental, 'runState', instance_row.run_state, 'runtimeVersion', instance_row.runtime_version::text,
    'scheduledEndAt', order_row.scheduled_end_at
  );
  INSERT INTO rental_runtime_operations(user_id, key_hash, request_hash, rental_id, result)
    VALUES (p_actor, p_key, p_request, p_rental, receipt);
  RETURN receipt;
END $$;

REVOKE ALL ON rental_runtime_operations FROM PUBLIC;
REVOKE ALL ON FUNCTION rental_switch_runtime(uuid, uuid, text, bigint, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rental_switch_runtime(uuid, uuid, text, bigint, bytea, bytea) TO gridline_runtime;
