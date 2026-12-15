import {defineConfig} from '@playwright/test';
import host from './playwright.progression.config';

export default defineConfig({
  ...host,
  testMatch: ['original-games.spec.ts', 'original-games-live.spec.ts', 'originals-security.spec.ts'],
  outputDir: 'test-results/originals',
  webServer: {
    ...host.webServer,
    command: 'node --import tsx scripts/progression-preview.ts',
    env: {PROGRESSION_VERIFY_BUILT:'1'},
    url: 'http://127.0.0.1:5392',
    reuseExistingServer: false,
  },
});
