import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const base = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(process.env.ROYAL_TOOL_ROOT || resolve(base, '../../..'),'package.json'));
const { chromium, webkit } = require('playwright');
const dir = resolve(base,'../../../artifacts/work/dead-or-gold');
const sizes = [[1440,900],[1280,720],[1280,800],[1024,768],[768,1024],[390,844],[375,812],[360,800],
  [375,667],[320,568],[812,375],[667,375],[568,320]];
for (const engine of [chromium,webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({reducedMotion:'reduce'});
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror',error=>errors.push(String(error)));
    page.on('request',req=>{if(/^https?:/.test(req.url())) errors.push('Network request');});
    const tap = selector=>page.locator(selector).first().click();
    const text = selector=>page.locator(selector).first().innerText();
    const see = selector=>page.waitForSelector(selector,{state:'visible'});
    const shot = async name=> {
      if (process.env.PREVIEW && engine===chromium) {
        await page.screenshot({path:resolve(dir,name+'.jpg'),quality:94,type:'jpeg'});
      }
    };
    await page.goto(pathToFileURL(resolve(dir,'dead-or-gold.html')).href);
    await see('#game:not([inert])');
    await page.evaluate(()=>document.fonts.ready);
    for(const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      for (const chat of [false,true]) {
        if (chat) await tap('#toggle');
        const problems = await page.evaluate(() => {
          const box = selector=>document.querySelector(selector).getBoundingClientRect();
          const stage = box('#stage');
          const invalid = [];
          for (const name of ['#board','.cabinet','#go','#auto','#buy','.stake','.balance','#status','#scenes','#toggle']) {
            const b = box(name);
            if (b.left<-.5 || b.top<-.5 || b.right>stage.right+.5 || b.bottom>stage.bottom+.5) invalid.push(name+' outside');
          }
          for (const [a,b] of [['#go','.stake'],['#go','#auto'],['#go','#status'],['.balance','#buy'],
              ['.cabinet','footer'],['#status','footer'],['#scenes','#board'],['#toggle','footer']]) {
            const l = box(a),r = box(b);
            if (Math.min(l.right,r.right)-Math.max(l.left,r.left)>1 &&
                Math.min(l.bottom,r.bottom)-Math.max(l.top,r.top)>1) invalid.push(a+' overlaps '+b);
          }
          if (document.documentElement.scrollWidth>innerWidth || document.documentElement.scrollHeight>innerHeight) invalid.push('scroll');
          if (document.querySelectorAll('.cell').length!==24) invalid.push('grid');
          return invalid;
        });
        if (problems.length) errors.push({width,height,chat,problems});
        if ([1440,1280,375,812,320].includes(width)) await shot('main-'+width+'x'+height+(chat?'-chat':''));
        if (chat) await tap('#closeChat');
      }
    }
    console.log(engine.name(),'layout issues',JSON.stringify(errors));
    await page.setViewportSize({width:1280,height:800});
    await tap('#lever');await see('.hit');
    assert.equal(await page.locator('.hit .target').count(),6);
    assert.equal(await page.locator('.spring').count(),24);
    assert.equal(await text('#total'),'0.60');
    assert.match(await text('#status'),/0\.60/);
    await shot('win');
    await page.setViewportSize({width:375,height:812});
    await shot('win-phone');
    await page.setViewportSize({width:1280,height:800});
    await tap('#go');await see('#go:enabled');assert.match(await text('#status'),/нет/);
    await tap('#go');await see('#heading');assert.equal(await text('#heading'),'БОЛЬШОЙ КУШ');
    await shot('big');await tap('#ok');
    await tap('#go');await see('#safes button');assert.equal(await page.locator('#safes button').count(),12);
    for(let i=0;i<7;i++) {
      if (i===3) {
        assert.match(await text('#shots'),/4 из 6/);
        await shot('bonus');
        await page.setViewportSize({width:375,height:812});await shot('bonus-phone');
      }
      await tap('#safes button:enabled');
    }
    await see('#ok');assert.equal(await text('.value'),'$16.00');await tap('#ok');
    await tap('#change');
    await page.fill('#draft','100.01');assert.ok(await page.isDisabled('#ok'));
    await page.fill('#draft','100');await tap('#ok');assert.equal(await text('#current'),'$100.00');
    await tap('#buy');assert.equal(await text('.value'),'$10000.00');await tap('#cancel');
    await tap('#change');await page.fill('#draft','0,10');await tap('#ok');
    await tap('#buy');assert.equal(await text('.value'),'$10.00');await shot('purchase');
    await tap('#ok');await see('#safes button');
    await tap('#scenes');await tap('[data-to="0"]');
    await tap('#auto');await tap('[data-n="25"]');await shot('auto');
    await tap('#ok');await see('.hit');assert.equal(await text('#stop'),'СТОП 24');
    await tap('#go');assert.ok(await page.isHidden('#stop'));
    await tap('#scenes');await tap('[data-to="7"]');await see('#loading');
    await page.waitForTimeout(800);await shot('loading');await see('#game:not([inert])');
    await tap('#toggle');await page.fill('#message','Привет');await page.press('#message','Enter');
    assert.match(await text('#messages'),/Привет/);await tap('#closeChat');
    await page.setViewportSize({width:1280,height:720});await page.emulateMedia({reducedMotion:'no-preference'});
    await tap('#go');await see('.rolling');await see('.hit');
    assert.equal(await text('#gain'),'$0.60');
    await tap('#auto');await tap('#ok');await see('#stop');await see('#modal[open]');await tap('#ok');
    await see('#vault');assert.equal(await text('#stop'),'СТОП 7');
    for(let i=0;i<7;i++) await tap('#safes button:enabled');
    await tap('#ok');await see('.hit');assert.equal(await text('#stop'),'СТОП 6');await tap('#go');
    assert.deepEqual(errors,[]);
    console.log(engine.name(),sizes.length*2,'viewports + scenario checks passed');
  } finally {await browser.close();}
}
