// Copies of the official sanctions lists (server/chain-gateway/sanctions.ts), applied by ChainDepositStore after the Telegram notices migration
// v14. No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// One row per list:
//   addresses: lowercase 0x addresses, one per line, sorted; count: how many.
//   removed: addresses the publisher took off lately, «address time» per line: they are still refused for SANCTIONS_REMOVED_MS.
//   entries, published: entries of the document and its publication date (UTC day), as the publisher states them.
//   etag, reader: the server's mark of the document and the version of the code that read it. The same document is asked for again only when
//     either is missing or the reader changed.
//   checked_at: when the publisher's server last confirmed this copy is its current document; changed_at: when the copy was read from it.

export const SANCTIONS_MIGRATION = { id: 'chain-gateway-sanctions-v15',
  statements: [
    `CREATE TABLE chain_sanctions_lists(list TEXT PRIMARY KEY,addresses TEXT NOT NULL,count INTEGER NOT NULL CHECK(count>=0),removed TEXT NOT NULL,
      entries INTEGER NOT NULL CHECK(entries>0),published TEXT NOT NULL CHECK(published ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),etag TEXT,
      reader INTEGER NOT NULL,checked_at BIGINT NOT NULL,changed_at BIGINT NOT NULL)`,
  ] };
