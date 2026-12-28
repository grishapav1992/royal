import { t as translateText, tr, locale } from '../i18n/index';
import type { RoomScene } from '../game/RoomScene';
import { demoWallet, coins } from '../wallet/WalletClient';
import {providerCoins} from '../shared/demoWallet';
import { CLUB_FINE_SOURCE } from '../shared/security';
import { CASHIER_DEBIT_SOURCE, CASHIER_RETURN_SOURCE, CASHIER_SOURCE } from '../shared/cashBalance';
import { cashGamesShown } from '../network/apiBase';
import { followGameLabels } from './GameMoneyLabels';
import { followGameMoney } from '../wallet/GameMoney';
import { cryptoWallet } from '../wallet/CryptoClient';
import { NowPaymentsSandboxUI } from './NowPaymentsSandboxUI';
import { PromoCodeField } from './PromoCodeField';
import '../wallet.css';

export class DemoWalletUI {
  private button = document.createElement('button');
  private dialog = document.createElement('dialog');
  private message = '';
  private sandbox: NowPaymentsSandboxUI;
  private promo = new PromoCodeField(undefined, 'wallet');
  constructor(private scene: Pick<RoomScene, 'setLocked'>, notice: (message: string) => void) {
    this.button.type = 'button'; this.button.id = 'wallet-button'; this.button.className = 'wallet-button'; this.button.hidden = true;
    this.button.onclick = () => this.open();
    (document.querySelector('.header-wallets') ?? document.querySelector('.profile')!).append(this.button);
    this.dialog.id = 'wallet-dialog'; this.dialog.className = 'wallet-dialog';
    this.dialog.setAttribute('aria-labelledby', 'wallet-title');
    this.dialog.innerHTML = translateText(`<div class="wallet-heading"><div><span class="eyebrow">РОЯЛЬ</span><h2 id="wallet-title"></h2></div><button class="icon-button" id="wallet-close" aria-label="Закрыть кошелёк">×</button></div>
      <p class="wallet-total"><strong id="wallet-balance">…</strong><span id="wallet-unit"></span></p>
      <p id="wallet-pending" class="wallet-note" role="status" hidden></p>
      <p class="wallet-description"></p>
      <button id="wallet-cashier" class="primary-button" hidden>Открыть кассу</button>
      <p id="sandbox-disabled-note" class="wallet-note" role="status" hidden>Пополнение пока недоступно.</p>
      <p id="wallet-message" role="status" hidden></p><button id="wallet-retry" class="primary-button" hidden>Проверить операцию</button>
      <button id="wallet-refresh" class="text-button">Обновить баланс</button>
      <button id="wallet-provider-games" class="primary-button">Вернуться в зал</button>
      <h3>История операций</h3><ol id="wallet-history"></ol>`);
    document.body.append(this.dialog);
    this.sandbox = new NowPaymentsSandboxUI(this.dialog);
    this.dialog.querySelector('#wallet-provider-games')!.after(this.promo.element);
    followGameLabels(demoWallet, [this.promo.element]);
    this.dialog.querySelector<HTMLButtonElement>('#wallet-close')!.onclick = () => this.dialog.close();
    this.dialog.addEventListener('close', () => scene.setLocked(!!document.querySelector('dialog[open]')));
    this.dialog.querySelector<HTMLButtonElement>('#wallet-cashier')!.onclick = () => { this.dialog.close(); window.dispatchEvent(new Event('royal-open-crypto-wallet')); };
    this.dialog.querySelector<HTMLButtonElement>('#wallet-retry')!.onclick = () => {
      if (demoWallet.pending) void this.perform(() => demoWallet.retry());
    };
    this.dialog.querySelector<HTMLButtonElement>('#wallet-refresh')!.onclick = () => { void demoWallet.refresh(); };
    this.dialog.querySelector<HTMLButtonElement>('#wallet-provider-games')!.onclick = () => { this.dialog.close();  };
    demoWallet.addEventListener('change', () => this.render());
    const show = followGameMoney(demoWallet, cryptoWallet,
      () => notice(translateText('Деньги из кассы уже в играх. Теперь ставки идут на них.')));
    window.addEventListener('royal-account', event => {
      show((event as CustomEvent<string | null>).detail);
      if (!demoWallet.accountId) this.dialog.close();
    });
    window.addEventListener('royal-open-wallet', () => this.open());
    window.addEventListener('focus', () => { void demoWallet.refresh(); });
    this.render();
  }
  private open() {
    if (!demoWallet.accountId) return;
    this.message = ''; this.scene.setLocked(true); this.dialog.showModal(); this.render(); void demoWallet.refresh();
    this.promo.refresh();
    // Test top-ups fill the test balance, which this account no longer plays with.
    if (!cashGamesShown()) this.sandbox.open();
  }
  private async perform(action: () => Promise<unknown>) {
    this.message = '';
    try { await action(); this.message = translateText('Баланс обновлён.'); } catch (error) { this.message = (error as Error).message; }
    this.render();
  }
  private render() {
    this.button.hidden = !demoWallet.accountId;
    const cash = cashGamesShown(), balance = demoWallet.wallet ? coins(demoWallet.wallet.balance) : '…';
    this.button.textContent = cash ? tr`◈ ${balance} USD · баланс` : tr`◈ ${balance} USDT · игровой баланс`;
    this.button.setAttribute('aria-label', translateText(cash ? 'Открыть баланс' : 'Открыть игровой баланс'));
    this.dialog.classList.toggle('is-cash', cash);
    this.dialog.querySelector('#wallet-title')!.textContent = translateText(cash ? 'Баланс' : 'Игровой баланс');
    this.dialog.querySelector('#wallet-balance')!.textContent = balance;
    this.dialog.querySelector('#wallet-unit')!.textContent = cash ? 'USD' : 'USDT';
    this.dialog.querySelector('.wallet-description')!.textContent = translateText(cash ? 'Это твои деньги из кассы. На них идут ставки в играх казино, вывести их можно в кассе.'
      : 'Баланс для игр, ателье и поединков. Вывести его нельзя.');
    this.dialog.querySelector<HTMLElement>('#wallet-cashier')!.hidden = !cash;
    const pending=this.dialog.querySelector<HTMLElement>('#wallet-pending')!,value=demoWallet.wallet?.pendingBalance;
    pending.hidden=!value||value==='0.00';
    pending.textContent=value?tr`Сохранённый выигрыш: ${providerCoins(value)} монет. Он автоматически поступит на доступный баланс, когда освободится место.`:'';
    const message = this.dialog.querySelector<HTMLElement>('#wallet-message')!;
    message.textContent = demoWallet.error || this.message || (demoWallet.pending ? translateText('Есть неподтверждённая операция. Проверь её перед новой ставкой или пополнением.') : '');
    message.hidden = !message.textContent;
    const retry = this.dialog.querySelector<HTMLButtonElement>('#wallet-retry')!;
    retry.hidden = !demoWallet.pending; retry.disabled = demoWallet.busy;
    const history = this.dialog.querySelector('#wallet-history')!; history.replaceChildren();
    for (const entry of demoWallet.wallet?.entries ?? []) {
      const row = document.createElement('li'); row.dataset.kind = entry.source === CLUB_FINE_SOURCE ? CLUB_FINE_SOURCE : entry.kind;
      const label = document.createElement('span');
      const action = { deposit: translateText('Пополнение'), bet: translateText('ставка'), win: translateText('начисление'), refund: translateText('возврат ставки'), rollback: translateText('отмена операции') }[entry.kind];
      const gameName = entry.source === 'studio-wild-nudge' ? 'Star Spin' : entry.source === 'original-jackie-chan' ? translateText('Гонконгский воин') : (entry.gameName ? translateText(entry.gameName) : '') || (entry.source === 'casinoapipro' ? 'Casino Api Pro' : entry.source === 'royal-roulette' ? translateText('Рулетка') : 'Royal Coins');
      label.textContent = entry.source === CLUB_FINE_SOURCE ? translateText('Клубный штраф')
        : entry.source === CASHIER_SOURCE ? translateText(entry.amount < 0 ? 'Вывод через кассу' : 'Пополнение через кассу') : entry.source === CASHIER_RETURN_SOURCE ? translateText('Возврат вывода')
        : entry.source === CASHIER_DEBIT_SOURCE ? translateText(entry.amount < 0 ? 'Списание казино' : 'Возврат списания')
        : entry.kind === 'deposit' ? entry.source === 'promo' && entry.gameName ? entry.gameName : action : `${gameName}: ${action}`;
      const amount = document.createElement('strong'); amount.textContent = `${entry.amount > 0 ? '+' : ''}${coins(entry.amount)}`;
      const detail = document.createElement('small'); detail.textContent = tr`${new Date(entry.createdAt).toLocaleString(locale)} · Остаток ${coins(entry.balance)}`;
      row.append(label, amount, detail); history.append(row);
    }
    if (!history.children.length) { const row = document.createElement('li'); row.textContent = translateText('Пока нет операций.'); history.append(row); }
  }
}
