-- Back to the test coins as they were, only while no player has a deposit address of the new journal: money sent to one would be lost to sight.
-- The new schemas are put aside as well, not deleted.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF to_regclass('royal_payments.chain_addresses') IS NOT NULL THEN
    LOCK TABLE royal_payments.chain_addresses IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM royal_payments.chain_addresses) THEN
      RAISE EXCEPTION 'A player has an address for real money';
    END IF;
  END IF;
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
