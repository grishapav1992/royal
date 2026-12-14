import { t as translateText, tr } from '../i18n/index';
import { gameModuleContract } from '../modules/GameModuleCatalog';
import { EXPANSION_NAMES, type ExpansionGameId } from '../shared/casinoExpansion';
import { expansionClient as client } from '../wallet/ExpansionClient';
import { demoWallet } from '../wallet/WalletClient';
import { casinoClients } from '../wallet/CasinoClient';
import type { SessionGameId } from '../shared/casinoSessions';
import { minesClient } from '../wallet/MinesClient';
import './retired-arcade-rounds.css';

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]!));
const cards = casinoClients.demo;
const isArchived = (id: string) => !gameModuleContract(id);
type RetiredArcadeRound = { accountId: string; gameId: ExpansionGameId | SessionGameId | 'royal-mines'; sessionId: string };
export const retiredGameName = (id: RetiredArcadeRound['gameId']) => id === 'royal-mines' ? 'Royal Mines' : id === 'github-hilo' ? 'Hi-Lo' : EXPANSION_NAMES[id];
export const ownsRetiredArcadeRound = (round: RetiredArcadeRound) =>
  isArchived(round.gameId) && client.accountId === round.accountId && demoWallet.accountId === round.accountId
  && (round.gameId === 'royal-mines' ? minesClient.accountId === round.accountId && minesClient.session?.id === round.sessionId && minesClient.session.state === 'active'
    : round.gameId === 'github-hilo' ? cards.accountId === round.accountId && cards.sessions.some(s => s.id === round.sessionId && s.gameId === round.gameId && s.state === 'active')
    : client.sessions.some(session => session.gameId === round.gameId && session.id === round.sessionId && session.state === 'active'));

/** Removed games are reachable only to finish an existing round or confirm its saved request. */
export class RetiredArcadeRounds {
  private destroyed = false;
  private checking = false;
  private error = '';
  private change = () => this.render();

  private selected?: RetiredArcadeRound;

  constructor(private host: HTMLElement) {
    client.addEventListener('change', this.change);
    cards.addEventListener('change', this.change);
    minesClient.addEventListener('change', this.change);
    demoWallet.addEventListener('change', this.change);
    this.render();
  }

  private render() {
    if (this.destroyed) return;
    const account = client.accountId;
    const owned = !!account && account === demoWallet.accountId;
    const sessions: { id: string; gameId: RetiredArcadeRound['gameId'] }[] = owned ? client.sessions.filter(session => session.state === 'active' && isArchived(session.gameId)) : [];
    if (owned && minesClient.accountId === account && minesClient.session?.state === 'active') sessions.push({id:minesClient.session.id,gameId:'royal-mines'});
    if (owned && cards.accountId === account) {
      for (const {id, gameId, state} of cards.sessions) if (state === 'active' && isArchived(gameId)) sessions.push({id, gameId});
    }
    const pending = !owned ? undefined
      : client.pending && isArchived(client.pending.gameId) ? client.pending
      : minesClient.accountId === account && minesClient.pending ? {...minesClient.pending,gameId:'royal-mines' as const}
      : cards.accountId === account ? cards.pending : undefined;
    const visible = sessions.length > 0 || !!pending;
    this.host.hidden = !visible;
    if (this.selected && !ownsRetiredArcadeRound(this.selected)) {
      this.selected = undefined;
      this.error = '';
    }
    if (!visible) { this.host.replaceChildren(); return; }
    const blocked = this.checking || client.busy || client.loading || minesClient.busy || minesClient.loading || cards.busy || cards.loading;
    this.host.innerHTML = tr`<section class="retired-arcade-rounds" aria-label="Сохранённые партии"><h3>Завершить сохранённое</h3><p>Эти игры убраны из зала. Сохранённую партию можно закончить, прежний ход можно проверить.</p>${pending ? tr`<button type="button" data-retired-retry ${blocked ? 'disabled' : ''}><strong>${escape(retiredGameName(pending.gameId))}</strong><span>Проверить прежний ход</span></button>` : ''}${sessions.map(session => tr`<button type="button" data-retired-session="${escape(session.id)}" ${blocked ? 'disabled' : ''}><strong>${escape(retiredGameName(session.gameId))}</strong><span>Продолжить сохранённую партию</span></button>`).join('')}<p class="retired-round-error" role="status">${escape(this.error || client.error || (blocked ? translateText('Проверяем сохранённую партию…') : ''))}</p></section>`;
    this.host.querySelector<HTMLButtonElement>('[data-retired-retry]')?.addEventListener('click', () => {
      if (account && pending) void this.retry(account, pending.id, pending.gameId);
    });
    this.host.querySelectorAll<HTMLButtonElement>('[data-retired-session]').forEach(button => {
      const session = sessions.find(value => value.id === button.dataset.retiredSession);
      if (account && session) button.onclick = () => void this.resume({accountId:account, gameId:session.gameId, sessionId:session.id});
    });
    if (this.selected && !blocked && !pending) this.renderMoves(this.selected);
  }

