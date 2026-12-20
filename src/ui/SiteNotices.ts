import { language, t } from '../i18n/index';
import { hasClubLicence } from '../legal/owner';
import './site-notices.css';

const documentIcon = `
  <svg aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M7 3h12l6 6v20H7zM19 3v7h6M12 15h8M12 20h8M12 25h5"/>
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

export function createSiteNotices() {
  const footer = document.createElement('footer');
  footer.className = 'site-notices';
  const page = `/legal.html?lang=${language}`;
  const licence = hasClubLicence(location.hostname)
    ? t('RoyalPark имеет лицензию Управления по азартным играм Анжуана')
    : t('Лицензия');
  footer.innerHTML = `
    <a href="${page}#licence" target="_blank" rel="noopener">${documentIcon}${licence}</a>
    <a href="${page}#responsible" target="_blank" rel="noopener">${responsibleBadge}${t('Играй ответственно')}</a>
    <span>${adultBadge}${t('RoyalPark принимает игроков от 18 лет')}</span>
    <a class="site-notices-guide" href="${page}#terms" target="_blank" rel="noopener">${t('Правила, приватность и контакты')}</a>`;
  return footer;
}
