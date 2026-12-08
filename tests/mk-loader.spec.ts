import {expect,type Page} from '@playwright/test';
import {mkdir} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall} from './game-layout-host';

// Local copies of room-ui helpers: room-ui imports world.ts, whose JSON imports the test loader rejects.
async function worldPoint(page:Page,x:number,y:number){
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 const box=(await page.locator('#game canvas').boundingBox())!;const {view}=await page.evaluate(()=>(window as any).royalDemo.getState());
 return {x:box.x+(x-view.x)*view.zoom*box.width/view.width,y:box.y+(y-view.y)*view.zoom*box.height/view.height};
}
async function toTables(page:Page){
 if(await page.evaluate(()=>(window as any).royalDemo.getState().hall)==='tables')return;
 if(await page.locator('#room-overview').getAttribute('aria-pressed')!=='true')await page.locator('#room-overview').click();
 await page.waitForTimeout(400);
 // The arcade door to the tables hall (HALL_DOORS.arcade.click).
 const door=await worldPoint(page,900,107);await page.mouse.click(door.x,door.y);
 await expect.poll(()=>page.evaluate(()=>(window as any).royalDemo.getState().hall),{timeout:30000}).toBe('tables');
}

const out=process.env.LAYOUT_ARTIFACTS_DIR||'artifacts/work/mk-loader';
async function openCombat(page:Page){
 await page.keyboard.press('Escape');await expect(page.locator('#mini-dialog')).toBeHidden();
 await toTables(page);
 if(await page.locator('#room-overview').getAttribute('aria-pressed')!=='true')await page.locator('#room-overview').click();
 await expect.poll(async()=>{if(await page.locator('[data-combat]').isVisible())return true;const point=await worldPoint(page,1460,425);await page.mouse.click(point.x,point.y);return page.locator('[data-combat]').isVisible();},{timeout:30000,intervals:[500,1500]}).toBe(true);
 return page.locator('[data-combat]');
}

test('Mortal Kombat hides the duel until every fighter frame has loaded and retries a failed frame',async({page,roomPath})=>{
 await mkdir(out,{recursive:true});
 await enterGameHall(page,roomPath);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/mortal-kombat/arenas/0/arena.png*',async route=>{await held;await route.continue();});
 let fail=true;await page.route('**/mortal-kombat/fighters/kano/right/stand/0.png*',route=>fail?route.abort():route.continue());
 await page.setViewportSize({width:1440,height:900});
 const game=await openCombat(page);
 await expect(game).toHaveAttribute('data-assets','loading');
 await expect(page.locator('[data-load]')).toBeVisible();await expect(page.locator('.mk-arena')).toBeHidden();
 await expect(page.locator('#shared-close')).toBeVisible();
 await expect(page.locator('[data-load-note]')).toHaveText('Кадры бойцов: 103 из 105');
 await page.screenshot({path:`${out}/loader-desktop.png`});
 await page.setViewportSize({width:393,height:852});await page.screenshot({path:`${out}/loader-phone.png`});
 release();
 await expect(game).toHaveAttribute('data-assets','error');
 await expect(page.locator('[data-load-title]')).toHaveText('АРЕНА НЕ ЗАГРУЗИЛАСЬ');
 await expect(page.locator('[data-load-retry]')).toBeFocused();
 await page.screenshot({path:`${out}/loader-error-phone.png`});
 fail=false;await page.locator('[data-load-retry]').click();
 await expect(game).toHaveAttribute('data-assets','ready');
 await expect(page.locator('[data-load]')).toBeHidden();await expect(page.locator('.mk-arena canvas')).toBeVisible();
 await page.screenshot({path:`${out}/ready-phone.png`});
});