  // This form only submits continuations of a session returned by the wallet.
  private renderMoves(round: RetiredArcadeRound) {
    const panel = document.createElement('div');
    this.host.querySelector('section')!.append(panel);
    const label = (text: string) => {
      const row = document.createElement('p');
      row.textContent = text;
      panel.append(row);
    };
    const button = (text: string, send: () => Promise<unknown>) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.textContent = text;
      control.onclick = async () => {
        if (this.destroyed || this.checking || !this.host.contains(control) || !ownsRetiredArcadeRound(round)) return;
        this.checking = true;
        this.error = '';
        this.render();
        try { await send(); }
        catch (error) { if (demoWallet.accountId === round.accountId) this.error = (error as Error).message; }
        finally { this.checking = false; this.render(); }
      };
      panel.append(control);
      return control;
    };
    const { sessionId } = round;
    if (round.gameId === 'royal-mines') {
      const session = minesClient.session!;
      label(translateText('Множитель') + ' ×' + session.multiplier);
      if (session.revealed.length) {
        const op = {action:'cashout' as const, sessionId};
        button(translateText('Забрать выигрыш'), () => minesClient.act(op));
      }
      for (let cell = 0; cell < 25; cell++) {
        if (session.revealed.includes(cell)) continue;
        const op = {action:'reveal' as const, sessionId, cell};
        button(translateText('Открыть ячейку') + ' ' + (cell + 1), () => minesClient.act(op));
      }
      return;
    }
    if (round.gameId === 'github-hilo') {
      const session = cards.sessions.find(s => s.id === sessionId && s.state === 'active');
      if (!session) return;
      const gameId = session.gameId;
      label((session.cards ?? []).map(card => String(card.rank)).join(' / ') + ' ×' + session.multiplier);
      if (session.steps > 0) button(translateText('Забрать выигрыш'), () => cards.act({action:'cashout',gameId,sessionId}));
      for (const choice of ['higher','lower'] as const) {
        const multiplier = session.next?.[choice];
        if (multiplier == null) continue;
        const text = choice === 'higher' ? translateText('Выше') : translateText('Ниже');
        button(text + ' ×' + multiplier, () => cards.act({action:'pick',gameId,sessionId,choice}));
      }
      return;
    }
    const session = client.sessions.find(s => s.id === sessionId && s.gameId === round.gameId && s.state === 'active');
    if (!session) return;
    const {view, gameId} = session;
    label([view.message, ...view.player, ...view.community, ...view.dealer].join(' '));
    for (const action of view.actions) {
      if (action.cost || action.perPick) continue;
      const {move, minPicks = 0, maxPicks = 0} = action;
      const picks = new Set<number>();
      const submit = button(action.label, () => client.act({action:'move', gameId, sessionId, move,
        ...(maxPicks ? {picks:[...picks]} : {})}));
      if (!maxPicks) continue;
      submit.disabled = minPicks > 0;
      const field = view.studio ?? view.variant;
      const count = move === 'unlock' ? 4 : move === 'reveal' ? 16 : view.player.length;
      const choices = move === 'roll' ? [2,3,4] : Array.from({length:count}, (_, index) => index);
      for (const index of choices) {
        if ((field?.kind === 'mines' || field?.kind === 'double-mines') && field.cells[index] !== 'hidden') continue;
        const choice = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.onchange = () => {
          if (input.checked && picks.size >= maxPicks) input.checked = false;
          if (input.checked) picks.add(index); else picks.delete(index);
          submit.disabled = picks.size < minPicks;
        };
        choice.append(input, String(move === 'roll' ? index : index + 1));
        panel.insertBefore(choice, submit);
      }
    }
  }

  private target(gameId: RetiredArcadeRound['gameId']) {
    return gameId === 'royal-mines' ? minesClient : gameId === 'github-hilo' ? cards : client;
  }

  private async retry(accountId: string, requestId: string, gameId: RetiredArcadeRound['gameId']) {
    const target = this.target(gameId);
    if (this.checking || client.busy || client.loading || client.accountId !== accountId || demoWallet.accountId !== accountId
      || target.accountId !== accountId || target.busy || target.loading || target.pending?.id !== requestId) return;
    this.checking = true; this.error = ''; this.render();
    try { await target.retry(); }
    catch (error) { if (client.accountId === accountId) this.error = (error as Error).message; }
    finally { this.checking = false; this.render(); }
  }

  private async resume(round: RetiredArcadeRound) {
    if (this.checking || client.busy || client.loading || !ownsRetiredArcadeRound(round)) return;
    this.checking = true; this.error = ''; this.render();
    try {
      const target = this.target(round.gameId);
      await target.refresh();
      if (target.error) throw Error(target.error);
      if (this.destroyed || !ownsRetiredArcadeRound(round)) return;
      this.selected = round;
    } catch (error) { if (client.accountId === round.accountId) this.error = (error as Error).message; }
    finally { this.checking = false; this.render(); }
  }

  destroy() {
    this.destroyed = true;
    client.removeEventListener('change', this.change);
    cards.removeEventListener('change', this.change);
    minesClient.removeEventListener('change', this.change);
    demoWallet.removeEventListener('change', this.change);
    this.host.replaceChildren();
  }
}
