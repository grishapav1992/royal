-- Back to the test coins as they were, only while the new journal is empty: no deposit address (money sent to one would be lost to sight), no
-- money of a player and no withdrawal of the casino. switch.py asks the same tables (USED).
-- The new schemas are put aside as well, not deleted.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$
DECLARE
  part text;
  used boolean;
BEGIN
  FOREACH part IN ARRAY ARRAY['chain_addresses','crypto_ledger','chain_casino_withdrawals'] LOOP
    IF to_regclass('royal_payments.' || part) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE royal_payments.%I IN ACCESS EXCLUSIVE MODE', part);
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM royal_payments.%I)', part) INTO used;
      IF used THEN
        RAISE EXCEPTION 'Real money is already in the journal: %', part;
      END IF;
    END IF;
  END LOOP;
  ALTER SCHEMA royal_payments RENAME TO royal_payments_unused_STAMP;
  IF to_regnamespace('royal_cash') IS NOT NULL THEN
    ALTER SCHEMA royal_cash RENAME TO royal_cash_unused_STAMP;
  END IF;
END $$;
ALTER SCHEMA royal_payments_test_STAMP RENAME TO royal_payments;
ALTER SCHEMA royal_cash_test_STAMP RENAME TO royal_cash;
DELETE FROM royal_game.payment_credit_wallets;
INSERT INTO royal_game.payment_credit_wallets SELECT * FROM royal_payments.game_credit_wallets;
DROP TABLE royal_payments.game_credit_wallets;
COMMIT;
