import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/temple-loader';
const temple='**/flooded-temple/temple.webp*';
const count=(frame:Awaited<ReturnType<typeof frameOf>>)=>frame.locator('[data-el=loadBar]').evaluate((e:HTMLProgressElement)=>({value:e.value,max:e.max}));

async function frameOf(page:Page){
 await chooseGame(page,'studio-flooded-temple');
 const handle=await page.locator('#mini-game iframe').elementHandle();
 const frame=(await handle!.contentFrame())!;
 await expect(frame.locator('.ebb')).toHaveCount(1);
 return frame;
}

/** Sounds must not share the connection with the startup pictures. */
function soundsOf(page:Page){const urls:string[]=[];page.on('request',request=>{if(request.url().includes('/flooded-temple/audio/'))urls.push(request.url());});return urls;}

test('Flooded Temple shows its scene only after every startup picture is decoded',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 const sounds=soundsOf(page);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(temple,async route=>{await held;await route.continue();});
 await page.setViewportSize({width:1440,height:900});
 const frame=await frameOf(page);
 await expect(frame.locator('.ebb')).toHaveAttribute('data-assets','loading');
 await expect(frame.locator('.ebb-load')).toBeVisible();
 await expect(frame.locator('.ebb-grid')).toBeHidden();
 await expect(frame.locator('[data-ft=primary]')).toBeDisabled();
 await expect(page.locator('#mini-dialog #chat-input')).toBeEnabled();
 // Only the held temple picture is missing: every other picture counts up.
 await expect.poll(async()=>{const c=await count(frame);return c.max-c.value;}).toBe(1);
 const progress=await count(frame);expect(progress.max).toBeGreaterThanOrEqual(20);
 await expect(frame.locator('[data-el=loadNote]')).toHaveText(`Картинки: ${progress.value} из ${progress.max}`);
 await page.screenshot({path:`${out}/loader-desktop.png`});
 await page.setViewportSize({width:393,height:852});
 await expect(frame.locator('.ebb-load')).toBeVisible();
 await page.screenshot({path:`${out}/loader-phone.png`});
 expect(sounds).toEqual([]);
 release();
 await expect(frame.locator('.ebb')).toHaveAttribute('data-assets','ready');
 await expect(frame.locator('.ebb-load')).toBeHidden();
 await expect(frame.locator('.ebb-grid')).toBeVisible();
 await expect(frame.locator('[data-ft=primary]')).toBeEnabled();
 await expect(frame.locator('.ebb')).toHaveCSS('--sw',/^[1-9][\d.]*px$/);
 await expect.poll(()=>new Set(sounds.filter(url=>url.includes('.wav'))).size).toBe(19);
 await page.screenshot({path:`${out}/ready-phone.png`});
});

test('Flooded Temple offers a retry when a startup picture fails and charges nothing',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 const sounds=soundsOf(page),operations:string[]=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/demo-wallet/expansion'))operations.push(request.url());});
 await page.route(temple,route=>route.abort());
 await page.setViewportSize({width:852,height:393});
 const frame=await frameOf(page);
 await expect(frame.locator('.ebb')).toHaveAttribute('data-assets','error');
 await expect(frame.locator('[data-el=loadTitle]')).toHaveText('Храм не открылся');
 await expect(frame.locator('[data-el=loadNote]')).toHaveText('Проверь соединение и повтори загрузку. Монеты не списываются.');
 await expect(frame.locator('[data-ft=load-retry]')).toBeVisible();
 await expect(frame.locator('[data-ft=load-retry]')).toBeFocused();
 await page.screenshot({path:`${out}/loader-error-landscape.png`});
 await page.unroute(temple);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route(temple,async route=>{await held;await route.continue();});
 await frame.locator('[data-ft=load-retry]').click();
 // The retry click is a gesture, yet it may not start sounds or music before the pictures.
 await expect.poll(async()=>{const c=await count(frame);return c.max-c.value;}).toBe(1);
 expect(sounds).toEqual([]);
 release();
 await expect(frame.locator('.ebb')).toHaveAttribute('data-assets','ready');
 await expect(frame.locator('[data-ft=primary]')).toBeEnabled();
 await expect.poll(()=>new Set(sounds.filter(url=>url.includes('.wav'))).size).toBe(19);
 expect(operations).toEqual([]);
});
