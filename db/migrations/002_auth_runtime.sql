-- 迁移账号拥有对象；API 登录账号只能继承这个 NOLOGIN 权限组。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gridline_runtime') THEN
    CREATE ROLE gridline_runtime NOLOGIN;
  END IF;
END;
$$;

ALTER TABLE auth_audit ADD COLUMN target_key_hash bytea;
ALTER TABLE auth_audit DROP CONSTRAINT auth_audit_event_check;
ALTER TABLE auth_audit ADD CONSTRAINT auth_audit_event_check
  CHECK (event IN ('login_success', 'login_failure', 'login_rate_limited', 'logout', 'session_replaced'));

GRANT USAGE ON SCHEMA public TO gridline_runtime;
GRANT SELECT ON auth_users, auth_user_roles, auth_emergency_grants TO gridline_runtime;
GRANT SELECT, INSERT ON auth_sessions TO gridline_runtime;
GRANT UPDATE (revoked_at) ON auth_sessions TO gridline_runtime;
GRANT SELECT, INSERT, DELETE ON auth_login_attempts TO gridline_runtime;
GRANT UPDATE (failures, window_started_at, blocked_until) ON auth_login_attempts TO gridline_runtime;
GRANT INSERT ON auth_audit TO gridline_runtime;
