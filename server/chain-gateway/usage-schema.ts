// Requests a provider place repeats by itself (server/chain-gateway/providers.ts), applied by ChainDepositStore after the deposit sender
// migration v21. Earlier migrations are never edited.
// kind 'again': repeats after a refusal, requests of a spare taking over and the checks of spares. They count against the same daily budget.
export const USAGE_AGAIN_MIGRATION = { id: 'chain-gateway-usage-again-v22',
  statements: [
    `ALTER TABLE chain_usage DROP CONSTRAINT chain_usage_kind_check,
      ADD CONSTRAINT chain_usage_kind_check CHECK(kind IN ('chain','head','search','safety','retry','receipt','sweep','payout','again'))`,
  ] };
