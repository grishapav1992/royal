import { russianPages } from './tests/russianPages';
// Run through scripts/database-test.ts: it provides the disposable database.
const site = 'http://127.0.0.1:5193', api = 'http://127.0.0.1:25693';
export default russianPages({
  testDir: './tests', testMatch: 'mail-subscription.spec.ts', timeout: 60000, workers: 1,
  outputDir: 'artifacts/work/mail-subscription/results',
  use: { baseURL: site, channel: 'chrome', viewport: { width: 1440, height: 900 } },
  webServer: [
    { command: 'node --import tsx server/index.ts', url: api + '/healthz', reuseExistingServer: false, timeout: 60000,
      env: { PORT: '25693', PUBLIC_ORIGIN: site, ROYAL_MAIL_SITE_URL: site, PROMO_MAIL_TRANSPORT: 'file',
        PROMO_MAIL_OUTBOX_FILE: 'artifacts/work/mail-subscription/outbox.jsonl' } },
    { command: 'npx vite --host 127.0.0.1 --port 5193 --strictPort', url: site, reuseExistingServer: false, timeout: 60000, env: { ROYAL_DEV_API_URL: api } },
  ],
});
