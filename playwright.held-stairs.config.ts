import { russianPages } from './tests/russianPages';
import live from './playwright.live-stairs.config';

export default russianPages({...live,
  testMatch:'stair-held.spec.ts',
  outputDir:'../held-stair-results',
});
