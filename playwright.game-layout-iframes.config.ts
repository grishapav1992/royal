import { russianPages } from './tests/russianPages';
import base from './playwright.game-layout-stage2.config';
const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/game-layout-iframes';
export default russianPages({...base,testMatch:'game-layout-iframes.spec.ts',outputDir:out+'/results',
 reporter:[['list'],['json',{outputFile:out+'/verification-'+(process.env.LAYOUT_BROWSER||'chromium')+'.json'}]],
});
