import { russianPages } from './tests/russianPages';
import base from './playwright.game-layout-stage2.config';
// Layout sweep over all active games; needs the stand from scripts/game-layout-preview.ts. See docs/layout-sweep.md.
const out = process.env.LAYOUT_ARTIFACTS_DIR || 'artifacts/work/layout-sweep';
export default russianPages({...base, testMatch: 'layout-sweep.spec.ts', timeout: 240000, outputDir: out + '/results',
 reporter: [['list']], use: {...base.use, screenshot: 'off'}});
