import {expect,type Page} from '@playwright/test';
import {test} from './themed-room';
import {enterGameHall,chooseGame} from './game-layout-host';
import {walletSnapshot} from './wallet-snapshot';

/** The stand keeps the initial casino bank, so its limit is below the largest common amounts in every game here. */
const PRESETS=[10,20,50,100,200,500,1000,2000,5000,10000];
const kit='[data-cc-stake-step="1"]',labelled='button[aria-label="Увеличить ставку"]';
const games:Record<string,string>={
 'studio-caramel-carnival':kit,'studio-afterglow':kit,'studio-meme-overload':kit,'studio-nitro-run':kit,'studio-last-convoy':kit,
 'studio-cosmic-escape':labelled,'studio-velvet-reign':labelled,'studio-caribbean-treasures':'[data-ct-action="stake-up"]',
 'studio-forest-heart':'[data-fh="higher"]','studio-dracona':'#bet-up','panda-dragon-preview':labelled,
};
/** These two games draw inside their own same-origin frame. */
const framed=new Set(['studio-forest-heart','studio-dracona']);
const cents=(text:string|null)=>Math.round(Number((text??'').replace(/\s/g,'').replace(',','.'))*100);
async function openGame(page:Page,id:string){
 await chooseGame(page,id);
 const scope=framed.has(id)?page.frameLocator('#mini-game iframe'):page.locator('#mini-game'),plus=scope.locator(games[id]).first();
 const intro=scope.locator('[data-cc-action="enter"],[data-lg-dialog-action="enter"]').first();
 const field=scope.locator('input[data-manual-stake],.panda-input').first();
 await expect.poll(async()=>{if(await intro.isVisible()&&await intro.isEnabled())await intro.click({timeout:2000}).catch(()=>{});return await field.isVisible()&&await field.isEditable()&&!await intro.isVisible();},{timeout:40000}).toBe(true);
 return {plus,field};
}
for(const id of Object.keys(games))test('stake steps stop at the casino limit: '+id,async({page,roomPath})=>{
 await enterGameHall(page,roomPath);await page.setViewportSize({width:1440,height:900});
 const limit=(await (await page.request.get('/api/risk/limits')).json()).games[id] as number;
 expect(limit).toBeGreaterThanOrEqual(10);expect(limit).toBeLessThan(10000);
 const allowed=PRESETS.filter(value=>value<=limit),debits=(await walletSnapshot(page)).entries.filter((e:any)=>e.kind==='bet').length;
 const {plus,field}=await openGame(page,id);
 await field.fill('0.10');await field.blur();
 for(const value of allowed.slice(1)){await plus.click();await expect.poll(async()=>cents(await field.inputValue())).toBe(value);}
 await expect(plus,'the last allowed amount stops the step').toBeDisabled();
 await field.fill(((limit+1)/100).toFixed(2));await expect(field,'an amount above the limit is refused').toHaveAttribute('aria-invalid','true');
 await field.fill((limit/100).toFixed(2));await expect(field).toHaveAttribute('aria-invalid','false');
 if(id==='studio-cosmic-escape'){
  await field.fill('0.10');await field.blur();await page.locator('#mini-game [data-cosmic-missions]').first().click();
  const next=page.locator('#mini-game [data-lg-dialog-action="stake:1"]'),shown=page.locator('#mini-game .ce-mission-stake strong');
  for(const value of allowed.slice(1)){await next.click();await expect.poll(async()=>cents(await shown.textContent())).toBe(value);}
  await expect(next,'a mission stake has the same limit').toBeDisabled();
 }
 if(id==='studio-velvet-reign'){
  await field.fill('0.10');await field.blur();await page.locator('#mini-game [data-vr-buy]').first().click();
  const next=page.locator('#mini-game [data-lg-dialog-action="stake:1"]'),shown=page.locator('#mini-game .ce-mission-stake strong');
  for(const value of allowed.slice(1)){await next.click();await expect.poll(async()=>cents(await shown.textContent())).toBe(value);}
  await expect(next,'a bonus stake has the same limit').toBeDisabled();
 }
 expect((await walletSnapshot(page)).entries.filter((e:any)=>e.kind==='bet'),'choosing a stake never places a bet').toHaveLength(debits);
});
