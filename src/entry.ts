import './i18n/paymentMethodsEn';
import { openEntry } from './ui/EntryLogin';
import type { EntryMode } from './ui/EntryModes';
import { t } from './i18n/index';
import { orOfferReload, reloadPage } from './ui/ClubLoading';
import { installBuildRefresh } from './network/buildRefresh';

installBuildRefresh();

/** The entry card stays as it is while the page is still loading. */
function offerReload() {
  const root = document.createElement('div'), button = document.createElement('button');
  root.className = 'entry-slow'; root.setAttribute('role', 'alert');
  button.type = 'button'; button.className = 'primary-button'; button.textContent = t('Обновить страницу'); button.onclick = reloadPage;
  root.append(t('Рояль загружается дольше обычного.'), button);
  document.querySelector('#app')!.prepend(root);
}
async function boot() {
  const url = new URL(location.href);
  let mode: EntryMode = 'club';
  if (url.searchParams.get('offline') !== '1') {
    // One card shows the mode choice and sign-in together and resolves once a session exists.
    mode = await openEntry();
    if (url.searchParams.has('mode') && url.searchParams.get('mode') !== mode) {
      url.searchParams.set('mode', mode);
      history.replaceState(history.state, '', url);
    }
  }
  const { startRoyal } = await orOfferReload(import('./main'), offerReload);
  document.querySelector('.entry-slow')?.remove();
  await startRoyal(mode);
}
void boot().catch(error => {
  console.error('Royal could not start', error);
  const message = document.createElement('p'); message.setAttribute('role', 'alert');
  message.textContent = t('Не получилось открыть Royal. Обнови страницу и попробуй ещё раз.');
  document.querySelector('#app')!.append(message);
});
