// Local, virtual-only preview. Neither these controls nor test outcomes enter the game package.
import { GAME_HOST_KEY, type GameModuleInstance } from '../../src/modules/GameHostContract';
import { gameAudio } from '../../src/game/GameAudio';
import { installGameChat } from '../../src/ui/GameChat';
import { GameViewport } from '../../src/ui/GameViewport';
import * as i18n from '../../src/i18n/index';
import type { ExpansionAction, ExpansionSession } from '../../src/shared/casinoExpansion';
import { DG_BULLET, dgVault, type DgVault } from '../../src/shared/deadOrGoldMath';
import { DEAD_OR_GOLD_GAME as gameId, DG_SHOOT, readDeadOrGold, startDeadOrGoldRound } from '../../src/shared/deadOrGoldRound';
import { deadOrGoldExpansionView } from '../../src/shared/deadOrGoldTransport';
import { expansionExactAward, makeRoundPrecision } from '../../src/shared/roundPrecision';
import { mount } from '../../games/dead-or-gold/entry';

const random = (maximum: number) => {
  const values = new Uint32Array(1), limit = 2 ** 32 - (2 ** 32 % maximum);
  do { crypto.getRandomValues(values); } while (values[0] >= limit);
  return values[0] % maximum;
};
const ui = (id: string) => document.getElementById(id)!;
const english = i18n.language === 'en';
document.documentElement.lang = i18n.language;
let force = '', drop = false, slow = false;
function spin(op: Extract<ExpansionAction, {action:'start'}>) {
  const start = () => startDeadOrGoldRound(op.settings, op.stakeUnits, random);
  if (!('deadOrGold' in op.settings) || op.settings.deadOrGold.mode === 'buy' || !force) return start();
  const scene = force;
  force = '';
  ui(scene).setAttribute('aria-pressed', 'false');
  if (scene === 'big') {
    // All four pairs and twelve rubies, a valid high-paying gallery.
    const tape = [0,0,0,0,0,99,0,0,0];
    for (let i=0; i<4; i++) tape.push(1,0,99,99,99,0,0,0);
    return startDeadOrGoldRound(op.settings,op.stakeUnits,() => tape.shift()!);
  }
  for (let i = 0; i < 10000; i++) {
    const round = start(), result = readDeadOrGold(round);
    if (scene === 'trigger' && result.bonus) return round;
    if (scene === 'pair' && !result.bonus && result.totalTenths > 10 && result.totalTenths < 100 &&
        result.grid?.some((row,i) => row.includes(DG_BULLET) && (result.score!.collected & (1 << i)))) return round;
    if (scene === 'blast' && !result.bonus && result.score && result.score.collected !== result.score.matches && result.totalTenths < 100) return round;
    if (scene === 'miss' && !result.bonus && !result.totalTenths) return round;
  }
  throw Error('Fixture selection failed');
}

class LocalClient extends EventTarget {
  readonly deadOrGoldRules = 1;
  accountId = 'local-test';
  sessions: ExpansionSession[] = [];
  wallet = { balance: 128.40 };
  pending?: ExpansionAction;
  busy = false; loading = false; error = '';
  private cents = 12840;
  private accepted = new Map<string,ExpansionSession>();
  private vault: DgVault | null = null;
  private debits = 0;
  private credits = 0;
  private notify() { this.dispatchEvent(new Event('change')); }
  async refresh() { this.notify(); }
  async act(action: ExpansionAction) {
    if (this.pending || this.busy) throw Error('Pending');
    this.pending = { ...action, id: crypto.randomUUID() };
    return this.send(this.pending);
  }
  async retry() { if (this.pending && !this.busy) return this.send(this.pending); }
  private accept(op: ExpansionAction) {
    const previous = this.sessions[0];
    let round;
    if (op.action === 'start') {
      if (previous?.state === 'active') throw Error('Pending');
      round = spin(op);
      if (Number(round.priceUnits) > this.cents) throw Error(english ? 'Insufficient balance' : 'Недостаточно монет');
      this.cents -= Number(round.priceUnits);
      this.debits++;
      this.vault = readDeadOrGold(round).bonus ? dgVault(random) : null;
    } else {
      const view = previous?.view.deadOrGold;
      if (!this.vault || !view || previous.id !== op.sessionId || previous.state !== 'active' ||
          op.revision !== view.revision || op.move !== DG_SHOOT || op.picks?.length !== 1) throw Error('Invalid shot');
      const index = op.picks[0];
      round = { ...view.round, shots: [...view.round.shots, { index, prize: this.vault.deck[index] }] };
    }
    const result = readDeadOrGold(round);
    const session: ExpansionSession = {
      id: op.action === 'start' ? op.id : op.sessionId, gameId, rulesVersion: 1, stakeUnits: round.stakeUnits,
      spentUnits: round.priceUnits, returnedUnits: result.baseCreditUnits,
      state: result.ended ? 'settled' : 'active', view: deadOrGoldExpansionView(result),
    };
    if (result.ended) {
      session.precision = makeRoundPrecision(expansionExactAward(session), result.baseCreditUnits, random);
      session.returnedUnits = session.precision.creditedUnits;
      this.cents += Number(session.returnedUnits);
      this.credits++;
    }
    this.accepted.set(op.id, session);
    return session;
  }
  private async send(op: ExpansionAction) {
    this.busy = true; this.error = ''; this.notify();
    const delay = slow ? 1900 : 210;
    slow = false; ui('slow').setAttribute('aria-pressed', 'false');
    await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const session = this.accepted.get(op.id) ?? this.accept(op);
      if (drop) {
        drop = false; ui('drop').setAttribute('aria-pressed', 'false');
        this.error = english ? 'Response lost' : 'Ответ потерян';
      } else {
        this.sessions = [session]; this.wallet = { balance: this.cents / 100 }; this.pending = undefined;
      }
    } catch (e) { this.error = String((e as Error).message); this.pending = undefined; }
    this.busy = false; this.notify();
  }
  summary() { return { debits: this.debits, credits: this.credits, pending: this.pending?.id, balance: this.wallet.balance,
    session: this.sessions[0], busy: this.busy }; }
}

