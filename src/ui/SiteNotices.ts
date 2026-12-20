import { t } from '../i18n/index';
import './site-notices.css';

const licenseBadge = `
  <svg class="site-notice-license" aria-hidden="true" viewBox="0 0 58 60">
    <path fill="#689250" d="M0 1.5A1.5 1.5 0 0 1 1.5 0H23v59L0 46Z"/>
    <path fill="#527441" d="M23 0h22.5A1.5 1.5 0 0 1 47 1.5V46L23 59Z"/>
    <path fill="#f6e27a" d="M23 4 43.5 15 37.5 18.2 23 10.6 8.5 18.2 2.5 15Z"/>
    <path fill="#000" d="m2.5 15 6 3.2v15.6L23 41.2V47L2.5 36.6Z"/>
    <path fill="#689250" d="m43.5 15-6 3.2v15.6L23 41.2V47l20.5-10.4Z"/>
    <path fill="#c65146" d="m23 10.6 14.5 7.6v15.6L23 41.2 8.5 33.8V18.2Z"/>
    <path fill="#fff" d="M29 17.4a9 9 0 1 0 0 16.6 9.2 8.3 0 0 1 0-16.6Z"/>
    <path stroke="#fff" stroke-width="1.8" stroke-dasharray="1.8 2" d="M29.6 19.1v13.6"/>
    <path fill="#689250" d="M37 34.5h10V60l-10-5.5Z"/>
    <path fill="#527441" d="M47 34.5h11v20L47 60Z"/>
    <path fill="none" stroke="#fff" stroke-width="2.2" d="m39.4 45 5.6 6 10.4-11.6"/>
  </svg>`;

const adultBadge = `
  <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19.5 2.5a14 14 0 1 0 10 10M26 2v7m-3.5-3.5h7"/>
    <path d="m8.5 13.5 3-2V21"/>
    <ellipse cx="19" cy="13.7" rx="3" ry="2.4"/>
    <ellipse cx="19" cy="18.8" rx="3.5" ry="2.7"/>
  </svg>`;

const responsibleBadge = `
  <svg class="site-notice-shield" aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round">
    <path d="M16 2.5 27 7v8c0 6.5-4.1 11.3-11 14.5C9.1 26.3 5 21.5 5 15V7Z" fill="currentColor" fill-opacity=".09"/>
    <path d="m10.5 15.5 3.8 3.8 7.5-8" stroke-linecap="round"/>
  </svg>`;

/** The licence and age notices at the bottom of the entry page and the casino catalogue. */
export function siteNoticesMarkup({ responsiblePlay = false } = {}) {
  return `
    <footer class="site-notices">
      <span>${licenseBadge}${t('RoyalPark имеет лицензию Управления по азартным играм Анжуана')}</span>
      ${responsiblePlay ? `<span>${responsibleBadge}${t('Играй ответственно')}</span>` : ''}
      <span>${adultBadge}${t('RoyalPark принимает игроков от 18 лет')}</span>
    </footer>`;
}
