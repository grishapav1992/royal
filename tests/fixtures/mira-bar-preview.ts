// Local visual stand of the «Бар Миры» module. The real round rules run in the page with an in-memory wallet;
// the server still refuses new «Бар Миры» rounds (unpublished), and this fixture does not change that.
import { GAME_HOST_KEY, type GameModuleInstance } from '../../src/modules/GameHostContract';
import { gameAudio } from '../../src/game/GameAudio';
import * as i18n from '../../src/i18n/index';
import type { ExpansionSession } from '../../src/shared/casinoExpansion';
import { MIRA_BAR_GAME, startMiraBar, type MiraBarResult } from '../../src/shared/miraBarRound';
import { miraBarExpansionView } from '../../src/shared/miraBarTransport';
import { mount } from '../../games/mira-bar/entry';

const random = (max: number) => crypto.getRandomValues(new Uint32Array(1))[0] % max;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const flags = { drop: false, trigger: false, big: false, lingerie: false };
const ACCOUNT = 'local-mira-bar';

class LocalClient extends EventTarget {
  readonly miraBarRules = 1;
  accountId: string | null = ACCOUNT;
  sessions: ExpansionSession[] = [];
  wallet: { balance: number } | undefined = { balance: 250 };
  pending?: any; busy = false; loading = false; error = '';
  private applied = new Map<string, ExpansionSession>();
  private balanceCents = 25000;
  private notify() { this.wallet = { balance: this.balanceCents / 100 }; this.dispatchEvent(new Event('change')); }
  async refresh() { this.notify(); }
  async act(action: any) { if (this.pending) throw Error('Сначала проверь предыдущий ход.'); this.pending = { ...action, id: crypto.randomUUID() }; return this.send(this.pending); }
  async retry() { if (this.pending) return this.send(this.pending); }
  private session(id: string, result: MiraBarResult, stake: string): ExpansionSession {
    return { id, gameId: MIRA_BAR_GAME, rulesVersion: 1, state: 'settled', stakeUnits: stake, spentUnits: stake,
      returnedUnits: result.baseCreditUnits, view: miraBarExpansionView(result) } as unknown as ExpansionSession;
  }
  private apply(op: any): ExpansionSession {
    if (op.action !== 'start') throw Error('У «Бара Миры» нет ходов.');
    if (BigInt(op.stakeUnits) > BigInt(this.balanceCents)) throw Error('Недостаточно средств.');
    let result = startMiraBar(op.settings, op.stakeUnits, random);
    if (flags.trigger) { while (!result.play.bonus) result = startMiraBar(op.settings, op.stakeUnits, random); flags.trigger = false; }
    // A shift that reaches the lingerie step (8 orders), to show Mira's closing scene.
    if (flags.lingerie) { while ((result.play.bonus?.stage ?? 0) < 3) result = startMiraBar(op.settings, op.stakeUnits, random); flags.lingerie = false; }
    // Big win without a bonus: at least 10 stakes, to show the reaction.
    if (flags.big) { while (result.play.bonus || result.play.totalHundredths < 1000) result = startMiraBar(op.settings, op.stakeUnits, random); flags.big = false; }
    this.balanceCents -= Number(op.stakeUnits);
    this.balanceCents += Number(result.baseCreditUnits);
    return this.session(op.id, result, op.stakeUnits);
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
document.querySelector('#lingerie')!.addEventListener('click', () => { flags.lingerie = true; });
document.querySelector('#reopen')!.addEventListener('click', open);
document.querySelector('#pause')!.addEventListener('click', () => { paused = !paused; paused ? game?.pause?.() : game?.resume?.(); });
(window as any).miraBarPreview = { client, flags, open, balance: () => client.wallet?.balance, sessions: () => client.sessions };
open();
