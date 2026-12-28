import { russianPages } from './tests/russianPages';
export default russianPages({
  testDir: './tests', testMatch: 'cash-club.spec.ts', workers: 1, timeout: 120000,
  outputDir: 'test-results/cash-club',
  webServer: { command: 'node --import tsx scripts/pvp-local.ts', url: 'http://127.0.0.1:5197', timeout: 120000,
    env: { PVP_DEV_CLIENT: '1', PVP_WEB_PORT: '5197', PVP_API_PORT: '2597', PVP_CASH: '1' }, gracefulShutdown: { signal: 'SIGTERM', timeout: 15000 } },
  use: { baseURL: 'http://127.0.0.1:5197', channel: 'chrome', viewport: { width: 1366, height: 900 },
    actionTimeout: 10000, screenshot: 'only-on-failure', trace: { mode: 'retain-on-failure', screenshots: false } },
});
