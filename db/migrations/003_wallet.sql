CREATE TABLE wallet_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth_users(id),
  balance_minor bigint NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE wallet_transactions (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('initial_grant', 'reversal')),
  target_user_id uuid NOT NULL REFERENCES auth_users(id),
  actor_user_id uuid NOT NULL REFERENCES auth_users(id),
  original_transaction_id uuid UNIQUE REFERENCES wallet_transactions(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  occurred_at timestamptz NOT NULL,
  CHECK ((kind = 'initial_grant' AND original_transaction_id IS NULL) OR
         (kind = 'reversal' AND original_transaction_id IS NOT NULL))
);
CREATE TABLE wallet_entries (
  transaction_id uuid NOT NULL REFERENCES wallet_transactions(id),
  side text NOT NULL CHECK (side IN ('wallet', 'platform')),
  user_id uuid REFERENCES wallet_accounts(user_id),
  amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  PRIMARY KEY (transaction_id, side),
  CHECK ((side = 'wallet' AND user_id IS NOT NULL) OR (side = 'platform' AND user_id IS NULL))
);
CREATE INDEX wallet_entries_user_idx ON wallet_entries(user_id);
CREATE TABLE wallet_idempotency (
  key_hash bytea PRIMARY KEY CHECK (length(key_hash) = 32),
  request_hash bytea NOT NULL CHECK (length(request_hash) = 32),
  transaction_id uuid NOT NULL REFERENCES wallet_transactions(id),
  result jsonb NOT NULL
);
CREATE TABLE wallet_audit (
  id uuid PRIMARY KEY,
  transaction_id uuid NOT NULL UNIQUE REFERENCES wallet_transactions(id),
  actor_user_id uuid NOT NULL REFERENCES auth_users(id),
  target_user_id uuid NOT NULL REFERENCES auth_users(id),
  reason text NOT NULL,
  balance_before_minor bigint NOT NULL,
  balance_after_minor bigint NOT NULL,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX wallet_audit_time_idx ON wallet_audit(occurred_at DESC, id DESC);

-- 延迟到提交时核对完整双分录与钱包快照，拒绝单笔或孤立的钱包更新。
CREATE FUNCTION wallet_verify_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tx uuid;
BEGIN
  IF TG_TABLE_NAME='wallet_transactions' THEN
    tx := NEW.id;
  ELSE
    tx := NEW.transaction_id;
  END IF;
  IF EXISTS (SELECT 1 FROM wallet_transactions WHERE id=tx) AND NOT EXISTS (
    SELECT 1 FROM wallet_transactions t JOIN wallet_entries w ON w.transaction_id=t.id AND w.side='wallet'
      JOIN wallet_entries p ON p.transaction_id=t.id AND p.side='platform'
    WHERE t.id=tx AND w.user_id=t.target_user_id AND p.user_id IS NULL
      AND w.amount_minor=CASE WHEN t.kind='initial_grant' THEN t.amount_minor ELSE -t.amount_minor END
      AND p.amount_minor=-w.amount_minor) THEN
    RAISE EXCEPTION 'wallet transaction must have balanced wallet/platform entries';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM wallet_audit WHERE transaction_id=tx) OR
     NOT EXISTS (SELECT 1 FROM wallet_idempotency WHERE transaction_id=tx) THEN
    RAISE EXCEPTION 'wallet transaction must include audit and idempotency';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_transaction_complete AFTER INSERT ON wallet_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_transaction();
CREATE CONSTRAINT TRIGGER wallet_entries_balanced AFTER INSERT ON wallet_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_transaction();
CREATE FUNCTION wallet_verify_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid := COALESCE(NEW.user_id, OLD.user_id);
BEGIN
  IF EXISTS (SELECT 1 FROM wallet_accounts WHERE user_id=uid AND balance_minor <> (
    SELECT coalesce(sum(amount_minor),0) FROM wallet_entries WHERE user_id=uid)) THEN
    RAISE EXCEPTION 'wallet snapshot does not equal posted entries';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_snapshot_account AFTER INSERT OR UPDATE ON wallet_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_snapshot();
CREATE CONSTRAINT TRIGGER wallet_snapshot_entry AFTER INSERT ON wallet_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_snapshot();
CREATE FUNCTION wallet_posted_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'posted wallet records are immutable';
END;
$$;
CREATE TRIGGER wallet_transactions_immutable BEFORE UPDATE OR DELETE ON wallet_transactions
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER wallet_entries_immutable BEFORE UPDATE OR DELETE ON wallet_entries
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER wallet_audit_immutable BEFORE UPDATE OR DELETE ON wallet_audit
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();
CREATE TRIGGER wallet_idempotency_immutable BEFORE UPDATE OR DELETE ON wallet_idempotency
  FOR EACH ROW EXECUTE FUNCTION wallet_posted_immutable();

GRANT SELECT ON wallet_accounts, wallet_transactions, wallet_entries, wallet_audit, wallet_idempotency TO gridline_runtime;
GRANT INSERT ON wallet_accounts, wallet_transactions, wallet_entries, wallet_audit, wallet_idempotency TO gridline_runtime;
GRANT UPDATE (balance_minor, updated_at) ON wallet_accounts TO gridline_runtime;
