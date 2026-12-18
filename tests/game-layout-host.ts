import { selectEntryMode } from './entry-mode';
import {expect,type Page} from '@playwright/test';

export async function enterGameHall(page:Page,path:string){
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto(path);
 const club=page.locator('[data-entry-mode="club"]');
 const email=page.getByLabel('Почта',{exact:true});
 // The entry card shows the mode tiles beside the sign-in form; older hosts showed the mode screen first.
 await expect(email.or(club).first()).toBeVisible({timeout:30000});
 if(await club.isVisible()&&await club.getAttribute('aria-pressed')!=='true')await selectEntryMode(page);
 await expect(email).toBeVisible({timeout:30000});
 await email.fill(`layout-${crypto.randomUUID()}@example.test`);
 await page.getByLabel('Пароль',{exact:true}).fill('Royal-layout-check-123!');await page.locator('#login-button').click();
 const character=page.locator('#character-step');
 // A host from before the mode screen asks for the mode only after sign-in.
 await expect.poll(async()=>{
  if(await character.isVisible())return true;
  const adult=page.locator('#entry-adult-yes');if(await adult.isVisible()&&await adult.isEnabled())await adult.click();
  if(await club.isVisible()&&await club.isEnabled()&&await club.getAttribute('aria-pressed')!=='true')await club.click();
  return false;
 },{timeout:30000}).toBe(true);
 const join=page.getByRole('button',{name:'Войти в зал',exact:true});
 await expect(join).toBeEnabled({timeout:30000});await join.click();
 // Joining the room on the local stand took up to 4.7 s, too close to the default 5 s wait; meanwhile the button is disabled and the header says "Подключаемся…".
 await expect(page.locator('#join-dialog')).toBeHidden({timeout:90000});
 await expect.poll(()=>page.evaluate(()=>{try{return (window as any).royalDemo?.getState()?.online;}catch{return false;}}),{timeout:30000}).toBe(true);
 if(process.env.LAYOUT_PUBLIC!=='1'){
  const credit=await page.request.post('/__test/layout/topup');expect(credit.ok(),await credit.text()).toBe(true);
  if(process.env.LAYOUT_BUILT==='1'){await page.reload();await selectEntryMode(page);await expect.poll(()=>page.evaluate(()=>{try{return (window as any).royalDemo?.getState()?.online;}catch{return false;}}),{timeout:30000}).toBe(true);}
  else await page.evaluate(async()=>{const module='/src/wallet/WalletClient.ts';await(await import(/* @vite-ignore */module)).demoWallet.refresh();});
 }
 if(await page.locator('#room-overview').getAttribute('aria-pressed')!=='true')await page.locator('#room-overview').click();
 await expect.poll(()=>page.evaluate(()=>Math.abs((window as any).royalDemo.getState().view.width-document.getElementById('game')!.clientWidth))).toBeLessThanOrEqual(1);
 await page.locator('#games-tab').click();
 await expect.poll(async()=>{
  if(await page.locator('#mini-dialog').isVisible())return true;
  const cabinet=page.locator('[data-cabinet="studio-cosmic-escape"]');
  try{
   if(!await cabinet.isVisible())await page.locator('#games-tab').click({timeout:4000});
   if(!await page.locator('#mini-dialog').isVisible())await cabinet.click({timeout:4000});
  }catch(error){if(!(error instanceof Error&&error.name==='TimeoutError'))throw error;}
  return page.locator('#mini-dialog').isVisible();
 },{timeout:60000,intervals:[1000,4000]}).toBe(true);
 await expect(page.locator('.royal-platform')).toBeVisible();
 await expect(page.locator('#mini-dialog .mini-top .game-mode-badge')).toHaveCount(0);
}
export async function chooseGame(page:Page,id:string){
 if(await page.locator('#mini-dialog').getAttribute('data-game')!=='royal-catalog')await page.locator('#studio-game-list').click();
 await page.locator(`[data-platform-game="${id}"]`).click();await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id',id);
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await expect(page.locator('#mini-dialog .mini-top .game-mode-badge')).toHaveCount(0);
}
