-- 数据库账号只获得封装的学生行共享锁，不能更新 Auth 对象。
CREATE FUNCTION wallet_lock_student(uid uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM 1 FROM public.auth_users u JOIN public.auth_user_roles r ON r.user_id=u.id
    WHERE u.id=uid AND u.disabled_at IS NULL AND r.role='student'
    FOR SHARE OF u,r;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION wallet_lock_student(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION wallet_lock_student(uuid) TO gridline_runtime;

ALTER TABLE wallet_audit ADD CONSTRAINT wallet_audit_balances_nonnegative
  CHECK (balance_before_minor >= 0 AND balance_after_minor >= 0);

CREATE OR REPLACE FUNCTION wallet_verify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx uuid;
BEGIN
  IF TG_TABLE_NAME='wallet_transactions' THEN
    tx := NEW.id;
  ELSE
    tx := NEW.transaction_id;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM wallet_transactions t
    JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
    JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
    JOIN wallet_audit a ON a.transaction_id=t.id
    JOIN wallet_idempotency i ON i.transaction_id=t.id
    LEFT JOIN wallet_transactions o ON o.id=t.original_transaction_id
    WHERE t.id=tx AND w.user_id=t.target_user_id AND p.user_id IS NULL
      AND w.amount_minor=CASE WHEN t.kind='initial_grant' THEN t.amount_minor ELSE -t.amount_minor END
      AND p.amount_minor=-w.amount_minor
      AND a.actor_user_id=t.actor_user_id AND a.target_user_id=t.target_user_id
      AND a.reason=t.reason AND a.occurred_at=t.occurred_at
      AND a.balance_after_minor=a.balance_before_minor+w.amount_minor
      AND (t.kind='initial_grant' OR
        (o.kind='initial_grant' AND o.target_user_id=t.target_user_id AND o.amount_minor=t.amount_minor))
  ) THEN
    RAISE EXCEPTION 'wallet transaction, audit, or reversal is inconsistent';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_audit_complete AFTER INSERT ON wallet_audit
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_transaction();
