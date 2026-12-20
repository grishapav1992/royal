/** Public details supplied by the operator after review. Keep personal contact data out of this file. */
export const CLUB_OWNER = {
  name: '', address: '', email: '',
  /** Retention of game and payment history after account closure, in both languages. */
  retention: '', retentionEn: '',
  adrName: '', adrContact: '',
};

export const ownerReady = Object.values(CLUB_OWNER).every(value => value.trim() !== '');

// Only list domains verified for this operator. A number is not an interactive seal.
export const CLUB_LICENCE = {
  number: '', issuer: '', domains: [] as string[],
};

export function hasClubLicence(domain: string) {
  return ownerReady && !!CLUB_LICENCE.number.trim() && !!CLUB_LICENCE.issuer.trim()
    && CLUB_LICENCE.domains.includes(domain);
}

/** Revision of the player guide, independent of the effective date of any contract. */
export const LEGAL_DATE = '2026-12-20';
