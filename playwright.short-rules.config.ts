import {defineConfig} from '@playwright/test';
import base from './playwright.game-layout-stage2.config';
// Short rules of every active game; needs the stand from scripts/game-layout-preview.ts.
const out = process.env.LAYOUT_ARTIFACTS_DIR || 'artifacts/work/short-rules';
export default defineConfig({...base, testMatch: 'short-rules.spec.ts', workers: 3, outputDir: out + '/results', reporter: [['list']]});
