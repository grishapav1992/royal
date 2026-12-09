// Local stand of the «Чертог грома» module. The real round rules run in the page with an in-memory wallet;
// the server still refuses new Thunder Hall rounds (unpublished), and this fixture does not change that.
import { GAME_HOST_KEY, type GameModuleInstance } from '../../src/modules/GameHostContract';
import { gameAudio } from '../../src/game/GameAudio';
import * as i18n from '../../src/i18n/index';
import type { ExpansionSession } from '../../src/shared/casinoExpansion';
import { THUNDER_GAME, thunderPrice, startThunder, type ThunderResult } from '../../src/shared/thunderHallRound';
import { thunderExpansionView } from '../../src/shared/thunderHallTransport';
import { mount } from '../../games/thunder-hall/entry';

const random = (max: number) => crypto.getRandomValues(new Uint32Array(1))[0] % max;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const flags = { drop: false, trigger: false, orbs: false, big: false };

class LocalClient extends EventTarget {
  readonly thunderRules = 1;
  accountId: string | null = 'local-thunder-hall';
  sessions: ExpansionSession[] = [];
  wallet: { balance: number } | undefined = { balance: 250 };
  pending?: any; busy = false; loading = false; error = '';
  private applied = new Map<string, ExpansionSession>();
  private balanceCents = 25000;
  private notify() { this.wallet = { balance: this.balanceCents / 100 }; this.dispatchEvent(new Event('change')); }
  async refresh() { this.notify(); }
  async act(action: any) { if (this.pending) throw Error('Сначала проверь предыдущий ход.'); this.pending = { ...action, stakePolicyVersion: 1, id: crypto.randomUUID() }; return this.send(this.pending); }
  async retry() { if (this.pending) return this.send(this.pending); }
  private session(id: string, result: ThunderResult): ExpansionSession {
    return { id, gameId: THUNDER_GAME, rulesVersion: 1, state: 'settled', stakeUnits: result.round.stakeUnits, spentUnits: result.round.priceUnits,
      returnedUnits: result.baseCreditUnits, view: thunderExpansionView(result) } as ExpansionSession;
  }
  private apply(op: any): ExpansionSession {
    const price = thunderPrice(op.settings.thunderHall.mode, op.stakeUnits);
    if (BigInt(price) > BigInt(this.balanceCents)) throw Error('Недостаточно средств.');
    const play = () => startThunder(op.settings, op.stakeUnits, random);
    let result = play();
    // Stand switches only search fresh random rounds under the same rules; they never edit an outcome.
    const want = flags.trigger ? (r: ThunderResult) => r.play.spins.length > 1
      : flags.orbs ? (r: ThunderResult) => r.play.spins[0].tumbleMilli > 0 && r.play.spins[0].orbSum > 0
        : flags.big ? (r: ThunderResult) => r.play.totalMilli >= 20000 : null;
    for (let i = 0; want && !want(result) && i < 20000; i++) result = play();
    flags.trigger = flags.orbs = flags.big = false;
    this.balanceCents += Number(result.baseCreditUnits) - Number(price);
    return this.session(op.id, result);
  }
  private async send(op: any) {
    this.busy = true; this.error = ''; this.notify();
    await sleep(260);
    try {
      const session = this.applied.get(op.id) ?? this.apply(op);
      this.applied.set(op.id, session);
      if (flags.drop) { flags.drop = false; this.busy = false; this.error = 'Нет ответа сервера. Проверь раунд.'; this.notify(); return; }
      this.sessions = [session]; this.pending = undefined;
    } catch (error) { this.pending = undefined; this.error = error instanceof Error ? error.message : 'Ошибка'; }
    this.busy = false; this.notify();
  }
}

const client = new LocalClient();
const wallet = Object.defineProperties(new EventTarget(), {
  accountId: { get: () => client.accountId }, wallet: { get: () => client.wallet },
  busy: { value: false }, pending: { value: undefined }, hasExternalBusy: { value: () => false },
});
(globalThis as any)[GAME_HOST_KEY] = {
  apiVersion: 1, manualStakes: 1, royalStakeLimit: 1, expansionClient: client, demoWallet: wallet, gameAudio, i18n,
  walletCoins: (value: number) => value.toLocaleString(i18n.locale, { maximumFractionDigits: 6 }),
};
const host = document.querySelector<HTMLElement>('#mini-game')!;
let game: GameModuleInstance | undefined, paused = false;
const open = () => { game?.destroy(); host.replaceChildren(); game = mount(host, { setTitle: title => { document.querySelector('#mini-title')!.textContent = title; } }); };
for (const name of ['drop', 'trigger', 'orbs', 'big'] as const) document.querySelector('#' + name)!.addEventListener('click', () => { flags[name] = true; });
document.querySelector('#reopen')!.addEventListener('click', open);
document.querySelector('#pause')!.addEventListener('click', () => { paused = !paused; paused ? game?.pause?.() : game?.resume?.(); });
(window as any).thunderPreview = { client, flags, open, game: () => game, gameAudio, balance: () => client.wallet?.balance, sessions: () => client.sessions };
open();
