import {expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/mobile-loaders';
const games=[
 {id:'original-cr-vs-leo',root:'.cr-leo',loader:'.cl-loader',play:'[data-shoot]',art:/cr-vs-leo\/.*ball-ordem-v-atlas.*\.webp/},
 {id:'original-jackie-chan',root:'.jackie',loader:'.jc-loader',play:'[data-fight]',art:/jackie-chan\/.*props.*\.webp/},
] as const;
const sizes=[[1440,900,'desktop'],[393,852,'phone'],[852,393,'landscape']] as const;

for(const game of games)test(`${game.id} shows only its progress bar until the artwork is ready`,async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let mode:'hold'|'fail'|'pass'='hold',release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(game.art,async route=>{if(mode==='hold')await held;if(mode==='fail')await route.abort();else await route.continue();});
 await chooseGame(page,game.id);
 const root=page.locator(`#mini-game ${game.root}`),loader=root.locator(game.loader),bar=loader.locator('progress');
 for(const [width,height,name] of sizes){
  await page.setViewportSize({width,height});
  await expect(root).toHaveAttribute('data-loading','true');
  await expect(bar).toBeVisible();
  await expect(loader).toContainText(/\d+%/);
  // The loader fills the game, and nothing of the game itself shows or can be focused under it.
  await expect.poll(async()=>{
   const a=await loader.boundingBox(),b=await root.boundingBox();
   return !!a&&!!b&&Math.abs(a.width-b.width)<=2&&Math.abs(a.height-b.height)<=2;
  }).toBe(true);
  expect(await root.evaluate((node,selector)=>[...node.querySelectorAll('*')].filter(el=>!el.closest(selector)&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden').length,game.loader)).toBe(0);
  await expect(root.locator(game.play)).toBeHidden();
  await page.screenshot({path:`${out}/${game.id}-loading-${name}.png`});
 }
 // A failed picture keeps the same screen and offers a retry, which opens the game.
 await page.setViewportSize({width:393,height:852});
 mode='fail';release();
 const retry=loader.locator('[data-load-retry]');
 await expect(retry).toBeVisible({timeout:45000});
 await page.screenshot({path:`${out}/${game.id}-error-phone.png`});
 mode='pass';await retry.click();
 await expect(root).toHaveAttribute('data-loading','false',{timeout:45000});
 await expect(loader).toBeHidden();
 for(const [width,height,name] of sizes){
  await page.setViewportSize({width,height});
  await expect(root.locator(game.play)).toBeInViewport();
  await expect(root.locator(game.play)).toBeEnabled();
  await page.screenshot({path:`${out}/${game.id}-ready-${name}.png`});
 }
});
