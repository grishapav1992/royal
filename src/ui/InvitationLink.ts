import '../i18n/mailEn';
import { activateInvitation, clearInvitation, invitationMessage, readInvitation } from '../network/PromoInvitation';
import { progression } from '../wallet/ProgressionClient';
import { promoCodes } from '../wallet/PromoClient';
import './invitation-link.css';

const NOTICE_MS = 9000;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

/** A popover stays visible above an open game or dialog. */
function showNotice(text: string) {
  let notice = document.querySelector<HTMLElement>('.invitation-notice');
  if (!notice) {
    notice = document.createElement('div');
    notice.className = 'toast invitation-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('popover', 'manual');
    document.body.append(notice);
  }
  const shown = notice;
  if (shown.matches(':popover-open')) shown.hidePopover();
  shown.showPopover();
  shown.textContent = text;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (shown.isConnected && shown.matches(':popover-open')) shown.hidePopover(); }, NOTICE_MS);
}

// Switching only the fragment doesn't reload the host. Leave any open game and accepted round in place.
window.addEventListener('hashchange', async () => {
  const account = promoCodes.accountId;
  if (!account || !location.hash.startsWith('#promo=')) return;
  const token = readInvitation();
  if (!token) return;
  const answer = await activateInvitation(account, token);
  if (account !== promoCodes.accountId) return;
  if (answer !== 'offline') clearInvitation();
  showNotice(invitationMessage(answer));
  if (typeof answer === 'string') return;
  void promoCodes.refresh();
  void progression.refresh();
});
