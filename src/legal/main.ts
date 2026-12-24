import { installLanguageSwitcher, language, locale, t } from '../i18n/index';
import { LEGAL_DATE, ownerReady } from './owner';
import { sections } from './sections';
import '../mail/page.css';
import './legal.css';

const app = document.querySelector<HTMLElement>('#legal-app')!;
const title = t('Правила и помощь');
const revision = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(LEGAL_DATE));
const en = language === 'en';
app.innerHTML = `
  <header class="guide-header">
    <a class="page-brand" href="/?lang=${language}"><span aria-hidden="true">♛</span> ${t('РОЯЛЬ')}</a>
  </header>
  <div class="page-card">
    <nav aria-label="${title}">
      <strong>${title}</strong>
      ${sections.map(({ id, title }) => `<a href="#${id}">${title}</a>`).join('')}
    </nav>
    <article>
      <h1 tabindex="-1"></h1>
      ${import.meta.env.DEV && !ownerReady ? `<p class="page-draft">${en
        ? 'Draft for review. Only the player guide is public.'
        : 'Черновик для проверки. Игрокам доступна только справка.'}</p>` : ''}
      <div id="guide-content"></div>
      <footer>${en ? 'Player guide · Updated' : 'Справка для игроков · Обновлено'} <time datetime="${LEGAL_DATE}">${revision}</time></footer>
    </article>
  </div>`;
installLanguageSwitcher(app.querySelector('header')!);

function renderSection() {
  const section = sections.find(item => '#' + item.id === location.hash) ?? sections[0];
  const heading = app.querySelector('h1')!;
  document.title = `${section.title} • ${t('Рояль')}`;
  heading.textContent = section.title;
  app.querySelector('#guide-content')!.innerHTML = section.content;
  app.querySelectorAll('nav a').forEach(link => {
    if (link.getAttribute('href') === '#' + section.id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  heading.focus({ preventScroll: true });
}

window.addEventListener('hashchange', renderSection);
renderSection();
