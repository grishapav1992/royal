/**
 * The people behind the club, shown on legal.html. Only the owner can fill this in, with real data.
 * Until every required field is set the published page says it is being prepared and nothing links to it.
 */
export const CLUB_OWNER = {
  name: '', address: '', email: '',
  /** How long game and payment records stay after an account is closed, for example "5 лет". */
  retention: '',
};
/** Licence number and who issued it. Empty when there is nothing to show; the page then says nothing about a licence. */
export const CLUB_LICENCE = '';
/** The date of the current wording. Change it together with the text in main.ts. */
export const LEGAL_DATE = '20 декабря 2026 года';
export const ownerReady = Object.values(CLUB_OWNER).every(value => value.trim() !== '');
