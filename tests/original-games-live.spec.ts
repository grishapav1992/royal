import {test, expect} from '@playwright/test';
import {dropOnce, openPlinko} from './plinko-host';

test('Plinko settles one complete wager in the shared wallet and replays it after close', async ({page})=>{
  const initial=await openPlinko(page);
  const {wallet,request,submitted}=await dropOnce(page,initial);
  await page.locator('#mini-dialog .mini-top [data-close]').click();
  const result=await page.evaluate(async body=>{
    const {account}=await (await fetch('/api/auth/me')).json();
    const response=await fetch('/api/demo-wallet/operations',{method:'POST',
      headers:{'Content-Type':'application/json','X-Royal-Account-Id':account.id},body:JSON.stringify(body)});
    return response.json();
  },request);
  expect(result.wallet.balance).toBe(wallet.balance);
  expect(result.wallet.entries).toEqual(wallet.entries);
  expect(submitted).toEqual([request.id,request.id]);
});
