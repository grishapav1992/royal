import { russianPages } from './tests/russianPages';

export default russianPages({
  testDir: './tests',
  testMatch: 'slot-cascade-geometry.spec.ts',
  workers: 1,
  timeout: 15000,
  outputDir: 'test-results/slot-cascade',
  use: { channel: 'chrome', viewport: { width: 1440, height: 1000 } },
});
