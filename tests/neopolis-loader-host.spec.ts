import {expect} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/neopolis-loader';
test('Neopolis shows its loading card in the real host with chat, then plays a ten-cent round and reopens without another debit',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/neopolis/city-v2.webp*',async route=>{await held;await route.continue();});
 const starts:string[]=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/demo-wallet/expansion')&&request.postDataJSON()?.action==='start')starts.push(request.postDataJSON().stakeUnits);});
 for(const [width,height,name] of [[1440,900,'desktop'],[393,852,'phone']] as const){
  await page.setViewportSize({width,height});
  await chooseGame(page,'studio-neopolis');
  await expect(page.locator('#mini-game .np-load')).toBeVisible();
  await expect(page.locator('#mini-game .np:not(.np-load)')).toHaveCount(0);
  await expect(page.locator('#mini-dialog #chat-input')).toBeEnabled();
  await page.screenshot({path:`${out}/host-loader-${name}.png`});
  if(name==='desktop')break;
 }
 release();
 await expect(page.locator('#mini-game .np-load')).toHaveCount(0);
 const spin=page.locator('#mini-game [data-np=spin]');await expect(spin).toBeEnabled({timeout:20000});
 await spin.click();
 await expect.poll(()=>starts.length,{timeout:20000}).toBe(1);
 expect(starts[0]).toBe('10');
 await page.screenshot({path:`${out}/host-ready-phone.png`});
 // Close and reopen: the cached pictures open the game at once and no new stake is taken.
 await page.locator('#studio-game-list').click().catch(()=>{});
 await chooseGame(page,'studio-neopolis');
 await expect(page.locator('#mini-game [data-np=spin]')).toBeVisible({timeout:20000});
 await page.waitForTimeout(1500);
 expect(starts.length).toBe(1);
});
