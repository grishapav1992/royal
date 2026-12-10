import { locale, t, tr } from '../i18n/index';
import { formatNileUnits } from '../shared/nileWallet';
import { normalizePromoCode, type PlayerPromo } from '../shared/promoContract';
import { promoCodes, type PromoClient } from '../wallet/PromoClient';
import './promo.css';

const cents = (value: number) => (value / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (at: number) => new Date(at).toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function promoSummary(p: PlayerPromo): string {
  const parts: string[] = [];
  if (p.freeSpinCount) parts.push(tr`${p.freeSpinCount} бесплатных спинов по ${formatNileUnits(p.freeSpinStakeUnits!)} USDT`);
  if (p.bonusPercent) parts.push(tr`бонус ${p.bonusPercent}% к депозиту до ${cents(p.maxBonusCents!)} USDT`);
  if (p.type !== 'freespin_instant' && p.minDepositCents) parts.push(tr`депозит от ${cents(p.minDepositCents)} USDT`);
  return parts.join(' · ');
}
export function promoState(p: PlayerPromo): string {
  if (p.status === 'activated') return tr`Ждёт пополнения до ${when(p.depositDeadline!)}`;
  if (p.status === 'rewarded') return p.bonusCents ? tr`Бонус ${cents(p.bonusCents)} USDT начислен` : t('Спины в «Моих наградах»');
  if (p.status === 'expired') return t('Срок истёк');
  return tr`Введи код до ${when(p.validUntil)}`;
}

/** A small form: the player types the word from the letter. Several copies can live in different dialogs. */
export class PromoCodeField {
  readonly element = document.createElement('section');
  private input = document.createElement('input');
  private button = document.createElement('button');
  private status = document.createElement('p');
  private list = document.createElement('ul');
  private message = '';
  private failed = false;
  constructor(private client: PromoClient = promoCodes, private context: 'wallet' | 'rewards' = 'wallet') {
    this.element.className = 'promo-field';
    this.element.dataset.promoField = context;
    const form = document.createElement('form'), label = document.createElement('label'), title = document.createElement('span');
    title.textContent = t('Промокод'); label.append(title, this.input);
    this.input.name = 'promo-code'; this.input.maxLength = 20; this.input.autocomplete = 'off'; this.input.spellcheck = false;
    this.input.setAttribute('autocapitalize', 'characters'); this.input.placeholder = t('Слово из письма');
    this.button.type = 'submit'; this.button.className = 'primary-button'; this.button.textContent = t('Применить');
    this.status.className = 'promo-status'; this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-live', 'polite');
    this.list.className = 'promo-list';
    form.append(label, this.button);
    form.onsubmit = event => { event.preventDefault(); void this.submit(); };
    this.input.oninput = () => { this.message = ''; this.render(); };
    this.element.append(form, this.status, this.list);
    client.addEventListener('change', () => this.render());
    this.render();
  }
  refresh() { void this.client.refresh(); }
  private async submit() {
    const code = normalizePromoCode(this.input.value);
    if (!code) { this.failed = true; this.message = t('Код: от 3 до 20 латинских букв и цифр.'); this.render(); return; }
    this.message = ''; this.render();
    try {
      const result = await this.client.redeem(code);
      this.failed = false; this.input.value = '';
      this.message = result.outcome === 'rewarded'
        ? (result.promo.freeSpinCount ? tr`Готово: ${result.promo.freeSpinCount} спинов ждут в «Моих наградах».` : t('Готово: награда начислена.'))
        : result.outcome === 'already_activated' ? t('Этот код уже активирован и ждёт пополнения.')
          : tr`Код принят. Пополни тестовый баланс до ${when(result.promo.depositDeadline!)}, и награда начислится автоматически.`;
    } catch (error) { this.failed = true; this.message = (error as Error).message; }
    this.render();
  }
  private render() {
    this.element.hidden = !this.client.accountId;
    this.button.disabled = this.client.busy; this.input.disabled = this.client.busy;
    this.status.textContent = this.client.busy ? t('Проверяем код…') : this.message;
    this.status.dataset.state = this.failed ? 'error' : 'ok';
    this.status.hidden = !this.status.textContent;
    this.list.replaceChildren();
    // Codes not entered yet stay out of the list: the player learns the word from the letter.
    const shown = this.client.promos.filter(p => p.status === 'activated' || p.status === 'rewarded' && Date.now() - (p.rewardedAt ?? 0) < 7 * 86400000);
    for (const promo of shown.slice(0, 5)) {
      const item = document.createElement('li'); item.dataset.status = promo.status;
      const code = document.createElement('strong'); code.textContent = promo.code;
      const title = document.createElement('span'); title.textContent = promo.title;
      const terms = document.createElement('small'); terms.textContent = promoSummary(promo);
      const state = document.createElement('small'); state.textContent = promoState(promo);
      item.append(code, title, terms, state); this.list.append(item);
    }
    this.list.hidden = !shown.length;
  }
}
