import type { SlotServicesV1 } from '../../templates/slot-primitive/src/index.ts';

type CommonStakes = SlotServicesV1<unknown>['stakes'];
/** maximumCents is present only while the casino limit is below the common maximum. */
export type PandaStakes = CommonStakes & Readonly<{ maximumCents?: string }>;

/** The casino limit can change while the game is open, so every read asks for the current one. The server still checks each stake. */
export function limitStakes(stakes: CommonStakes, currentLimit: () => number | undefined): PandaStakes {
  const limit = () => { const value = currentLimit(); return value !== undefined && value >= 10 ? value : Infinity; };
  return {
    defaultCents: stakes.defaultCents,
    get presetsCents() { const top = limit(); return stakes.presetsCents.filter(cents => Number(cents) <= top); },
    get maximumCents() { const top = limit(); return top < 10_000 ? String(top) : undefined; },
    parse(draft) { const cents = stakes.parse(draft); return cents !== undefined && Number(cents) <= limit() ? cents : undefined; },
  };
}
