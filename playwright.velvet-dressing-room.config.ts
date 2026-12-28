import { russianPages } from './tests/russianPages';
import base from './playwright.game-layout-stage2.config';
const out=process.env.VELVET_ARTIFACTS_DIR||'artifacts/work/velvet-dressing-room';
export default russianPages({...base,testMatch:'velvet-dressing-room.spec.ts',outputDir:out+'/results',reporter:[['list']]});
