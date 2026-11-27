-- 给已有交易回填每个钱包的过账顺序，再把顺序纳入不可变交易。
-- 旧版本在持有钱包行锁期间取发生时间，同钱包的时间顺序即过账顺序。
ALTER TABLE wallet_accounts ADD COLUMN last_sequence bigint NOT NULL DEFAULT 0 CHECK (last_sequence >= 0);
ALTER TABLE wallet_transactions ADD COLUMN wallet_sequence bigint;

ALTER TABLE wallet_transactions DISABLE TRIGGER wallet_transactions_immutable;
WITH ordered AS (
  SELECT id, row_number() OVER (PARTITION BY target_user_id ORDER BY occurred_at, id) AS sequence
  FROM wallet_transactions
)
UPDATE wallet_transactions t SET wallet_sequence=ordered.sequence FROM ordered WHERE t.id=ordered.id;
ALTER TABLE wallet_transactions ENABLE TRIGGER wallet_transactions_immutable;

UPDATE wallet_accounts a SET last_sequence=(
  SELECT count(*) FROM wallet_transactions t WHERE t.target_user_id=a.user_id
);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT t.target_user_id, t.wallet_sequence, a.balance_before_minor, a.balance_after_minor,
        lag(a.balance_after_minor) OVER (PARTITION BY t.target_user_id ORDER BY t.wallet_sequence) AS previous_after
      FROM wallet_transactions t JOIN wallet_audit a ON a.transaction_id=t.id
    ) chain JOIN wallet_accounts wallet ON wallet.user_id=chain.target_user_id
    WHERE chain.balance_before_minor<>coalesce(chain.previous_after,0)
      OR (chain.wallet_sequence=wallet.last_sequence AND chain.balance_after_minor<>wallet.balance_minor)
  ) THEN
    RAISE EXCEPTION 'existing wallet audit balances do not form a snapshot chain';
  END IF;
END;
$$;

ALTER TABLE wallet_transactions ALTER COLUMN wallet_sequence SET NOT NULL;
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transaction_sequence_positive CHECK (wallet_sequence > 0);
ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transaction_sequence_unique UNIQUE (target_user_id,wallet_sequence);
GRANT UPDATE (last_sequence) ON wallet_accounts TO gridline_runtime;

CREATE FUNCTION wallet_verify_audit_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx wallet_transactions%ROWTYPE;
  account wallet_accounts%ROWTYPE;
  previous_after bigint;
BEGIN
  SELECT * INTO tx FROM wallet_transactions WHERE id=NEW.transaction_id;
  SELECT * INTO account FROM wallet_accounts WHERE user_id=tx.target_user_id;
  IF tx.wallet_sequence=1 THEN
    previous_after := 0;
  ELSE
    SELECT audit.balance_after_minor INTO previous_after
      FROM wallet_transactions prior JOIN wallet_audit audit ON audit.transaction_id=prior.id
      WHERE prior.target_user_id=tx.target_user_id AND prior.wallet_sequence=tx.wallet_sequence-1;
  END IF;
  IF previous_after IS NULL OR NEW.balance_before_minor<>previous_after
     OR tx.wallet_sequence>account.last_sequence
     OR (tx.wallet_sequence=account.last_sequence AND NEW.balance_after_minor<>account.balance_minor) THEN
    RAISE EXCEPTION 'wallet audit balances do not match the posted snapshot chain';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_audit_chain AFTER INSERT ON wallet_audit
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_audit_chain();

CREATE FUNCTION wallet_verify_sequence_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE account wallet_accounts%ROWTYPE;
BEGIN
  SELECT * INTO account FROM wallet_accounts WHERE user_id=NEW.user_id;
  IF account.last_sequence<>(SELECT count(*) FROM wallet_transactions WHERE target_user_id=account.user_id)
     OR (account.last_sequence=0 AND account.balance_minor<>0)
     OR (account.last_sequence>0 AND NOT EXISTS (
       SELECT 1 FROM wallet_transactions t JOIN wallet_audit audit ON audit.transaction_id=t.id
       WHERE t.target_user_id=account.user_id AND t.wallet_sequence=account.last_sequence
         AND audit.balance_after_minor=account.balance_minor
     )) THEN
    RAISE EXCEPTION 'wallet sequence does not match the posted snapshot';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER wallet_sequence_snapshot AFTER INSERT OR UPDATE ON wallet_accounts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_verify_sequence_snapshot();
