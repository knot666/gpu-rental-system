REVOKE ALL ON auth_users, auth_user_roles, auth_emergency_grants,
  auth_sessions, auth_login_attempts, auth_audit FROM gridline_runtime;
REVOKE USAGE ON SCHEMA public FROM gridline_runtime;
ALTER TABLE auth_audit DROP CONSTRAINT auth_audit_event_check;
ALTER TABLE auth_audit ADD CONSTRAINT auth_audit_event_check
  CHECK (event IN ('login_success', 'login_failure', 'logout', 'session_replaced'));
ALTER TABLE auth_audit DROP COLUMN target_key_hash;
-- 共享的集群角色保留，避免影响该集群中的其他 GRIDLINE 数据库。
