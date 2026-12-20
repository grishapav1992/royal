import { language, t } from '../i18n/index';
import './site-notices.css';

/** Keep the form, catalogue filters and live chat intact while reading. */
export function siteNoticesMarkup() {
  const page = `/legal.html?lang=${language}`;
  return `
    <footer class="site-notices">
      <a href="${page}#responsible" target="_blank" rel="noopener"><span>18+</span> ${t('Играй ответственно')}</a>
      <a href="${page}#terms" target="_blank" rel="noopener">${t('Правила и помощь')}</a>
      <a href="${page}#licence" target="_blank" rel="noopener">${t('Лицензия')}</a>
    </footer>`;
}
