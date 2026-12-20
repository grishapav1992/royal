import { defineConfig } from '@playwright/test';
// Run through scripts/database-test.ts: it provides the disposable database.
const site = 'http://127.0.0.1:5194', api = 'http://127.0.0.1:25694';
export default defineConfig({
  testDir: './tests', testMatch: 'signup-code.spec.ts', timeout: 60000, workers: 1,
  outputDir: 'artifacts/work/signup-code/results',
  use: { baseURL: site, channel: 'chrome', viewport: { width: 1440, height: 900 } },
  webServer: [
    { command: 'node --import tsx server/index.ts', url: api + '/healthz', reuseExistingServer: false, timeout: 60000,
      env: { PORT: '25694', PUBLIC_ORIGIN: site, AUTH_MAIL_TRANSPORT: 'file', AUTH_SIGNUP_CODE: 'true',
        AUTH_MAIL_OUTBOX_FILE: 'artifacts/work/signup-code/outbox.jsonl' } },
    { command: 'npx vite --host 127.0.0.1 --port 5194 --strictPort', url: site, reuseExistingServer: false, timeout: 60000, env: { ROYAL_DEV_API_URL: api } },
  ],
});
