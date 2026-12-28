import { russianPages } from './tests/russianPages';

const api = 'http://127.0.0.1:2589';
const web = 'http://127.0.0.1:5189';
// Run under scripts/database-test.ts so the real backend only sees a temporary database.
// TEST_BASE_URL points the check at a stand that is already running.
export default russianPages({
  testDir: './tests', testMatch: 'chat-focus.spec.ts', timeout: 90000, workers: 1, reporter: 'list',
  outputDir: 'artifacts/work/chat-focus/results',
  use: { baseURL: process.env.TEST_BASE_URL || web, channel: 'chrome', serviceWorkers: 'block' },
  webServer: process.env.TEST_BASE_URL ? undefined : [
    { command: 'node --import tsx server/index.ts', url: api + '/healthz', reuseExistingServer: false,
      env: { PORT: '2589', NODE_ENV: 'test', AUTH_DB_PATH: 'test_chat_focus', CODEX_SALE_API_KEY: '', PUBLIC_ORIGIN: '' }, timeout: 60000 },
    { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5189 --strictPort', url: web,
      reuseExistingServer: false, env: { ROYAL_DEV_API_URL: api }, timeout: 60000 },
  ],
});
