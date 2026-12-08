import {expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/caribbean-loader',game='studio-caribbean-treasures';
test('Caribbean shows its loading bar in the real host with chat, then starts one ten-cent round and reopens without another debit',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/caribbean-treasures/harbor.webp*',async route=>{await held;await route.continue();});
 const starts:string[]=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/demo-wallet/expansion')&&request.postDataJSON()?.action==='start')starts.push(request.postDataJSON().stakeUnits);});
 for(const [width,height,name] of [[1440,900,'desktop'],[393,852,'phone']] as const){
  await page.setViewportSize({width,height});
  await chooseGame(page,game);
  const card=page.locator('#mini-game .ct-load');
  await expect(card).toHaveAttribute('data-status','loading');
  await expect(card).toContainText('Поднимаем паруса');
  await expect(card).toContainText(/Картинки: \d+ из \d+/);
  await expect(card.locator('progress')).toBeVisible();
  await expect(page.locator('#mini-dialog #chat-input')).toBeEnabled();
  await page.screenshot({path:`${out}/host-loader-${name}.png`});
 }
 release();
 await expect(page.locator('#mini-game .ct-load')).toHaveCount(0,{timeout:20000});
 const play=page.locator('#mini-game [data-ct-action=play]');await expect(play).toBeEnabled({timeout:20000});
 await play.click();
 await expect.poll(()=>starts.length,{timeout:20000}).toBe(1);
 expect(starts[0]).toBe('10');
 await page.screenshot({path:`${out}/host-ready-phone.png`});
 // Close and reopen: the cached pictures open the game at once and no new stake is taken.
 await chooseGame(page,game);
 await expect(page.locator('#mini-game .ct-load')).toHaveCount(0,{timeout:20000});
 await page.waitForTimeout(1500);
 expect(starts.length).toBe(1);
});

test('Caribbean offers a retry when a picture fails and shows the recovered picture once it loads',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let fail=true;
 await page.route('**/caribbean-treasures/symbol-map.webp*',async route=>{if(fail)await route.abort();else await route.continue();});
 // The retry takes focus only when no text field has it, so the chat field is left first.
 await page.evaluate(()=>(document.activeElement as HTMLElement|null)?.blur());
 await chooseGame(page,game);
 const card=page.locator('#mini-game .ct-load');
 await expect(card).toHaveAttribute('data-status','error',{timeout:20000});
 await expect(card).toContainText('Паруса не поднялись');
 await expect(card).toContainText('Монеты не списываются');
 const retry=card.locator('[data-ct-load=retry]');
 await expect(retry).toBeFocused();
 await page.screenshot({path:`${out}/host-error.png`});
 fail=false;
 await retry.click();
 await expect(card).toHaveCount(0,{timeout:20000});
 const map=page.locator('#mini-game .ct-course img');
 await expect.poll(()=>map.evaluate((image:HTMLImageElement)=>image.complete&&image.naturalWidth>0)).toBe(true);
 await expect(page.locator('#mini-game [data-ct-action=play]')).toBeEnabled({timeout:20000});
});

test('Caribbean asks again for a picture whose first request never answered',async({page,roomPath})=>{
 test.setTimeout(150000);
 await enterGameHall(page,roomPath);
 let requests=0;
 // The first request of one symbol hangs for good; later requests are answered.
 await page.route('**/caribbean-treasures/symbol-parrot.webp*',async route=>{requests++;if(requests===1)return;await route.continue();});
 await page.evaluate(()=>(document.activeElement as HTMLElement|null)?.blur());
 await chooseGame(page,game);
 const card=page.locator('#mini-game .ct-load');
 await expect(card).toHaveAttribute('data-status','error',{timeout:45000});
 await card.locator('[data-ct-load=retry]').click();
 await expect(card).toHaveCount(0,{timeout:20000});
 expect(requests).toBeGreaterThanOrEqual(2);
 await expect(page.locator('#mini-game [data-ct-action=play]')).toBeEnabled({timeout:20000});
});
