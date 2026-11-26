CREATE TABLE auth_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  disabled_at timestamptz,
  CONSTRAINT auth_email_normalized CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254)
);

CREATE TABLE auth_user_roles (
  user_id uuid PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('student', 'admin')),
  UNIQUE (user_id, role)
);

CREATE TABLE auth_emergency_grants (
  user_id uuid PRIMARY KEY,
  role text NOT NULL DEFAULT 'admin' CHECK (role = 'admin'),
  granted_by uuid NOT NULL REFERENCES auth_users(id),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  FOREIGN KEY (user_id, role) REFERENCES auth_user_roles(user_id, role)
);

CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CONSTRAINT auth_session_time CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions(expires_at);
CREATE UNIQUE INDEX auth_one_active_session_per_user ON auth_sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE auth_login_attempts (
  key_hash bytea PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_started_at timestamptz NOT NULL,
  blocked_until timestamptz
);

CREATE TABLE auth_audit (
  id uuid PRIMARY KEY,
  actor_user_id uuid REFERENCES auth_users(id),
  event text NOT NULL CHECK (event IN ('login_success', 'login_failure', 'logout', 'session_replaced')),
  target_user_id uuid REFERENCES auth_users(id),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL
);
CREATE INDEX auth_audit_actor_idx ON auth_audit(actor_user_id, occurred_at DESC);

CREATE FUNCTION auth_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'auth_audit rows are immutable';
END;
$$;
CREATE TRIGGER auth_audit_no_update_delete BEFORE UPDATE OR DELETE ON auth_audit
FOR EACH ROW EXECUTE FUNCTION auth_audit_immutable();
