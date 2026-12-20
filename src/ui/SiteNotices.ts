import { t } from '../i18n/index';
import './site-notices.css';

const adultBadge = `
  <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19.5 2.5a14 14 0 1 0 10 10M26 2v7m-3.5-3.5h7"/>
    <path d="m8.5 13.5 3-2V21"/>
    <ellipse cx="19" cy="13.7" rx="3" ry="2.4"/>
    <ellipse cx="19" cy="18.8" rx="3.5" ry="2.7"/>
  </svg>`;

export function createAgeNotice() {
  const footer = document.createElement('footer');
  footer.className = 'site-notices';
  footer.innerHTML = adultBadge;
  const label = document.createElement('span');
  label.textContent = t('RoyalPark принимает игроков от 18 лет');
  footer.append(label);
  return footer;
}
