// Local visual prototype of the HEATWAVE module. The real round rules run in the page with an in-memory wallet;
// the server still refuses new HEATWAVE rounds (unpublished), and this fixture does not change that.
import { GAME_HOST_KEY, type GameModuleInstance } from '../../src/modules/GameHostContract';
import { gameAudio } from '../../src/game/GameAudio';
import * as i18n from '../../src/i18n/index';
import type { ExpansionSession } from '../../src/shared/casinoExpansion';
import { HEATWAVE_GAME, heatwavePrice, moveHeatwave, startHeatwave, type HeatwaveResult } from '../../src/shared/heatwaveRound';
import { heatwaveExpansionView, type HeatwaveView } from '../../src/shared/heatwaveTransport';
import { mount } from '../../games/heatwave/entry';

const random = (max: number) => crypto.getRandomValues(new Uint32Array(1))[0] % max;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const flags = { drop: false, trigger: false, big: false };

class LocalClient extends EventTarget {
  readonly heatwaveRules = 1;
  accountId: string | null = 'local-heatwave';
  sessions: ExpansionSession[] = [];
  wallet: { balance: number } | undefined = { balance: 250 };
  pending?: any; busy = false; loading = false; error = '';
  private applied = new Map<string, ExpansionSession>();
  private balanceCents = 25000;
  private notify() { this.wallet = { balance: this.balanceCents / 100 }; this.dispatchEvent(new Event('change')); }
  async refresh() { this.notify(); }
  async act(action: any) { if (this.pending) throw Error('Сначала проверь предыдущий ход.'); this.pending = { ...action, id: crypto.randomUUID() }; return this.send(this.pending); }
  async retry() { if (this.pending) return this.send(this.pending); }
  private session(id: string, result: HeatwaveResult, stake: string, spent: string): ExpansionSession {
    const settled = result.ended;
    return { id, gameId: HEATWAVE_GAME, rulesVersion: 1, state: settled ? 'settled' : 'active', stakeUnits: stake, spentUnits: spent,
      returnedUnits: settled ? result.baseCreditUnits : '0', view: heatwaveExpansionView(result) } as ExpansionSession;
  }
  private apply(op: any): ExpansionSession {
    if (op.action === 'start') {
      const price = heatwavePrice(op.settings.heatwave.mode, op.stakeUnits);
      if (BigInt(price) > BigInt(this.balanceCents)) throw Error('Недостаточно средств.');
      let result = startHeatwave(op.settings, op.stakeUnits, random);
      if (flags.trigger && result.base) { while (!result.base || result.base.phones < 3) result = startHeatwave(op.settings, op.stakeUnits, random); flags.trigger = false; }
      // Big line win: at least 10 stakes on a spin without a tip-off, to show the cheering pose.
      if (flags.big && result.base) { while (!result.base || result.base.phones >= 3 || result.base.lineHundredths < 1000) result = startHeatwave(op.settings, op.stakeUnits, random); flags.big = false; }
      this.balanceCents -= Number(price);
      if (result.ended) this.balanceCents += Number(result.baseCreditUnits);
      return this.session(op.id, result, op.stakeUnits, price);
    }
    const current = this.sessions.find(s => s.id === op.sessionId);
    if (!current || current.state !== 'active') throw Error('Раунд не найден.');
    const view = current.view.heatwave as HeatwaveView;
    const result = moveHeatwave(view.round, op.revision, op.move, op.picks, random);
    if (result.ended) this.balanceCents += Number(result.baseCreditUnits);
    return this.session(current.id, result, current.stakeUnits, current.spentUnits);
  }
  private async send(op: any) {
    this.busy = true; this.error = ''; this.notify();
    await sleep(320);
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
document.querySelector('#drop')!.addEventListener('click', () => { flags.drop = true; });
document.querySelector('#trigger')!.addEventListener('click', () => { flags.trigger = true; });
document.querySelector('#big')!.addEventListener('click', () => { flags.big = true; });
document.querySelector('#reopen')!.addEventListener('click', open);
document.querySelector('#pause')!.addEventListener('click', () => { paused = !paused; paused ? game?.pause?.() : game?.resume?.(); });
(window as any).heatwavePreview = { client, flags, open, game: () => game, gameAudio, balance: () => client.wallet?.balance, sessions: () => client.sessions };
open();
