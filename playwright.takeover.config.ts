import { russianPages } from './tests/russianPages';

const api = 'http://127.0.0.1:2587';
const web = 'http://127.0.0.1:5187';
// Run under scripts/database-test.ts so the real backend only sees a temporary database.
export default russianPages({
  testDir: './tests', testMatch: 'lobby-takeover.spec.ts', timeout: 90000, workers: 1, reporter: 'list',
  outputDir: 'artifacts/work/lobby-takeover/results',
  use: { baseURL: web, channel: 'chrome', serviceWorkers: 'block' },
  webServer: [
    { command: 'node --import tsx server/index.ts', url: api + '/healthz', reuseExistingServer: false,
      env: { PORT: '2587', NODE_ENV: 'test', AUTH_DB_PATH: 'test_lobby_takeover', CODEX_SALE_API_KEY: '', PUBLIC_ORIGIN: '' }, timeout: 60000 },
    { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5187 --strictPort', url: web,
      reuseExistingServer: false, env: { ROYAL_DEV_API_URL: api }, timeout: 60000 },
  ],
});
