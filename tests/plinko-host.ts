import {expect, type Page} from '@playwright/test';
import {selectEntryMode, roomNetwork} from './entry-mode';

export const testPassword = 'Royal-local-test-password-42!';
export async function openPlinko(page: Page) {
  await page.goto('/?mode=casino');
  await selectEntryMode(page,'casino');
  await page.getByLabel('Почта', {exact:true}).fill('plinko-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('Пароль', {exact:true}).fill(testPassword);
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await expect.poll(async()=>(await roomNetwork(page))?.status,{timeout:30000}).toBe('connected');
  const fund=await page.request.post('/__test/progression/fund');
  expect(fund.ok()).toBe(true);
  const initial=(await fund.json()).wallet.balance;
  await page.reload();
  await selectEntryMode(page,'casino');
  await expect.poll(async()=>(await roomNetwork(page))?.status,{timeout:30000}).toBe('connected');
  await page.locator('#casino-catalog [data-platform-game="royal-plinko"]').click();
  await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id','royal-plinko',{timeout:25000});
  await page.locator('[data-vp=enter]').click();
  await expect(page.locator('[data-vp=drop]')).toBeEnabled({timeout:20000});
  return initial;
}

export async function dropOnce(page:Page, initial:number) {
  const submitted:string[]=[];
  page.on('request',req=>{
    if(req.url().endsWith('/api/demo-wallet/operations') && req.method()==='POST') submitted.push(req.postDataJSON().id);
  });
  const result=page.waitForResponse(r=>r.url().endsWith('/api/demo-wallet/operations') && r.request().method()==='POST');
  await page.locator('[data-vp=drop]').evaluate(button=>{
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  const response=await result;
  expect(response.ok()).toBe(true);
  const request=response.request().postDataJSON();
  expect(request).toMatchObject({kind:'play',gameId:'royal-plinko',amount:0.1,rulesVersion:1,stakePolicyVersion:1});
  const {wallet,gameRound}=await response.json();
  expect(gameRound).toMatchObject({gameId:'royal-plinko',stakeUnits:'10'});
  expect(Math.round(wallet.balance*100)).toBe(Math.round(initial*100)-10+Number(gameRound.payoutUnits));
  const entries=wallet.entries.filter((row:{operationId:string})=>row.operationId===request.id);
  expect(entries.filter((row:{kind:string})=>row.kind==='bet')).toHaveLength(1);
  expect(entries.filter((row:{kind:string})=>row.kind==='win')).toHaveLength(1);
  await expect(page.locator('[data-vp=result-amount]')).not.toBeEmpty({timeout:20000});
  await expect(page.locator(`[data-pocket="${gameRound.outcome.bucket}"]`)).toHaveClass(/vp-landed/);
  await expect(page.locator('[data-vp=drop]')).toBeEnabled();
  expect(submitted).toEqual([request.id]);
  return {submitted, wallet, request};
}