const client = new LocalClient();
// This page has its own audio instance. Keep the hall's stored preferences intact.
const setMuted = gameAudio.setMuted.bind(gameAudio);
gameAudio.setMuted = muted => {
  try {
    const saved = ['royal-muted','royal-volume','royal-casino-ambience'].map(key => [key,localStorage.getItem(key)] as const);
    setMuted(muted);
    for (const [key,value] of saved) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key,value);
    }
  } catch { setMuted(muted); }
};
gameAudio.setMuted(true);
const demoWallet = Object.defineProperties(new EventTarget(), {
  accountId: { get: () => client.accountId }, wallet: { get: () => client.wallet },
  busy: { value: false }, hasExternalBusy: { value: () => false },
});
Object.assign(globalThis, { [GAME_HOST_KEY]: {
  apiVersion: 1, manualStakes: 1, royalStakeLimit: 1, expansionClient: client, demoWallet, gameAudio, i18n,
  walletCoins: (n: number) => n.toFixed(2),
}});
const dialog = ui('mini-dialog') as HTMLDialogElement;
const viewport = new GameViewport(dialog);
const chat = installGameChat(ui('dock'), dialog);
const message = (name:string, text:string, tone:string) => {
  const line = document.createElement('p');
  line.style.setProperty('--tone', tone);
  for (const [tag, value] of [['i',name[0]], ['strong',name], ['span',text]]) {
    const element = document.createElement(tag); element.textContent = value; line.append(element);
  }
  const log = document.querySelector('.chat-log')!;
  log.append(line); log.scrollTop = log.scrollHeight;
};
if (english) {
  document.querySelector('.chat-heading strong')!.textContent = 'Hall chat';
  ui('local').textContent = 'Local preview chat';
  ui('pause').setAttribute('aria-label','Pause');
  ui('reopen').setAttribute('aria-label','Reopen');
  ui('reopen').title = 'Reopen';
  ui('chat-text').setAttribute('aria-label','Message');
  document.querySelector('#chat-form button')!.setAttribute('aria-label','Add');
  (ui('chat-text') as HTMLInputElement).placeholder = 'Type a message';
  const names: Record<string,string> = {lab:'Preview',trigger:'Three safes',pair:'Match',blast:'Dynamite',miss:'No match',big:'Big payout',
    drop:'Drop reply',slow:'Delay reply',language:'Русский','fixture-hint':'Virtual coins. Nothing leaves this page.'};
  for (const key of Object.keys(names)) ui(key).textContent = names[key];
}
message('Mira', english ? 'How do I collect a shelf?' : 'А как забрать целую полку?', '#f0b978');
message('Rio', english ? 'Match the portrait to the poster on the right.' : 'Слева и справа должен быть один и тот же герой.', '#6fceb8');
message('Mira', english ? 'And the gold bullet?' : 'А золотая пуля?', '#f0b978');
message('Jack', english ? 'It doubles the loot on that shelf.' : 'Удваивает добычу на своей полке.', '#d7a7ee');
ui('chat-form').onsubmit = event => {
  event.preventDefault();
  const input = ui('chat-text') as HTMLInputElement;
  if (input.value.trim()) { message(english?'You':'Вы', input.value.trim(), '#fae5ac'); chat.messageReceived(); input.value = ''; }
};
let game: GameModuleInstance | undefined, paused = false;
function open() {
  game?.destroy();
  ui('mini-game').replaceChildren();
  game = mount(ui('mini-game'));
  paused = false; ui('pause').textContent = 'Ⅱ';
}
ui('lab').onclick = () => {
  const tools = ui('demo-tools');
  tools.hidden = !tools.hidden; ui('lab').setAttribute('aria-expanded', String(!tools.hidden));
};
for (const name of ['drop','slow','trigger','pair','blast','big','miss']) {
  ui(name).onclick = () => {
    if (name === 'drop') drop = !drop;
    else if (name === 'slow') slow = !slow;
    else force = force === name ? '' : name;
    for (const id of ['drop','slow','trigger','pair','blast','big','miss'])
      ui(id).setAttribute('aria-pressed',String(id === 'drop' ? drop : id === 'slow' ? slow : force === id));
    ui('lab').click();
  };
}
ui('language').onclick = () => { const url = new URL(location.href); url.searchParams.set('lang', english ? 'ru' : 'en'); location.href = url.href; };
ui('reopen').onclick = open;
ui('pause').onclick = () => { paused = !paused; paused ? game?.pause?.() : game?.resume?.(); ui('pause').textContent = paused ? '▶' : 'Ⅱ'; };
dialog.oncancel = e => { e.preventDefault(); };
dialog.showModal();
open();
Object.assign(globalThis, { galleryCheck: () => ({ ...client.summary(), view: game?.getState?.() }) });
window.addEventListener('pagehide', () => { game?.destroy(); viewport.destroy(); }, { once:true });
