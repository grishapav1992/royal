import { russianPages } from './tests/russianPages';
export default russianPages({ testDir: './tests', testMatch: 'progression-host.spec.ts', workers: 1, timeout: 90000,
  outputDir: '../browser-results',
  use: { baseURL: 'http://127.0.0.1:5392', channel: 'chrome', viewport: { width: 1440, height: 1000 }, headless: true },
  webServer: { gracefulShutdown: { signal: 'SIGTERM', timeout: 10000 }, command: 'node --import tsx scripts/progression-preview.ts', env: { PROGRESSION_VERIFY_SKINS: '1' }, url: 'http://127.0.0.1:5392', timeout: 90000, reuseExistingServer: false },
});
