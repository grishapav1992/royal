import { t as translateText, tr } from '../i18n/index';
import { gameModuleContract } from '../modules/GameModuleCatalog';
import { EXPANSION_NAMES, type ExpansionGameId } from '../shared/casinoExpansion';
import { expansionClient as client } from '../wallet/ExpansionClient';
import { demoWallet } from '../wallet/WalletClient';
import './retired-arcade-rounds.css';

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]!));
const isArchived = (id: string) => !gameModuleContract(id);
type RetiredArcadeRound = { accountId: string; gameId: ExpansionGameId; sessionId: string };
export const retiredGameName = (id: RetiredArcadeRound['gameId']) => EXPANSION_NAMES[id];
export const ownsRetiredArcadeRound = (round: RetiredArcadeRound) =>
  isArchived(round.gameId) && client.accountId === round.accountId && demoWallet.accountId === round.accountId
  && client.sessions.some(session => session.gameId === round.gameId && session.id === round.sessionId && session.state === 'active');

/** Removed games are reachable only to finish an existing round or confirm its saved request. */
export class RetiredArcadeRounds {
  private destroyed = false;
  private checking = false;
  private error = '';
  private change = () => this.render();

  private selected?: RetiredArcadeRound;

  constructor(private host: HTMLElement) {
    client.addEventListener('change', this.change);
    demoWallet.addEventListener('change', this.change);
    this.render();
  }

  private render() {
    if (this.destroyed) return;
    const account = client.accountId;
    const owned = !!account && account === demoWallet.accountId;
    const sessions: { id: string; gameId: RetiredArcadeRound['gameId'] }[] = owned ? client.sessions.filter(session => session.state === 'active' && isArchived(session.gameId)) : [];
    const pending = owned && client.pending && isArchived(client.pending.gameId) ? client.pending : undefined;
    const visible = sessions.length > 0 || !!pending;
    this.host.hidden = !visible;
    if (this.selected && !ownsRetiredArcadeRound(this.selected)) {
      this.selected = undefined;
      this.error = '';
    }
    if (!visible) { this.host.replaceChildren(); return; }
    const blocked = this.checking || client.busy || client.loading;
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

  private async retry(accountId: string, requestId: string, gameId: RetiredArcadeRound['gameId']) {
    if (this.checking || client.busy || client.loading || client.accountId !== accountId || demoWallet.accountId !== accountId
      || client.pending?.id !== requestId || client.pending.gameId !== gameId || !isArchived(gameId)) return;
    this.checking = true; this.error = ''; this.render();
    try { await client.retry(); }
    catch (error) { if (client.accountId === accountId) this.error = (error as Error).message; }
    finally { this.checking = false; this.render(); }
  }

  private async resume(round: RetiredArcadeRound) {
    if (this.checking || client.busy || client.loading || !ownsRetiredArcadeRound(round)) return;
    this.checking = true; this.error = ''; this.render();
    try {
      await client.refresh();
      if (client.error) throw Error(client.error);
      if (this.destroyed || !ownsRetiredArcadeRound(round)) return;
      this.selected = round;
    } catch (error) { if (client.accountId === round.accountId) this.error = (error as Error).message; }
    finally { this.checking = false; this.render(); }
  }

  destroy() {
    this.destroyed = true;
    client.removeEventListener('change', this.change);
    demoWallet.removeEventListener('change', this.change);
    this.host.replaceChildren();
  }
}
