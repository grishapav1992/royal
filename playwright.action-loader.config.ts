import { russianPages } from './tests/russianPages';
// Runs against the stand from scripts/game-layout-preview.ts.
process.env.TEST_BASE_URL='http://127.0.0.1:'+(process.env.LAYOUT_API_PORT||2968);
const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/mobile-loaders';
const webkit=process.env.LAYOUT_BROWSER==='webkit';
export default russianPages({
 testDir:'./tests',testMatch:'action-loader-host.spec.ts',workers:1,timeout:240000,outputDir:out+'/results',
 use:{baseURL:'http://127.0.0.1:'+(process.env.LAYOUT_WEB_PORT||5468),browserName:webkit?'webkit':'chromium',channel:webkit?undefined:'chrome',viewport:{width:1440,height:900},actionTimeout:12000,screenshot:'only-on-failure'},
});
