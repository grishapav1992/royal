import { russianPages } from './tests/russianPages';
const webPort=process.env.TEMPLE_WEB_PORT??'5232',apiPort=process.env.TEMPLE_API_PORT??'2632';
const origin='http://localhost:'+webPort;
export default russianPages({
  testDir:'./tests',testMatch:'temple-devices.spec.ts',workers:1,timeout:120000,maxFailures:1,
  outputDir:'artifacts/work/temple-device-acceptance/browser',
  use:{baseURL:origin,channel:'chrome',viewport:{width:1440,height:1000},trace:'off',screenshot:'only-on-failure'},
  webServer:{command:'node --import tsx scripts/temple-preview.ts',env:{TEMPLE_TEST_RNG:'1',TEMPLE_WEB_PORT:webPort,TEMPLE_API_PORT:apiPort},url:origin+'/tests/fixtures/temple-preview.html',reuseExistingServer:false,timeout:120000},
});
