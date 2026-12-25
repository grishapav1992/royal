-- The cashier leaves test coins: its two schemas are put aside whole, under the names of the switch, and an empty journal of real money begins.
-- Nothing is deleted. switch.py puts the time of the switch in place of STAMP and runs this while the game and the payment service are stopped.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF (SELECT environment FROM royal_payments.chain_ledger_environment) IS DISTINCT FROM 'test' THEN
    RAISE EXCEPTION 'The journal does not hold test coins';
  END IF;
END $$;
ALTER SCHEMA royal_payments RENAME TO royal_payments_test_STAMP;
ALTER SCHEMA royal_cash RENAME TO royal_cash_test_STAMP;
-- The game server keeps a copy of every balance of the cashier (server/payments/credits.ts).
CREATE TABLE royal_payments_test_STAMP.game_credit_wallets AS TABLE royal_game.payment_credit_wallets;
DELETE FROM royal_game.payment_credit_wallets;
-- The payment service may not create a schema for itself; the game server creates royal_cash at its start.
CREATE SCHEMA royal_payments AUTHORIZATION royal_payments_app;
COMMIT;
