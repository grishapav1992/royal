import {expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/plinko-loader';
const plays=(page:import('@playwright/test').Page)=>{const list:unknown[]=[];page.on('request',request=>{if(request.method()!=='POST'||!request.url().includes('/api/demo-wallet/operations'))return;const body=request.postDataJSON();if(body?.kind==='play')list.push(body);});return list;};

test('Plinko shows its loading card in the real host with chat, then drops one ten-cent orb and reopens without another debit',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/arcane-plinko/world-ef0d9320252e.webp*',async route=>{await held;await route.continue();});
 const debits=plays(page);
 for(const [width,height,name] of [[1440,900,'desktop'],[393,852,'phone']] as const){
  await page.setViewportSize({width,height});
  await chooseGame(page,'royal-plinko');
  const card=page.locator('#mini-game .vp-load');
  await expect(card).toBeVisible();
  await expect(card).toContainText(/Картинки: 1 из 2|Картинки: 0 из 2/);
  await expect(page.locator('#mini-game .volcanic-plinko:not(.vp-load)')).toHaveCount(0);
  await expect(page.locator('#mini-dialog #chat-input')).toBeEnabled();
  // The card fills the game window like the game itself and keeps the chat beside it.
  const box=await card.boundingBox(),slot=await page.locator('#mini-game').boundingBox();
  expect(box&&slot&&Math.abs(box.height-slot.height)<=2&&Math.abs(box.width-slot.width)<=2).toBe(true);
  await page.screenshot({path:`${out}/host-loader-${name}.png`});
 }
 release();
 await expect(page.locator('#mini-game .vp-load')).toHaveCount(0);
 await page.locator('[data-vp="enter"]').click();
 const drop=page.locator('#mini-game [data-vp=drop]');await expect(drop).toBeEnabled({timeout:20000});
 await drop.click();
 await expect.poll(()=>debits.length,{timeout:20000}).toBe(1);
 expect(debits[0]).toMatchObject({kind:'play',gameId:'royal-plinko',amount:0.1});
 await expect(page.locator('.volcanic-plinko')).toHaveAttribute('data-state','ready',{timeout:30000});
 await page.screenshot({path:`${out}/host-ready-phone.png`});
 // Close and reopen: the cached pictures open the game at once and no new stake is taken.
 await chooseGame(page,'royal-plinko');
 await expect(page.locator('#mini-game .volcanic-plinko:not(.vp-load)')).toBeVisible({timeout:20000});
 await page.waitForTimeout(1500);
 expect(debits.length).toBe(1);
});

test('Plinko offers a retry when a picture fails and opens the game once it loads',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let fail=true;
 await page.route('**/arcane-plinko/vespera-poster-46d5ebf7e7cd.webp*',async route=>{if(fail)await route.abort();else await route.continue();});
 // The retry takes focus only when no text field has it, so the chat field is left first.
 await page.evaluate(()=>(document.activeElement as HTMLElement|null)?.blur());
 await chooseGame(page,'royal-plinko');
 const card=page.locator('#mini-game .vp-load');
 await expect(card).toHaveAttribute('data-status','error',{timeout:20000});
 await expect(card).toContainText('Завеса не открылась');
 await expect(card.locator('[data-vp-load=retry]')).toBeFocused();
 await page.screenshot({path:`${out}/host-error.png`});
 fail=false;
 await card.locator('[data-vp-load=retry]').click();
 await expect(card).toHaveCount(0);
 const portrait=page.locator('#mini-game .vp-intro img');
 await expect(portrait).toBeVisible();
 await expect.poll(()=>portrait.evaluate((image:HTMLImageElement)=>image.complete&&image.naturalWidth>0)).toBe(true);
 await expect.poll(()=>page.locator('#mini-game .volcanic-plinko').evaluate(node=>getComputedStyle(node,'::before').backgroundImage.includes('world-ef0d9320252e'))).toBe(true);
});
