/**
 * The people behind the club, shown on legal.html. Only the owner can fill this in, with real data.
 * Until every field is set the published page says it is being prepared and nothing links to it.
 */
export const CLUB_OWNER = { name: '', address: '', email: '' };
export const ownerReady = Object.values(CLUB_OWNER).every(value => value.trim() !== '');
