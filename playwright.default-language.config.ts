import { defineConfig } from '@playwright/test';

/** A visitor without any choice of language: this suite does not use russianPages. Needs the stand of docs/entry-modes-local.md. */
export default defineConfig({
  testDir: './tests', testMatch: 'default-language.spec.ts', timeout: 90000, workers: 1,
  use: { baseURL: process.env.ENTRY_TEST_URL || 'http://127.0.0.1:5198', channel: 'chrome', viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' },
});
