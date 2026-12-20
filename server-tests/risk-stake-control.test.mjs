import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';

test('the casino limit hides larger presets and refuses larger manual stakes, and follows a changed limit',async()=>{
  const built=await build({entryPoints:['src/ui/stakeSelection.ts'],bundle:true,write:false,format:'esm',logLevel:'silent'});
  const html=`<!doctype html><html lang="ru"><body><div data-game-module-id="studio-thunder-hall"><label>Ставка<select aria-label="Общая ставка"><option value="10">0.10</option><option value="20">0.20</option><option value="50">0.50</option><option value="100">1.00</option></select></label><button data-spin>Крутить</button></div>
  <script type="module">
    window.limit=38;
    Object.defineProperty(globalThis,Symbol.for('royal.game-host.v1'),{value:{apiVersion:1,manualStakes:1,royalStakeLimit:1,riskStakeMaximum:id=>id==='studio-thunder-hall'?window.limit:undefined}});
    const {syncStakeSelect}=await import('/control.js');const select=document.querySelector('select');window.value='100';
    window.sync=()=>{window.value=syncStakeSelect(select,window.value,['10','20','50','100'],false);};
    select.onchange=()=>{window.value=select.value;window.sync();};window.sync();window.ready=true;
  </script></body></html>`;
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/control.js'?'text/javascript':'text/html');res.end(req.url==='/control.js'?built.outputFiles[0].text:html);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.ready);
    const input=page.locator('[data-manual-stake]');
    assert.equal(await page.evaluate(()=>window.value),'10','a saved stake above the limit falls back to an allowed preset');
    assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelectorAll('option')).filter(o=>!o.hidden).map(o=>o.value)),['10','20']);
    await input.fill('0,39');assert.equal(await page.evaluate(()=>window.value),'10','a manual stake above the limit is not taken');
    assert.match(await input.evaluate(el=>el.validationMessage),/0,38/);
    await input.fill('0,38');assert.equal(await page.evaluate(()=>window.value),'38');
    await page.evaluate(()=>{window.limit=10000;window.sync();});
    await input.fill('0,50');assert.equal(await page.evaluate(()=>window.value),'50','a raised limit is followed without reloading');
    assert.equal(await page.evaluate(()=>document.querySelector('option[value="100"]').hidden),false);
  }finally{await browser?.close();server.close();}
});

test('the stake steps stop at the casino limit, follow its changes and see it inside a game frame',async()=>{
  const built=await build({stdin:{contents:"export {SlotStakeControls} from './src/ui/slotKit/SlotControls';export {selectStakeMaximum} from './src/ui/stakeSelection';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',logLevel:'silent'});
  const html=`<!doctype html><html lang="ru"><body><div data-game-module-id="studio-thunder-hall"><button id="less">-</button><select aria-label="Ставка"><option value="10">0.10</option><option value="20">0.20</option><option value="50">0.50</option><option value="100">1.00</option></select><button id="more">+</button><iframe></iframe></div>
  <script type="module">
    window.limit=38;window.seen=[];
    Object.defineProperty(globalThis,Symbol.for('royal.game-host.v1'),{value:{apiVersion:1,manualStakes:1,royalStakeLimit:1,riskStakeMaximum:id=>id==='studio-thunder-hall'?window.limit:undefined}});
    const {SlotStakeControls,selectStakeMaximum}=await import('/control.js');const $=s=>document.querySelector(s);window.value='10';
    const controls=window.controls=new SlotStakeControls({values:['10','20','50','100'],select:$('select'),steps:[$('#less'),$('#more')],direction:b=>b.id==='more'?1:-1,current:()=>window.value,locked:()=>!!window.locked,changed:v=>{window.value=v;window.seen.push(v);controls.update();}});
    controls.update();
    const frame=$('iframe').contentDocument,inner=frame.createElement('select');frame.body.append(inner);window.framed=()=>selectStakeMaximum(inner);
    const loose=document.createElement('select');document.body.append(loose);window.loose=()=>selectStakeMaximum(loose);window.ready=true;
  </script></body></html>`;
  const server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/control.js'?'text/javascript':'text/html');res.end(req.url==='/control.js'?built.outputFiles[0].text:html);});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.ready);
    const more=page.locator('#more'),less=page.locator('#less'),value=()=>page.evaluate(()=>window.value);
    await more.click();assert.equal(await value(),'20');
    assert.equal(await more.isDisabled(),true,'the last allowed amount stops the plus button');
    await page.evaluate(()=>window.controls.step(1));
    assert.equal(await value(),'20','a step above the limit keeps the stake instead of returning to the smallest one');
    assert.deepEqual(await page.evaluate(()=>window.seen),['20']);
    assert.deepEqual(await page.evaluate(()=>window.controls.availableStakes()),['10','20']);
    await page.evaluate(()=>{window.limit=undefined;window.controls.update();});
    await more.click();await more.click();assert.equal(await value(),'100','without a limit every common amount is available');
    await page.evaluate(()=>{window.locked=true;window.limit=38;window.controls.update();});
    assert.equal(await value(),'100','an accepted stake keeps its amount after the limit falls');
    await page.evaluate(()=>{window.locked=false;window.controls.update();});
    assert.equal(await value(),'10','a new stake falls back to an allowed amount');
    assert.equal(await less.isDisabled(),true);
    assert.equal(await page.evaluate(()=>window.framed()),38,'a control inside the game frame has the same limit');
    assert.equal(await page.evaluate(()=>window.loose()),10000,'a control outside a game has no casino limit');
  }finally{await browser?.close();server.close();}
});
