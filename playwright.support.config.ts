import { russianPages } from './tests/russianPages';
export default russianPages({ testDir: './tests', testMatch: 'support-desk.spec.ts', timeout: 60_000, workers: 1,
  use: { baseURL: 'http://127.0.0.1:5199', channel: 'chrome', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npm run preview:support', url: 'http://127.0.0.1:5199/admin.html', timeout: 120_000, reuseExistingServer: !process.env.CI } });
