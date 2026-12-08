import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/dracona-loader';
const manor='**/dracona/manor.webp*';

async function frameOf(page:Page){
 await chooseGame(page,'studio-dracona');
 const handle=await page.locator('#mini-game iframe').elementHandle();
 const frame=(await handle!.contentFrame())!;
 await expect(frame.locator('.game')).toHaveCount(1);
 return frame;
}

test('Dracona shows its manor only after every startup picture is decoded',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(manor,async route=>{await held;await route.continue();});
 await page.setViewportSize({width:1440,height:900});
 const frame=await frameOf(page);
 await expect(frame.locator('.game')).toHaveAttribute('data-assets','loading');
 await expect(frame.locator('#loader')).toBeVisible();
 await expect(frame.locator('#board')).toBeHidden();
 await expect(frame.locator('#spin')).toBeDisabled();
 await expect(page.locator('#mini-dialog #chat-input')).toBeEnabled();
 // Only the held manor is missing: the other fifteen pictures count up.
 await expect.poll(()=>frame.locator('#loader-progress').evaluate((e:HTMLProgressElement)=>[e.value,e.max].join('/'))).toBe('15/16');
 await expect(frame.locator('#loader-note')).toHaveText('Картинки: 15 из 16');
 await page.screenshot({path:`${out}/loader-desktop.png`});
 await page.setViewportSize({width:393,height:852});
 await expect(frame.locator('#loader')).toBeVisible();
 await page.screenshot({path:`${out}/loader-phone.png`});
 release();
 await expect(frame.locator('.game')).toHaveAttribute('data-assets','ready');
 await expect(frame.locator('#loader')).toBeHidden();
 await expect(frame.locator('#board')).toBeVisible();
 await expect(frame.locator('#spin')).toBeEnabled();
 const decoded=await frame.evaluate(()=>[...document.querySelectorAll<HTMLImageElement>('#board img')].every(img=>img.complete&&img.naturalWidth>0));
 expect(decoded).toBe(true);
 await page.screenshot({path:`${out}/ready-phone.png`});
});

test('Dracona offers a retry when a startup picture fails and charges nothing',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 const operations:string[]=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/demo-wallet/expansion'))operations.push(request.url());});
 await page.route(manor,route=>route.abort());
 const hero='**/dracona/hero-idle-a.png*';await page.route(hero,route=>route.abort());
 await page.setViewportSize({width:852,height:393});
 const frame=await frameOf(page);
 await expect(frame.locator('.game')).toHaveAttribute('data-assets','error');
 await expect(frame.locator('#loader-title')).toHaveText('Поместье не открылось');
 await expect(frame.locator('#loader-note')).toHaveText('Проверь соединение и повтори загрузку. Монеты не списываются.');
 await expect(frame.locator('#loader-retry')).toBeVisible();
 await expect(frame.locator('#loader-retry')).toBeFocused();
 await frame.locator('body').press('Space');
 await page.screenshot({path:`${out}/loader-error-landscape.png`});
 await page.unroute(manor);await page.unroute(hero);
 await frame.locator('#loader-retry').click();
 // The recovered game lives in a fresh frame.
 const fresh=page.frameLocator('#mini-game iframe');
 await expect(fresh.locator('.game')).toHaveAttribute('data-assets','ready');
 await expect(fresh.locator('#spin')).toBeEnabled();
 // The fresh game shows the pictures that failed in the first attempt.
 await expect.poll(()=>fresh.locator('img').evaluateAll(images=>images.filter(i=>(i as HTMLImageElement).getAttribute('src')).every(i=>(i as HTMLImageElement).complete&&(i as HTMLImageElement).naturalWidth>0))).toBe(true);
 await expect(fresh.locator('.loader')).toHaveCSS('opacity','0');
 await page.screenshot({path:`${out}/after-retry-landscape.png`});
 expect(operations).toEqual([]);
});
