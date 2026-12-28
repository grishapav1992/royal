import { russianPages } from './tests/russianPages';
import base from './playwright.layout-sweep.config';
// Phone layout of the newest slots in the real host: one paid round, rotation, on-screen keyboard. Needs the stand from docs/layout-sweep.md.
export default russianPages({...base, testMatch: 'slot-phone-fit.spec.ts'});
