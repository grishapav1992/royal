import {canRecoverOperation} from '../../src/ui/operationFeedback';
import {ActionGameLayout} from '../../src/ui/ActionGameLayout';
import {syncStakeSelect} from '../../src/ui/stakeSelection';
import {stakeRulesHtml} from '../../src/ui/stakeRules';
import {ROYAL_GAME_STAKE_UNITS as PENALTY_BETS} from '../../src/shared/gameStakes';
import { PENALTY_GAME, PENALTY_RISKS, penaltyPathQuote, type PenaltyHero, type PenaltyRisk, type PenaltyView } from '../../src/shared/crLeo';
import { expansionClient as client } from '../../src/wallet/ExpansionClient';
import { demoWallet } from '../../src/wallet/WalletClient';
import { isWallHit } from './crLeoFreeKick';
import { CrLeoScene } from './CrLeoScene';
import { CrLeoAudio } from './CrLeoAudio';
import { language, locale } from '../../src/i18n/index';
import './cr-leo.css';

const text = (ru: string, en: string) => language === 'en' ? en : ru;
const money = (v: string) => (Number(v) / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const multiplier = (risks: PenaltyRisk[]) => risks.length ? '≈' + (Number(penaltyPathQuote('1000000', risks)) / 1000000).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '×' : text('1,00×', '1.00×');
const NAME = { safe: text('Пенальти', 'Penalty'), sharp: text('Штрафной', 'Free kick'), extreme: text('Дальний', 'Long shot') } as const;
const PLACE = { safe: text('Пенальти, 11 м', 'Penalty, 11 m'), sharp: text('Штрафной, 20 м', 'Free kick, 20 m'), extreme: text('Дальний, 30 м', 'Long shot, 30 m') } as const;
const ABOUT = { safe: text('11 м', '11 m'), sharp: text('20 м<i>, стенка 5</i>', '20 m<i>, wall of 5</i>'), extreme: text('30 м<i>, стенка 3</i>', '30 m<i>, wall of 3</i>') } as const;
export class CrLeoUI {
  private priorities: ActionGameLayout;
  private root = document.createElement('section');
  private scene: CrLeoScene;
  private audio = new CrLeoAudio();
  private hero: PenaltyHero = 'cr';
  private risk: PenaltyRisk = 'safe';
  private stake = '10';
  private seen = '';
  private owner = client.accountId;
  private action = '';
  private error = '';
  private frame = 0;
  private alive = true;
  private shownBalance = '0';
  private selectionPreview = false;
  private controlsKey = '';
  private loadingKey = '';
  private pipsKey = '';
  private epoch = 0;
  private goalsShown = '';
  private sizes: ResizeObserver;
  private onChange = () => this.sync();
  private onVisibility = () => { if (document.hidden) this.audio.silence(); else { this.scene.skipPastSounds(); void this.audio.unlock(); } };
  constructor(host: HTMLElement, preview?: { hero: PenaltyHero; risk: PenaltyRisk }) {
    if (preview) { this.hero = preview.hero; this.risk = preview.risk; }
    this.root.className = 'cr-leo'; this.root.dataset.loading = 'true'; this.root.setAttribute('aria-label', 'CR vs. Leo');
    this.root.innerHTML = `<div class="cl-loader" data-loader><div class="cl-loader-mark" aria-hidden="true">CR <i>vs.</i> <span>Leo</span></div><strong data-load-title>${text('Готовим стадион', 'Preparing the stadium')}</strong><div class="cl-loader-meter"><progress max="100" value="0" aria-label="${text('Загрузка игры', 'Loading the game')}" data-load-progress></progress><span data-load-percent>0%</span></div><button type="button" data-load-retry hidden>${text('Повторить загрузку', 'Try loading again')}</button></div>
      <header class="cl-header"><div class="cl-brand"><b>CR</b><i>vs.</i><b>Leo</b></div><div class="cl-tools"><button type="button" data-rules>${text('Как играть', 'How to play')}</button><button type="button" data-sound aria-pressed="true">${text('Звук включён', 'Sound on')}</button></div></header>
      <div class="cl-stage"><canvas aria-label="${text('Пенальти на дневном стадионе', 'Penalty kick in a daytime stadium')}"></canvas><div class="cl-spot"><b data-hero-name>CR</b><span data-situation>${text('Пенальти, 11 м', 'Penalty, 11 m')}</span></div><div class="cl-sum" data-sum><span data-caption>${text('Твоя серия', 'Your series')}</span><strong data-award>${text('0,00', '0.00')}</strong><span data-detail></span></div><div class="cl-moment" data-moment hidden><b data-moment-title></b><span data-moment-detail></span></div><div class="cl-recovery" hidden data-recovery><span>${text('Результат запроса ещё не подтверждён.', 'The result of this request is not confirmed yet.')}</span><button type="button" data-retry>${text('Проверить ту же операцию', 'Check the same operation')}</button></div><p class="cl-error" role="alert"></p></div>
      <ol class="cl-track" aria-label="${text('Серия из пяти ударов и выплаты', 'Series of five shots and payouts')}" data-progress></ol>
      <div class="cl-controls"><div class="cl-choose"><div><span class="cl-label">${text('Твой игрок', 'Your player')}</span><div class="cl-heroes"><button type="button" data-hero="cr" aria-pressed="true" aria-label="${text('CR, бьёт правой', 'CR, right-footed')}"><i class="cl-mini cl-mini-cr"></i><span><b>CR</b> <small>${text('правая', 'right')}</small></span></button><button type="button" data-hero="leo" aria-pressed="false" aria-label="${text('Leo, бьёт левой', 'Leo, left-footed')}"><i class="cl-mini cl-mini-leo"></i><span><b>Leo</b> <small>${text('левая', 'left')}</small></span></button></div></div></div>
      <div class="cl-risk-panel"><span class="cl-label">${text('Тип удара и шанс гола', 'Shot type and goal chance')}</span><div class="cl-risks">${Object.entries(PENALTY_RISKS).map(([id, v]) => `<button type="button" data-risk="${id}" aria-pressed="${id === 'safe'}"><b>${NAME[id as PenaltyRisk]}</b><em>${v.chance}%</em><small>${ABOUT[id as PenaltyRisk]}</small></button>`).join('')}</div></div>
      <div class="cl-betting"><div class="cl-bank"><span class="cl-balance"><span>${text('Баланс USDT', 'USDT balance')}</span><b data-balance>...</b></span><label><span>${text('Ставка', 'Stake')}</span><select aria-label="${text('Ставка', 'Stake')}" data-stake>${PENALTY_BETS.map(n => `<option value="${n}">${Number(n) / 100}</option>`).join('')}</select></label></div><div class="cl-actions"><button type="button" class="cl-take" data-take disabled></button><button type="button" class="cl-primary" data-shoot></button></div></div></div>
      <footer class="cl-footer"><p role="status" data-status>${text('Выбери своего игрока.', 'Choose your player.')}</p><span>${text('Серия до 5 ударов', 'Up to 5 shots per series')}</span></footer><p class="cl-hint" data-hint hidden>${text('Игрок выбирается на всю серию. Тип удара можно менять перед каждым ударом.', 'You pick the player for the whole series. You can change the shot type before every shot.')}</p>
      <dialog class="cl-dialog"><button data-close aria-label="${text('Закрыть правила', 'Close the rules')}">×</button><span class="cl-label">CR vs. Leo</span><h2>${text('Пять ударов. Одно решение.', 'Five shots. One decision.')}</h2><p>${text('Выбери игрока, ставку и риск первого удара. Перед каждым следующим ударом риск можно изменить. Первая кнопка списывает одну ставку и выполняет первый удар. После гола можно забрать всю доступную выплату или рискнуть следующим ударом. Промах теряет ставку и всю незабранную выплату серии. Пятый гол оплачивается автоматически.', 'Choose your player, your stake and the risk of the first shot. You can change the risk before every next shot. The shoot button takes one stake and plays the first shot. After a goal you can cash out the full available payout or risk it on the next shot. A miss loses the stake and the whole payout you have not cashed out. The fifth goal is paid automatically.')}</p><p>${text('Пенальти: 75% гола. Ближний штрафной со стенкой из пяти игроков: 60%. Дальний штрафной со стенкой из трёх игроков: 45%. CR и Leo имеют одинаковую математику. Сектор ворот выбирается случайно и не меняет шанс гола или выплату. Сила нажатия, скорость реакции и движения игроков не меняют вероятность.', 'Penalty: 75% chance of a goal. Free kick with a wall of five players: 60%. Long shot with a wall of three players: 45%. The maths is the same for CR and Leo. The target area of the goal is random and does not change the chance of a goal or the payout. How hard or how fast you press and how the players move do not change the odds.')}</p><p>${text('Коэффициенты на экране приблизительные. Сумма на кнопке показана без долей цента, которые учитываются при завершении серии. Выплата рассчитывается по вероятности всей успешной серии. Расчётный возврат 99%, одинаковый для любого сочетания рисков и любого выбранного момента остановки после гола.', 'The multipliers on the screen are approximate. The amount on the button leaves out fractions of a cent, which are counted when the series ends. The payout is based on the probability of the whole successful series. The expected return is 99%, the same for any mix of risks and for any moment you choose to stop after a goal.')}</p><p>${text('Между ударами нет таймера. Закрытие окна сохраняет серию. При потере ответа проверяется тот же запрос, новая ставка не создаётся.', 'There is no timer between shots. Closing the window keeps your series. If a reply is lost, the same request is checked and no new stake is placed.')}</p>${stakeRulesHtml()}</dialog>`;
    host.replaceChildren(this.root);
    const priorityButton=document.createElement('button');priorityButton.type='button';priorityButton.dataset.options='';priorityButton.textContent='⚙';priorityButton.setAttribute('aria-label',text('Настройки игры', 'Game settings'));
    this.find('.cl-choose').append(priorityButton);
    this.priorities=new ActionGameLayout(host,this.root,priorityButton,['[data-rules]','[data-sound]','[data-hint]'].map(selector=>this.find(selector)),text('Настройки серии', 'Series settings'),text('Закрыть', 'Close'));
    this.sizes = new ResizeObserver(() => { this.root.dataset.short = String(this.root.offsetHeight < 570); this.root.dataset.narrow = String(this.root.offsetWidth < 720); }); this.sizes.observe(this.root);
    this.scene = new CrLeoScene(this.find('canvas'), event => { if (!document.hidden) this.audio.event(event, this.hero); });
    this.scene.select(this.hero, this.risk);
    this.root.addEventListener('pointerdown', () => void this.audio.unlock(), { capture: true });
    this.root.addEventListener('keydown', () => void this.audio.unlock(), { capture: true });
    const soundButton = this.find('[data-sound]'); soundButton.textContent = this.soundLabel(); soundButton.setAttribute('aria-pressed', String(this.audio.enabled));
    void this.audio.unlock();
    this.find('[data-load-retry]').onclick = () => this.scene.retryAssets();
    this.root.querySelectorAll<HTMLButtonElement>('[data-hero]').forEach(b => b.onclick = () => { if (this.blocked() || this.active()) return; this.hero = b.dataset.hero as PenaltyHero; this.selectionPreview = true; this.scene.select(this.hero, this.risk); this.syncControls(); });
    this.root.querySelectorAll<HTMLButtonElement>('[data-risk]').forEach(b => b.onclick = () => { if (this.blocked()) return; this.risk = b.dataset.risk as PenaltyRisk; this.scene.chooseRisk(this.risk); if (!this.active()) { this.selectionPreview = true; this.scene.select(this.hero, this.risk); } this.syncControls(); });
    this.find<HTMLSelectElement>('[data-stake]').onchange = e => { if (!this.active() && !this.blocked()) { this.stake = (e.target as HTMLSelectElement).value; this.syncControls(); } };
    this.find('[data-shoot]').onclick = () => void this.send('kick');
    this.find('[data-take]').onclick = () => void this.send('cashout');
    this.find('[data-sound]').onclick = () => { this.audio.toggle(); const b = this.find('[data-sound]'); b.textContent = this.soundLabel(); b.setAttribute('aria-pressed', String(this.audio.enabled)); };
    const dialog = this.find<HTMLDialogElement>('dialog'); this.find('[data-rules]').onclick = () => dialog.showModal(); this.find('[data-close]').onclick = () => dialog.close();
    this.find('[data-retry]').onclick = async () => { try { await client.retry(); } catch {} this.sync(); };
    document.addEventListener('visibilitychange', this.onVisibility);
    client.addEventListener('change', this.onChange); demoWallet.addEventListener('change', this.onChange);
    this.sync(); void client.refresh(); this.frame = requestAnimationFrame(t => this.tick(t));
  }
  private find<T extends HTMLElement = HTMLElement>(selector: string): T { return this.root.querySelector<T>(selector)!; }
  private soundLabel() { return this.audio.enabled ? text('Звук включён', 'Sound on') : text('Звук выключен', 'Sound off'); }
  private text(selector: string, value: string) { const node = this.find(selector); if (node.textContent !== value) node.textContent = value; }
  private session() { return client.sessions.find(s => s.gameId === PENALTY_GAME); }
  private active() { return this.session()?.state === 'active'; }
  private blocked() { return client.busy || !!client.pending || !!this.action || this.scene.state().busy; }
  private sync() {
    if (!this.alive) return;
    if (this.owner !== client.accountId) { this.owner = client.accountId; this.epoch++; this.seen = ''; this.controlsKey = ''; this.pipsKey = ''; this.action = ''; this.error = ''; this.hero = 'cr'; this.risk = 'safe'; this.stake = '10'; this.scene.select(this.hero, this.risk); }
    const s = this.session(), v = s?.view.penalty, key = s && v ? s.id + ':' + v.revision : '';
    if (v && key !== this.seen) {
      const cashout = this.action === 'cashout';
      this.seen = key; this.hero = v.hero; this.risk = cashout ? this.risk : v.risk; this.stake = s!.stakeUnits; this.selectionPreview = false;
      this.scene.show(v, !!this.action && !document.hidden, cashout);
    }
    this.syncControls();
  }
  private syncControls() {
    const s = this.session(), active = s?.state === 'active', busy = this.blocked(), ready = !!client.accountId && this.scene.ready();
    const key = JSON.stringify([s?.id,s?.view.penalty?.revision,active,this.scene.state().reveal,busy,ready,client.loading,client.pending?.id,client.busy,client.wallet?.balance,this.hero,this.risk,this.stake,this.error,client.error]); if (key === this.controlsKey) return; this.controlsKey = key;
    this.root.querySelectorAll<HTMLButtonElement>('[data-hero]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.hero === this.hero)); b.disabled = !!active || busy; });
    this.root.querySelectorAll<HTMLButtonElement>('[data-risk]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.risk === this.risk)); b.disabled = busy; });
    const select = this.find<HTMLSelectElement>('[data-stake]'); this.stake = syncStakeSelect(select,this.stake,PENALTY_BETS,!!active||busy);
    const shoot = this.find<HTMLButtonElement>('[data-shoot]'); shoot.disabled = busy || !ready || client.loading || !active && Number(this.stake) > (client.wallet?.balance ?? 0) * 100;
    const v = this.selectionPreview ? undefined : s?.view.penalty, shots = v?.shots ?? [], reveal = this.scene.state().reveal;
    const won = (reveal ? shots : shots.slice(0, -1)).filter(shot => shot.goal).map(shot => shot.risk ?? v!.risk), over = !!v && v.status !== 'playing';
    const title = !reveal ? text('МЯЧ В ИГРЕ', 'BALL IN PLAY') : active ? text('СЛЕДУЮЩИЙ УДАР', 'NEXT SHOT') : over ? text('НОВАЯ СЕРИЯ', 'NEW SERIES') : this.risk === 'safe' ? text('БИТЬ ПЕНАЛЬТИ', 'PENALTY KICK') : text('БИТЬ ШТРАФНОЙ', 'FREE KICK');
    const detail = !reveal ? '\u00a0' : active ? text('гол даст ', 'goal pays ') + money(penaltyPathQuote(this.stake, [...won, this.risk])) : text('ставка ', 'stake ') + money(this.stake);
    shoot.innerHTML = `${title}<small>${detail}</small>`;
    const take = this.find<HTMLButtonElement>('[data-take]'), canTake = active && reveal && !!s?.view.penalty;
    take.disabled = busy || !ready || !canTake; take.dataset.live = String(!take.disabled);
    take.innerHTML = canTake ? `${text('ЗАБРАТЬ', 'CASH OUT')}<b data-take-value>${money(s!.view.penalty!.availableUnits)}</b>` : text('ЗАБРАТЬ<small>после гола</small>', 'CASH OUT<small>after a goal</small>');
    this.text('[data-situation]', PLACE[this.risk]);
    this.find('canvas').setAttribute('aria-label',this.risk==='sharp'?text('Ближний штрафной со стенкой из пяти игроков', 'Free kick with a wall of five players'):this.risk==='extreme'?text('Дальний штрафной со стенкой из трёх игроков', 'Long shot with a wall of three players'):text('Удар по воротам на дневном стадионе', 'Shot at goal in a daytime stadium'));
    this.text('[data-hero-name]', this.hero === 'cr' ? 'CR' : 'Leo');
    this.find('[data-recovery]').hidden = !canRecoverOperation(client);
    this.find<HTMLButtonElement>('[data-retry]').disabled = client.busy || client.loading;
    this.text('.cl-error', this.error || client.error);
  }
  private tick(now: number) {
    if (!this.alive) return;
    const loading = this.scene.loading();
    const loadingKey = JSON.stringify(loading);
    if (loadingKey !== this.loadingKey) {
      this.loadingKey = loadingKey; this.root.dataset.loading = String(!loading.ready);
      this.find('[data-loader]').hidden = loading.ready;
      this.find<HTMLProgressElement>('[data-load-progress]').value = loading.percent;
      this.text('[data-load-percent]', loading.percent + '%');
      this.text('[data-load-title]', loading.failed ? text('Не удалось загрузить графику', 'Could not load the graphics') : text('Готовим стадион', 'Preparing the stadium'));
      this.find<HTMLButtonElement>('[data-load-retry]').hidden = !loading.failed;
      this.find<HTMLButtonElement>('[data-load-retry]').disabled = loading.loading;
      if (loading.ready) this.root.style.setProperty('--ball', `url(${this.scene.ballIcon()})`);
    }
    this.scene.paint(now);
    const state = this.scene.state(now), s = this.session(), v = this.selectionPreview ? undefined : s?.view.penalty;
    const shots = v?.shots ?? [], shown = state.reveal ? shots : shots.slice(0, -1), goals = shown.filter(s => s.goal).length;
    const terminal = !!v && v.status !== 'playing' && state.reveal;
    const paid = terminal && (v.status === 'banked' || v.status === 'complete');
    const lost = terminal && !paid;
    this.root.dataset.state = s?.state ?? 'idle'; this.root.dataset.revision = String(v?.revision ?? 0); this.root.dataset.hero = this.hero; this.root.dataset.risk = this.risk;
    const won = shown.filter(shot => shot.goal).map(shot => shot.risk ?? v!.risk);
    // Money only. Before the first goal there is nothing to take yet.
    this.text('[data-caption]', paid ? text('Выплата', 'Payout') : lost ? text('Серия завершена', 'Series over') : won.length ? text('Можно забрать', 'Ready to cash out') : text('Твоя серия', 'Your series'));
    this.text('[data-award]', paid ? money(s!.returnedUnits) : lost || !won.length ? money('0') : money(penaltyPathQuote(this.stake, won)));
    const profit = paid ? BigInt(s!.returnedUnits) - BigInt(s!.stakeUnits) : 0n;
    this.text('[data-detail]', paid ? text('Прибыль ', 'Profit ') + (profit < 0n ? '' : '+') + money(String(profit)) : lost ? text('Ставка ', 'Stake ') + money(this.stake) : won.length ? multiplier(won) : text('Первый гол даст ', 'First goal pays ') + money(penaltyPathQuote(this.stake, [this.risk])));
    const goalsKey = v ? s!.id + ':' + won.length : '';
    const fresh = goalsKey !== this.goalsShown && won.length > 0 && state.busy && state.reveal;
    if (goalsKey !== this.goalsShown) { if (fresh) { const sum = this.find('[data-sum]'); sum.classList.remove('cl-pop'); void sum.offsetWidth; sum.classList.add('cl-pop'); } this.goalsShown = goalsKey; }
    const moment = this.find('[data-moment]'), shout = this.scene.shout(now); moment.hidden = !v || !state.reveal || !terminal && !state.busy; this.root.dataset.momentVisible = String(!moment.hidden);
    if (!moment.hidden) {
      moment.dataset.tone = paid ? 'paid' : lost ? 'miss' : 'goal';
      this.text('[data-moment-title]', paid ? v.status === 'complete' ? !state.busy || shout ? this.hero === 'cr' ? 'SIUUU!' : 'LEO!' : text('5 ИЗ 5!', '5 OUT OF 5!') : text('ЗАБРАЛ!', 'CASHED OUT!') : lost ? isWallHit(shots.at(-1),v?.risk) ? text('СТЕНКА', 'THE WALL') : shots.at(-1)?.finish === 'save' ? text('СЕЙВ', 'SAVED') : shots.at(-1)?.finish === 'post' ? text('ШТАНГА', 'THE POST') : text('МИМО', 'MISSED') : text('ГОООЛ!', 'GOOOAL!'));
      this.text('[data-moment-detail]', paid ? text('Выплата ', 'Payout ') + money(s!.returnedUnits) + ' USDT' : lost ? text('Новая серия, новый шанс', 'New series, new chance') : ''); this.find('[data-moment-detail]').hidden = !terminal;
    }
    const path = (count: number) => Array.from({ length: count }, (_, i) => won[i] ?? this.risk);
    const trackKey = JSON.stringify([shown.map(shot => shot.goal), state.reveal, terminal, shots.length, won, this.risk]);
    if (trackKey !== this.pipsKey) {
      this.pipsKey = trackKey;
      this.find('[data-progress]').innerHTML = Array.from({ length: 5 }, (_, i) => {
        const shot = shown[i], mode = shot ? shot.goal ? 'goal' : 'miss' : terminal ? 'idle' : i === shown.length ? shots.length > shown.length ? 'live' : 'next' : 'idle';
        return `<li data-step="${i + 1}" data-s="${mode}" aria-label="${text('Удар', 'Shot')} ${i + 1}: ${shot ? shot.goal ? text('гол', 'goal') : text('промах', 'miss') : text('ожидается', 'to come')}, ${text('выплата', 'payout')} ${multiplier(path(i + 1))}"><span class="n">${mode === 'miss' ? '×' : i + 1}<i class="${fresh && i === won.length - 1 ? 'cl-fresh' : ''}"></i></span><b>${multiplier(path(i + 1))}</b></li>`;
      }).join('');
    }
    const balance = String(Math.round((client.wallet?.balance ?? 0) * 100)); if (state.reveal) this.shownBalance = balance;
    this.text('[data-balance]', client.wallet ? money(this.shownBalance) : '...');
    this.text('[data-status]', client.busy ? this.action === 'cashout' ? text('Подтверждаем выплату…', 'Confirming the payout…') : text('Принимаем удар…', 'Taking the shot…') : !this.scene.ready() ? text('Готовим стадион…', 'Preparing the stadium…') : state.busy ? state.phase === 'shooting' ? text('Мяч в игре.', 'Ball in play.') : paid ? text('Победа подтверждена.', 'Win confirmed.') : terminal ? text('Серия завершена.', 'Series over.') : text('Гол подтверждён.', 'Goal confirmed.') : activeText(v));
    if (Math.floor(now / 100) !== Number(this.root.dataset.controlTick)) { this.root.dataset.controlTick = String(Math.floor(now / 100)); this.root.dataset.audio = JSON.stringify(this.audio.state()); this.syncControls(); }
    this.frame = requestAnimationFrame(t => this.tick(t));
  }
  private async send(move: 'kick' | 'cashout') {
    if (this.blocked() || !this.scene.ready() || !client.accountId || document.hidden) return;
    const s = this.session(), v = s?.view.penalty, active = s?.state === 'active';
    const account = client.accountId, epoch = this.epoch;
    this.error = ''; this.action = move; this.selectionPreview = false; void this.audio.unlock(); this.syncControls();
    try {
      if (active && v) await client.act({ gameId: PENALTY_GAME, action: 'move', sessionId: s.id, revision: v.revision, move: move === 'kick' ? 'penalty-kick' : 'cashout', ...(move === 'kick' ? { penaltyRisk: this.risk } : {}) });
      else if (move === 'kick') await client.act({ gameId: PENALTY_GAME, action: 'start', stakeUnits: this.stake, settings: { penalty: { hero: this.hero, risk: this.risk } } });
    } catch (e) { if (account === client.accountId && epoch === this.epoch) this.error = (e as Error).message; }
    finally { if (this.alive && account === client.accountId && epoch === this.epoch) { this.action = ''; this.sync(); } }
  }
  destroy() { this.alive = false; document.removeEventListener('visibilitychange', this.onVisibility); cancelAnimationFrame(this.frame); client.removeEventListener('change', this.onChange); demoWallet.removeEventListener('change', this.onChange); this.find<HTMLDialogElement>('dialog').close(); this.audio.destroy(); this.scene.destroy(); this.sizes.disconnect(); this.priorities.destroy();this.root.remove(); }
}
function activeText(v?: PenaltyView) { return v?.status === 'playing' ? text('Продолжи серию или забери выплату. Время не ограничено.', 'Continue the series or cash out. There is no time limit.') : text('Выбери игрока и тип удара. Первый удар начинает серию.', 'Choose a player and a shot type. The first shot starts the series.'); }
