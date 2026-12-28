import { russianPages } from './tests/russianPages';

// A key of a device belongs to a name, never to an address. The second pair is a server that asks for keys (ROYAL_ADMIN_KEYS=on).
const site = 'http://localhost:5196', api = 'http://127.0.0.1:25696', keySite = 'http://localhost:5197', keyApi = 'http://127.0.0.1:25697';
export default russianPages({
  testDir: './tests', testMatch: 'auth-mail.spec.ts', timeout: 45000, workers: 1,
  outputDir: 'artifacts/work/auth-mail/results',
  use: { baseURL: site, channel: 'chrome' },
  webServer: [
    { command: 'node --import tsx tests/fixtures/auth-mail-server.ts', url: api + '/api/auth/me',
      env: { PUBLIC_ORIGIN: site }, reuseExistingServer: false },
    { command: 'npx vite --host 127.0.0.1 --port 5196 --strictPort', url: site, env: { ROYAL_DEV_API_URL: api }, reuseExistingServer: false },
    { command: 'node --import tsx tests/fixtures/auth-mail-server.ts', url: keyApi + '/api/auth/me',
      env: { PUBLIC_ORIGIN: keySite, ROYAL_ADMIN_KEYS: 'on', FIXTURE_PORT: '25697' }, reuseExistingServer: false },
    { command: 'npx vite --host 127.0.0.1 --port 5197 --strictPort', url: keySite, env: { ROYAL_DEV_API_URL: keyApi }, reuseExistingServer: false },
  ],
});
