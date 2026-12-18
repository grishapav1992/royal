import { locale, t, tr } from '../i18n/index';
import { bonusAt, nextInstalment, planCount, type LevelBonus, type SpinPlan } from '../shared/levelBonuses';
import { formatNileUnits } from '../shared/nileWallet';
import type { BonusTrack, ProgressionSnapshot } from '../shared/progression';

type Earned = BonusTrack['earned'][number];
export function visibleOffer(snapshot: ProgressionSnapshot, level: number) {
  if (!snapshot.bonusTrack || (level <= snapshot.level && !snapshot.bonusTrack.earned.some(b => b.level === level))) return;
  return bonusAt(level);
}

export function bonusName(offer: LevelBonus) {
  const { days } = offer.options[0];
  if (offer.options.length > 1) return t('Пакет на выбор');
  if (days.length === 1) return t('Мгновенные спины');
  return t(days[0] === days[1] ? 'Ежедневные спины' : 'Растущая серия');
}

export function bonusCaption(offer: LevelBonus) {
  const plan = offer.options[0];
  if (offer.options.length > 1) return t('Выбор');
  if (plan.days.length === 1) return planCount(plan) + ' FS';
  return plan.days[0] === plan.days[1] ? plan.days.length + ' × ' + plan.days[0] + ' FS' : plan.days.join('+');
}

const describe = (plan: SpinPlan) => planCount(plan) + ' × ' + formatNileUnits(plan.stakeUnits) + ' USDT';
export function bonusText(offer: LevelBonus) {
  const plan = offer.options[0];
  const parts = [bonusName(offer), offer.options.map(describe).join(t(' или '))];
  if (plan.days.length > 1) parts.push(tr`Каждые 24 ч · по дням ${plan.days.join(' + ')}`);
  return parts.join(' · ');
}

export function choiceCard(bonus: Earned, disabled: boolean) {
  const offer = bonusAt(bonus.level)!;
  const card = document.createElement('article');
  card.className = 'progression-choice';
  card.dataset.bonusLevel = String(bonus.level);
  const title = document.createElement('h3');
  title.textContent = tr`Уровень ${bonus.level}` + ' · ' + bonusName(offer);
  const note = document.createElement('p');
  note.textContent = t('Выбери один пакет. Изменить выбор потом нельзя.');
  const options = document.createElement('div');
  for (const [index, plan] of offer.options.entries()) {
    const button = document.createElement('button');
    button.type = 'button'; button.disabled = disabled;
    button.dataset.bonusId = bonus.id; button.dataset.bonusChoice = String(index);
    const label = document.createElement('strong'); label.textContent = describe(plan);
    button.append(label, t(index === 0 ? 'Больше спинов' : 'Выше номинал'));
    options.append(button);
  }
  card.append(title, note, options);
  return card;
}

export function seriesDetails(bonus: Earned, card: HTMLElement) {
  const plan = bonusAt(bonus.level)!.options[bonus.choice!];
  if (plan.days.length === 1) return;
  const section = document.createElement('div');
  section.className = 'progression-series';
  const timeline = document.createElement('ol');
  let total = 0;
  for (const [i, count] of plan.days.entries()) {
    const day = document.createElement('li');
    total += count;
    const released = total <= bonus.grant!.count;
    day.dataset.released = String(released);
    day.textContent = '+' + count;
    day.setAttribute('aria-label', tr`День ${i + 1} · ${count} FS` + ' · ' + t(released ? 'Начислено' : 'Впереди'));
    timeline.append(day);
  }
  const next = nextInstalment(plan, bonus.grant!.count, bonus.createdAt);
  const status = document.createElement('p');
  if (next) {
    const time = new Date(next.at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    status.textContent = tr`Следующее начисление · +${next.count} FS · ${time}`;
  } else status.textContent = t('Вся серия начислена');
  section.append(timeline, status);
  card.append(section);
  return !!next;
}
