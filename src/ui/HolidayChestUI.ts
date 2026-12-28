import { t } from '../i18n';
import type { RoomScene } from '../game/RoomScene';
import type { HolidayChest } from '../game/holidayLayout';
import { drawChest } from '../game/holidayArt';
import { promoAnswer } from '../network/PromoCode';
import type { DailyChest } from '../shared/promoContract';
import { promoCodes } from '../wallet/PromoClient';
import { demoWallet } from '../wallet/WalletClient';
import { followGameLabels } from './GameMoneyLabels';
import { promoState, promoSummary } from './PromoCodeField';
import './holiday-chest.css';

export class HolidayChestUI {
  private dialog = document.createElement('dialog');
  private art = document.createElement('canvas');
  private heading = document.createElement('h2');
  private status = document.createElement('p');
  private code = document.createElement('strong');
  private details = document.createElement('p');
  private action = document.createElement('button');
  private footnote = document.createElement('small');
  private revision = 0;
  private color = '';

  constructor(scene: RoomScene, restoreInput: () => void) {
    this.dialog.id = 'holiday-chest';
    this.heading.id = 'holiday-title'; this.dialog.setAttribute('aria-labelledby', this.heading.id);
    this.art.width = 200; this.art.height = 176; this.art.setAttribute('aria-hidden', 'true');
    this.status.setAttribute('role', 'status');
    const close = document.createElement('button');
    close.type = this.action.type = 'button'; close.dataset.close = ''; close.textContent = '×';
    close.setAttribute('aria-label', t('Закрыть')); close.onclick = () => this.dialog.close();
    this.action.className = 'primary-button';
    this.dialog.append(close, this.art, this.heading, this.status, this.code, this.details, this.action, this.footnote);
    document.body.append(this.dialog);
    const labels = followGameLabels(demoWallet, [this.dialog]);
    this.dialog.onclose = () => {
      this.revision++; this.code.textContent = ''; this.action.onclick = null;
      restoreInput(); document.getElementById('game')?.focus({ preventScroll: true });
    };
    const leave = () => this.dialog.close();
    window.addEventListener('royal-account', leave);
    scene.events.once('shutdown', () => { window.removeEventListener('royal-account', leave); labels(); this.dialog.remove(); });
    scene.onHolidayChest = (chest: HolidayChest) => {
      if (document.querySelector('dialog[open]')) return;
      if (!promoCodes.accountId) { scene.onNotice(t('Войди в аккаунт, чтобы открыть сундук.')); return; }
      this.color = chest.color;
      scene.setLocked(true); this.dialog.showModal();
      void this.load();
    };
  }

  private paint(open: boolean) {
    const ctx = this.art.getContext('2d')!;
    ctx.clearRect(0, 0, this.art.width, this.art.height);
    ctx.save(); ctx.scale(4, 4); drawChest(ctx, this.color, open); ctx.restore();
    this.dialog.dataset.opened = String(open);
  }

  private button(label: string, run: () => void) {
    this.action.disabled = false; this.action.textContent = label; this.action.onclick = run;
  }

  private async load(day?: number) {
    const revision = ++this.revision;
    this.heading.textContent = t('Новогодний сундук'); this.paint(false);
    this.status.textContent = day === undefined ? t('Проверяем сундук…') : t('Открываем сундук…');
    this.details.textContent = this.code.textContent = this.footnote.textContent = '';
    this.action.disabled = true; this.action.textContent = '…';
    try {
      const result = await promoCodes.dailyChest(day);
      if (this.dialog.open && this.revision === revision) this.render(result);
    } catch (error) {
      if (!this.dialog.open || this.revision !== revision) return;
      this.status.textContent = error instanceof Error && !(error instanceof TypeError || error instanceof DOMException)
        ? error.message : t('Сундук не удалось проверить. Попробуй ещё раз.');
      this.button(t('Проверить ещё раз'), () => this.load());
    }
  }

  private render(result: DailyChest) {
    this.footnote.textContent = t('Новая попытка в 00:00 по Москве.');
    if (result.state === 'empty') {
      this.status.textContent = t('Для тебя пока нет активного промокода. Бесплатная попытка сохранена.');
      this.button(t('Проверить ещё раз'), () => this.load());
      return;
    }
    if (result.state === 'available') {
      this.status.textContent = t('Один раз в день можно бесплатно открыть любой из пяти сундуков. Внутри твой личный промокод.');
      this.button(t('Открыть бесплатно'), () => this.load(result.dayStartedAt));
      return;
    }
    const { promo } = result;
    this.button(t('Готово'), () => this.dialog.close());
    this.footnote.textContent = t('Следующие открытия по $1 пока недоступны.') + ' ' + this.footnote.textContent;
    this.status.textContent = t('Сегодня бесплатное открытие уже использовано.');
    if (!promo) return;
    if (promo.status === 'rewarded' || promo.status === 'activated') {
      this.details.textContent = promoState(promo);
      return;
    }
    this.paint(true); this.heading.textContent = t('Твой промокод');
    this.code.textContent = promo.code;
    this.status.textContent = promoSummary(promo);
    this.details.textContent = promoState(promo) + '. ' + t('Промокод сохранён в «Моих наградах».');
    this.button(t('Применить'), async () => {
      const revision = ++this.revision;
      this.action.disabled = true;
      try {
        const answer = await promoCodes.redeem(promo.code);
        if (!this.dialog.open || this.revision !== revision) return;
        this.details.textContent = promoAnswer(answer);
        this.button(t('Готово'), () => this.dialog.close());
      } catch (error) {
        if (!this.dialog.open || this.revision !== revision) return;
        this.details.textContent = error instanceof Error ? error.message : t('Сундук не удалось проверить. Попробуй ещё раз.');
        this.button(t('Проверить ещё раз'), () => this.load());
      }
    });
  }
}
