import { russianPages } from './tests/russianPages';
import base from './playwright.game-layout-stage2.config';
const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/stake-limit';
export default russianPages({...base,testMatch:'stake-limit.spec.ts',outputDir:out+'/results',reporter:[['list']]});
