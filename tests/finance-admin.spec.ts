import { readFile } from 'node:fs/promises';
import { test,expect,type Page } from '@playwright/test';
import { CHAIN_CASINO_FOREIGN_SIGNATURE } from '../src/shared/chainCasino';
const apiUrl='http://127.0.0.1:2594';
test.beforeEach(async({page})=>{
  await page.route('https://fonts.googleapis.com/**',route=>route.fulfill({status:200,contentType:'text/css',body:''}));
  await page.route('**/api/**',async route=>{
    const response=await route.fetch({url:route.request().url().replace('http://127.0.0.1:5194',apiUrl)});
    await route.fulfill({response});
  });
});
test.afterEach(async({page})=>{await page.unrouteAll({behavior:'wait'});});
// The fixture has no mail service, so its server asks for no codes. These answers show what the cabinet does when it is asked;
// the letter itself and the right code are checked in auth-mail.spec.ts.
const unconfirmed=async(page:Page,path:string)=>{
  await page.route('**/api/admin/confirm/code',route=>route.fulfill({json:{challenge:'a'.repeat(64),retryIn:60,kept:false}}),{times:1});
  await page.route('**/api/admin/'+path,route=>route.fulfill({status:403,json:{error:'Подтверди действие кодом из письма.',code:'confirm_required'}}),{times:1});
};
const dismiss=async(page:Page)=>{
  const dialog=page.locator('dialog.code-dialog');await expect(dialog.getByLabel('Код из письма')).toBeFocused();
  await dialog.getByRole('button',{name:'Отмена'}).click();await expect(dialog).toHaveCount(0);
};

const SECTION:Record<string,string>={home:'home',players:'players',operations:'money',deposits:'money',withdrawals:'money',casino:'money',games:'games',limits:'settings',gateway:'settings',audit:'settings'};
/** Opens a part of the cabinet as the owner does: its section in the menu, then the tab under the title. On a phone the menu is at the bottom. */
const openTab=async(page:Page,tab:string)=>{
  const section=SECTION[tab],side=page.locator(`nav [data-section="${section}"]`);await expect(page.locator('.topbar h1')).toBeVisible();
  if(await side.isVisible())await side.click();
  else{
    const bottom=page.locator(`.bottom-nav [data-section="${section}"]`);
    if(await bottom.count())await bottom.click();else{await page.locator('[data-more-menu]').click();await page.locator(`#more [data-section="${section}"]`).click();}
  }
  const part=page.locator(`#tabs [data-tab="${tab}"]`);
  if(section==='money'||section==='settings'){if(await part.getAttribute('aria-current')===null)await part.click();await expect(part).toHaveAttribute('aria-current','true');}
};
/** Opens every fold on the page: what is one click below for the owner is checked as visible text. */
const unfold=async(page:Page)=>{
  await page.locator('#content').evaluate(el=>{
    el.querySelectorAll('details').forEach(d=>{d.open=true;});el.querySelectorAll<HTMLElement>('[data-more][aria-expanded="false"]').forEach(more=>more.click());
  });
};
const openNetworks=async(page:Page)=>{await openTab(page,'gateway');await expect(page.locator('.networks h2')).toHaveText('Сети');await unfold(page);};
const openHome=async(page:Page)=>{await openTab(page,'home');await expect(page.locator('.decisions h2')).toHaveText('Ждёт твоего решения');await expect(page.locator('.metrics')).toBeVisible();};

test('owner follows money from summary to a player, adjusts once after a lost response, controls access and exports a filtered page',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('cash-owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.getByRole('heading',{name:'Главная',level:1})).toBeVisible();await expect(page.locator('.metrics')).toBeVisible();
  await expect(page.locator('#environment')).toBeVisible();await expect(page.locator('#environment')).toHaveText('Тестовые деньги');
  await page.screenshot({path:testInfo.outputPath('desktop.png'),fullPage:true});
  await openTab(page,'operations');await expect(page.locator('#filters')).toBeHidden();
  // A deposit names its coin and its network, in the list and in its card.
  const deposit=page.locator('tbody tr').filter({hasText:'Пополнение'});await expect(deposit).toContainText('USDC, Base Sepolia');
  await deposit.locator('[data-operation]').click();await expect(page.locator('#modal .operation-amount')).toHaveText('100,00 USDC');
  await expect(page.locator('#modal .details > div').filter({hasText:'Монета'}).locator('dd')).toHaveText('USDC, Base Sepolia');await page.locator('#modal .close').click();
  await page.getByRole('button',{name:'Фильтры',exact:true}).click();
  await page.getByRole('combobox',{name:'Операция',exact:true}).selectOption('game');
  await expect(page.locator('tbody tr')).toHaveCount(12);
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Скачать',exact:true}).click();const file=await download;expect(file.suggestedFilename()).toBe('royal-payments-operations.csv');
  // Amounts are numbers of a spreadsheet: an ordinary minus, no spaces, no apostrophe before them.
  const cells=(await readFile((await file.path())!,'utf8')).split('\r\n').slice(1).flatMap(line=>line.split(';').slice(10,14));
  expect(cells).toHaveLength(48);for(const cell of cells)expect(cell).toMatch(/^"-?\d+,\d{2,6}"$/);expect(cells.some(cell=>cell.startsWith('"-'))).toBe(true);
  await page.getByRole('button',{name:'Maria_Volkova'}).first().click();
  await expect(page.getByRole('heading',{name:'Maria_Volkova'})).toBeVisible();
  const beforeText=await page.locator('.profile-balance strong').innerText();
  await page.getByRole('button',{name:'Изменить баланс',exact:true}).click();
  await page.getByLabel('Сумма, USDT',{exact:true}).fill('2,125');
  await page.getByLabel('Причина',{exact:true}).fill('Проверка начисления с потерей ответа');
  let once=true;const sent:any[]=[];await page.route('**/api/admin/actions',async route=>{
    sent.push(route.request().postDataJSON());
    const response=await route.fetch({url:apiUrl+'/api/admin/actions'});
    if(once){once=false;await route.abort('failed');}else await route.fulfill({response});
  });
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')));
  // The owner closes the question about the code before anything was sent: nothing is saved, and the amount may be corrected.
  await unconfirmed(page,'actions');
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();await dismiss(page);
  await expect(page.locator('.form-error')).toHaveText('Действие не подтверждено. Подтверди его, чтобы выполнить.');
  expect(await saved()).toEqual([]);expect(sent).toEqual([]);await expect(page.getByLabel('Направление')).toBeEnabled();
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('.form-error')).toContainText('же номером');
  await expect(page.getByLabel('Сумма, USDT',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByLabel('Причина',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByLabel('Направление')).toBeDisabled();
  const original=await saved();expect(original).toHaveLength(1);
  // Even a stale editable DOM must not replace the payload of a sent command.
  await page.getByLabel('Сумма, USDT',{exact:true}).evaluate((input:HTMLInputElement)=>input.value='999');
  // The owner closes the question about the code: the command stays saved and keeps its number.
  await unconfirmed(page,'actions');
  await page.getByRole('button',{name:'Повторить то же действие',exact:true}).click();await dismiss(page);
  await expect(page.locator('.form-error')).toContainText('Действие не подтверждено');
  expect(await saved()).toEqual(original);
  await page.locator('#modal > .close').click();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(page.getByLabel('Сумма, USDT',{exact:true})).toHaveValue('2,125');
  await page.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(page.locator('#modal')).not.toBeVisible();
  expect(await saved()).toHaveLength(0);expect(sent[1].id).toBe(sent[0].id);expect(sent[1].deltaUnits).toBe('2125000');
  await page.getByRole('button',{name:'Maria_Volkova'}).first().click();
  await expect(page.locator('.profile-balance strong')).not.toHaveText(beforeText);
  const current=await page.request.get(apiUrl+'/api/admin/session');const owner=(await current.json()).account;
  const response=await page.request.post(apiUrl+'/api/admin/report',{headers:{Origin:'http://127.0.0.1:5194','x-royal-admin-account':owner.id},data:{source:'payments',filters:{kind:'adjustment'}}});
  const report=await response.json();expect(report.totals.count).toBe(1);expect(report.totals.adjustments).toBe('2125000');
  await page.getByRole('button',{name:'Изменить баланс',exact:true}).click();
  await page.getByLabel('Сумма, USDT',{exact:true}).fill('1 000 000');
  await page.getByLabel('Причина',{exact:true}).fill('Проверка подтверждённого отказа резерва');
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('#modal')).not.toBeVisible();expect(await saved()).toHaveLength(0);
  expect(sent[2].id).not.toBe(sent[0].id);
  await page.getByRole('button',{name:'Приостановить операции',exact:true}).click();
  await page.getByLabel('Причина',{exact:true}).fill('Проверка приостановки платных игр');
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('.profile-balance .badge')).toContainText('приостановлены');
  await page.locator('#close-profile').click();await expect(page.locator('#profile')).toBeHidden();
  await openTab(page,'audit');await expect(page.locator('tbody')).toContainText('Проверка начисления с потерей ответа');
  await openTab(page,'players');await expect(page.locator('tbody')).toContainText('Maria_Volkova');
  await openHome(page);
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('.metrics')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('mobile.png'),fullPage:true});
  const overflow=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,elements:[...document.querySelectorAll<HTMLElement>('body *')].map(el=>({tag:el.tagName,id:el.id,cls:el.className,right:el.getBoundingClientRect().right,width:el.getBoundingClientRect().width})).filter(el=>el.right>innerWidth+1).slice(0,20)}));
  if(overflow.scroll>overflow.width)console.log(JSON.stringify(overflow));
  expect(overflow.scroll<=overflow.width).toBe(true);
  await openTab(page,'operations');await page.locator('#toggle-filters').click();
  await page.getByRole('combobox',{name:'Соперник',exact:true}).selectOption('pvp');
  await expect(page.locator('.table-empty')).toContainText('Операций не найдено');
  await page.getByRole('button',{name:'Сбросить',exact:true}).click();await expect(page.locator('tbody tr').first()).toBeVisible();
  await openHome(page);
  // An unanswered action of a removed payment method is dropped: nothing could ever finish it, and it would hold back every new one.
  for(const old of [{source:'payments',action:'refresh'},{source:'nile',action:'adjust'}]){
    await page.evaluate(([key,op])=>localStorage.setItem(key,op),['royal-finance-action:'+owner.id,JSON.stringify({id:crypto.randomUUID(),playerId:owner.id,...old})]);
    await page.reload({waitUntil:'domcontentloaded'});await expect(page.locator('.metrics')).toBeVisible();
    await expect(page.locator('.pending-action')).toHaveCount(0);expect(await saved()).toHaveLength(0);
  }
  expect(errors).toEqual([]);
});

test('owner sees gateway attention on every tab, reads network cards and resumes a halted network once after a lost response',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const alert=page.locator('.network-alert'),dot=page.locator('nav [data-section="settings"] .nav-dot'),modal=page.locator('#modal');
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')).map(([,value])=>JSON.parse(value)));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  // The first page names the worst problems of the networks and counts the rest; decisions are counted in the menu.
  await expect(alert.first()).toContainText('Сеть Base Sepolia остановлена, пополнения в ней не зачисляются.');await expect(alert.first()).toHaveClass(/critical/);
  await expect(alert).toHaveCount(4);await expect(alert.last()).toContainText('И ещё 12 замечаний по сетям');
  await expect(page.locator('nav [data-section="home"] .nav-count')).toHaveText('7');
  await expect(dot).toBeVisible();await expect(dot).toHaveClass(/critical/);await noOverflow();await noEmDash();
  await page.screenshot({path:testInfo.outputPath('summary-banner-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  const more=page.locator('[data-more-menu]');
  await expect(alert.first()).toBeVisible();await expect(more).toBeInViewport({ratio:1});await expect(more.locator('.nav-dot')).toBeVisible();
  await more.click();await expect(page.locator('#more [data-section="settings"]')).toBeInViewport({ratio:1});await expect(page.locator('#more [data-section="settings"] .nav-dot')).toBeVisible();
  await page.keyboard.press('Escape');await expect(page.locator('#more')).toBeHidden();
  await noOverflow();
  await page.screenshot({path:testInfo.outputPath('summary-banner-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await alert.first().getByRole('button',{name:'Открыть сеть',exact:true}).click();
  await expect(page.locator('.networks h2')).toHaveText('Сети');await expect(alert).toHaveCount(0);await expect(page.locator('#search')).toHaveCount(0);await expect(page.locator('#range')).toBeHidden();
  // A stopped network is open at once with its button; the others and the technical data take a click.
  await expect(page.locator('.network-card[data-network="base-sepolia"] .network-halt')).toBeVisible();
  await expect(page.locator('.network-card[data-network="polygon-amoy"] .network-body')).toBeHidden();await expect(page.locator('.network-tech[open]')).toHaveCount(0);
  await page.locator('.network-card[data-network="polygon-amoy"] summary.network-title').click();await expect(page.locator('.network-card[data-network="polygon-amoy"] .network-facts')).toBeVisible();
  await unfold(page);
  const cards=page.locator('.network-card'),base=cards.filter({hasText:'Base Sepolia'}),amoy=cards.filter({hasText:'Polygon Amoy'});
  await expect(cards).toHaveCount(3);await expect(page.locator('.usage:not(.payout-usage)').getByRole('meter')).toHaveCount(6);
  await expect(base.locator('.network-title .badge')).toHaveText('Остановлена');await expect(amoy.locator('.network-title .badge')).toHaveText('Нужны действия');
  await expect(base).toContainText('Провайдеры по-разному описывают один перевод.');
  await expect(base).toContainText('Пополнения не зачисляются, пока ты её не возобновишь');
  await expect(amoy.getByRole('meter',{name:'Основной провайдер'})).toHaveAttribute('aria-valuenow','100000');
  await expect(amoy).toContainText('Суточный предел исчерпан: поиск по нажатию идёт раз в 15 минут.');
  await expect(page.locator('.panel.attention h2')).toHaveText('Требует внимания (15)');await expect(page.locator('.attention li')).toHaveCount(15);
  await expect(page.locator('.gateway-reviews h2')).toHaveText('Пополнения на разборе (1)');const reviews=page.locator('.gateway-reviews tbody tr');
  await expect(reviews).toHaveCount(1);await expect(reviews).toContainText('Maria_Volkova');await expect(reviews).toContainText('25,00 USDC');
  await expect(page.locator('.gateway-alerts tbody tr')).toHaveCount(14);
  await expect(page.locator('.gateway-alerts tbody')).toContainText('суточный предел запросов основного провайдера исчерпан');
  await expect(page.locator('.gateway-telegram.warning')).toContainText('Telegram не отвечает. Ждут отправки: 2');
  await expect(page.locator('.panel.attention')).not.toContainText('Telegram');
  await noOverflow();await noEmDash();
  await page.screenshot({path:testInfo.outputPath('gateway-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await noOverflow();
  const resumeButton=base.getByRole('button',{name:'Возобновить сеть',exact:true}),buttonBox=await resumeButton.boundingBox(),haltBox=await base.locator('.network-halt').boundingBox();
  expect(buttonBox!.width).toBeGreaterThan(haltBox!.width-40);
  await page.screenshot({path:testInfo.outputPath('gateway-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  const sent:any[]=[];let lose=true;
  await page.route('**/api/admin/chain/resume',async route=>{
    sent.push(route.request().postDataJSON());
    const response=await route.fetch({url:apiUrl+'/api/admin/chain/resume'});
    if(lose&&response.status()===200){lose=false;await route.abort('failed');}else await route.fulfill({response});
  });
  const reason='Провайдер заменён, перевод сверен в обозревателе блоков';
  await resumeButton.click();
  await expect(page.getByRole('heading',{name:'Возобновить сеть Base Sepolia'})).toBeVisible();
  await expect(modal).toContainText('Причина остановки: Провайдеры по-разному описывают один перевод. Остановлена');
  await page.getByLabel('Что проверено').fill(reason);
  await unconfirmed(page,'chain/resume');
  await modal.getByRole('button',{name:'Возобновить сеть',exact:true}).click();await dismiss(page);
  await expect(modal.locator('.form-error')).toHaveText('Действие не подтверждено. Подтверди его, чтобы выполнить.');
  // Nothing was sent, so nothing is kept and the text may be corrected.
  await expect(page.getByLabel('Что проверено')).not.toHaveAttribute('readonly','');expect(await saved()).toHaveLength(0);expect(sent).toHaveLength(0);
  await modal.getByRole('button',{name:'Возобновить сеть',exact:true}).click();
  await expect(modal.locator('.form-error')).toContainText('же номером');
  await expect(page.getByLabel('Что проверено')).toHaveAttribute('readonly','');
  const original=await saved();expect(original).toHaveLength(1);expect(original[0]).toMatchObject({action:'chain-resume',network:'base-sepolia',haltSeq:1,reason});
  await noEmDash();
  // Now an answer was lost: closing the question about the code keeps the command and its number.
  await unconfirmed(page,'chain/resume');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();await dismiss(page);
  await expect(modal.locator('.form-error')).toContainText('же номером');
  expect(await saved()).toEqual(original);
  await page.locator('#modal > .close').click();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Возобновить сеть Base Sepolia'})).toBeVisible();
  await expect(page.getByLabel('Что проверено')).toHaveValue(reason);await expect(page.getByLabel('Что проверено')).toHaveAttribute('readonly','');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(modal).not.toBeVisible();
  await expect(page.locator('#notice')).toContainText('Сеть Base Sepolia возобновлена. Действие сохранено в истории.');
  expect(await saved()).toHaveLength(0);
  expect(sent).toHaveLength(2);expect(sent.every(body=>body.id===original[0].id&&body.network==='base-sepolia'&&body.haltSeq===1&&body.reason===reason)).toBe(true);
  await openNetworks(page);
  await expect(base.locator('.network-title .badge')).toHaveText('Вывод остановлен');await expect(base.getByRole('button',{name:'Возобновить сеть'})).toHaveCount(0);
  await expect(page.locator('.gateway-alerts tbody')).toContainText('Сеть Base Sepolia возобновлена владельцем.');
  await openTab(page,'audit');
  const audit=page.locator('tbody');
  await expect(audit).toContainText('Возобновление сети');await expect(audit).toContainText('Сети');await expect(audit).toContainText('Без игрока');
  await expect(audit).toContainText('Сеть base-sepolia: '+reason);
  expect(errors).toEqual([]);
});

test('owner reads the sweep to the casino wallet: card blocks, latest sweeps and frozen addresses at 1440 and 390 without scrolling sideways',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openNetworks(page);
  const attention=page.locator('.attention li');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: адреса, замороженные эмитентом за 7 дней: 2.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: замороженных адресов с расхождением за 7 дней: 1.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: сбор ждёт пополнения адреса оплаты комиссий.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: на адресе оплаты комиссий меньше порога.'})).toHaveClass('warning');
  await expect(attention.filter({hasText:'Сеть Arbitrum Sepolia: шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.'})).toHaveClass('warning');
  const cards=page.locator('.network-card'),base=cards.filter({hasText:'Base Sepolia'}).locator('.network-sweep'),amoy=cards.filter({hasText:'Polygon Amoy'}).locator('.network-sweep');
  const arbitrum=cards.filter({hasText:'Arbitrum Sepolia'}).locator('.network-sweep');
  await expect(cards.filter({hasText:'Base Sepolia'}).locator('.usage small').first()).toContainText('Сбор 46 · Вывод 0 · Повторы и запасной узел 0 · Отказы 38');
  // The provider whose spare works says since when; the report of a service without spares adds no line.
  await expect(cards.filter({hasText:'Base Sepolia'}).locator('.usage .spare')).toHaveText([/^Не отвечает, с .+ вместо него работает запасной узел$/]);
  await expect(cards.filter({hasText:'Polygon Amoy'}).locator('.usage .spare')).toHaveCount(0);
  await expect(base.locator('h4')).toHaveText('Сбор в кошелёк казино');await expect(base.locator('.sweep-title .badge')).toHaveText('Собирает');
  await expect(base.locator('.sweep-open strong')).toHaveText('Идёт сбор 12: 187,50 USDC с 3 адресов');
  await expect(base.locator('.sweep-open span')).toHaveText(/^Транзакция 0xa1c3…e5f7: попытка 2, отправлена .+, ждёт блока$/);
  await expect(base.locator('.sweep-open code')).toHaveAttribute('title','0x'+'a1c3e5f7'.repeat(8));
  await expect(base).toContainText('На адресах игроков: 35,00 USDC на 2 адресах, самый старый перевод');
  await expect(base).toContainText('На адресах игроков: 12,75 USDT на 1 адресе, самый старый перевод');
  const payer=base.locator('.full-address').first();
  await expect(payer).toHaveText('0x5b38da6a701c568545dcfcb03fcb875f56beddc4');expect(await payer.evaluate(el=>getComputedStyle(el).userSelect)).toBe('all');
  // One sweep needs the reserve the sweeper checks (0,0000984 ETH), every further one the average fee (0,000041 ETH).
  await expect(base.locator('.sweep-address').first()).toContainText(/Остаток 0,0184 ETH, проверен .+, порог 0,01 ETH, хватит примерно на 447 сборов/);
  await expect(base.locator('.full-address').nth(1)).toHaveText('0x9d7f74d0c41e726ec95884e0e97fa6129e3b5e99');
  await expect(base).toContainText(/За 7 дней: 6 сборов, 1\s240,50 USD, комиссия 0,000246 ETH/);
  await expect(base).toContainText('Заморожено адресов: 2, за 7 дней 2');
  await expect(base.locator('.sweep-rule')).toHaveCount(0);
  await expect(amoy.locator('.sweep-title .badge')).toHaveText('Нужен газ');
  await expect(amoy.locator('.sweep-wait')).toHaveText(/^На адресе оплаты комиссий не хватает монеты сети\. Пополни адрес, сбор продолжится сам\. Следующая попытка .+\.$/);
  await expect(amoy.locator('.sweep-rule')).toHaveText(/^Сбор начнётся при 500,00 USD по одной монете или через 72 ч после перевода \(для самого старого перевода это .+\)\. Сумма и срок считаются только по адресам, которые окупают свою долю комиссии вместе с частью платы за саму транзакцию\.$/);
  // While the sweeper says the gas is short, the card promises no sweeps.
  await expect(amoy.locator('.sweep-address.warning')).toContainText(/Остаток 3,5 POL, проверен .+, порог 20 POL$/);
  await expect(amoy).not.toContainText('хватит');
  await expect(amoy).toContainText('На адресах игроков: 820,00 USDT на 14 адресах');
  await expect(arbitrum.locator('.sweep-title .badge')).toHaveText('Повтор');
  await expect(arbitrum.locator('.sweep-wait')).toHaveText(/^Шаг сбора не выполнен, повтор через минуту\. Если так больше 30 минут, проверь провайдеров сети\. Повторяется с .+\.$/);
  await expect(arbitrum.locator('.sweep-address').first()).toContainText(/Остаток 0,004 ETH, проверен .+, порог 0,001 ETH, хватит примерно на 11\s108 сборов/);
  await expect(arbitrum).toContainText(/За 7 дней: 3 сбора, 96,00 USD, комиссия 0,00000108 ETH/);
  expect(await page.locator('#content > *').evaluateAll(els=>els.map(el=>el.className).filter(c=>/networks|gateway-(sweeps|frozen|reviews|alerts)/.test(c))))
    .toEqual(['panel networks','panel fold gateway-reviews','panel fold gateway-sweeps','panel fold gateway-frozen','panel fold gateway-alerts']);
  const sweeps=page.locator('.gateway-sweeps tbody tr');
  await expect(page.locator('.gateway-sweeps h2')).toHaveText('Сбор в кошелёк казино (6)');await expect(sweeps).toHaveCount(6);
  await expect(sweeps.locator('.badge')).toHaveText(['Идёт','Собран','Откатился','Отвергнут','Перебит другой транзакцией','Собран']);
  await expect(sweeps.nth(4).locator('.badge')).toHaveClass(/failed/);
  await expect(sweeps.nth(0)).toContainText('ожидается 187,50');await expect(sweeps.nth(0)).toContainText('ещё нет');
  await expect(sweeps.nth(1)).toContainText('312,00');await expect(sweeps.nth(1)).toContainText('0,000052 ETH');
  await expect(sweeps.nth(2)).toContainText('Polygon Amoy');await expect(sweeps.nth(2)).toContainText('не собрано');await expect(sweeps.nth(2)).toContainText('0,61 POL');
  await expect(sweeps.nth(5)).toContainText('0,00000036 ETH');
  await expect(sweeps.nth(1).locator('code')).toHaveAttribute('title','0x'+'0b'.repeat(32));
  const frozen=page.locator('.gateway-frozen tbody tr');
  await expect(page.locator('.gateway-frozen h2')).toHaveText('Адреса, с которых сбор невозможен (2)');await expect(frozen).toHaveCount(2);
  await expect(frozen.nth(0)).toContainText('Maria_Volkova');await expect(frozen.nth(0)).toContainText('12,50');
  await expect(frozen.nth(0).locator('code')).toHaveAttribute('title','0x'+'4e2a91c7'.repeat(5));await expect(frozen.nth(0)).not.toContainText('расхождение');
  await expect(frozen.nth(1)).toContainText(/40,00\s*расхождение .+/);
  await expect(page.locator('.gateway-frozen .panel-copy')).toContainText('на адресе меньше денег, чем в таблице, проверь его в обозревателе блоков.');
  await expect(page.locator('.gateway-alerts tbody')).toContainText('эмитент монеты заморозил адрес');
  await expect(page.locator('.gateway-alerts tbody')).toContainText('Нужно не меньше 4,1 POL, на адресе 3,5 POL.');
  await expect(page.locator('.gateway-alerts tbody')).toContainText('ключ оплаты комиссий использован вне платёжного сервиса');
  await noOverflow();await noEmDash();
  await page.screenshot({path:testInfo.outputPath('sweep-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('.gateway-sweeps thead')).toBeHidden();await expect(page.locator('.gateway-frozen thead')).toBeHidden();
  await noOverflow();await noEmDash();
  for(const row of [...await sweeps.all(),...await frozen.all(),...await page.locator('.network-sweep').all()]){
    const box=await row.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(390);
  }
  expect(await page.locator('.full-address').evaluateAll(els=>els.every(el=>el.getBoundingClientRect().right<=innerWidth))).toBe(true);
  await page.screenshot({path:testInfo.outputPath('sweep-mobile.png'),fullPage:true});
  await frozen.nth(0).getByRole('button',{name:/Maria_Volkova/}).click();
  await expect(page.getByRole('heading',{name:'Maria_Volkova'})).toBeVisible();await expect(page.locator('.profile-person')).toContainText('player@admin-fixture.test');
  await page.locator('#close-profile').click();
  await page.setViewportSize({width:1440,height:1000});

  // Other states of the same report, changed on the way to the cabinet.
  const variant=async(change:(s:any)=>void)=>{
    await page.unroute('**/api/admin/chain');
    await page.route('**/api/admin/chain',async route=>{
      const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),status=await response.json();change(status);await route.fulfill({response,json:status});
    });
    await openNetworks(page);
  };
  const sweepOf=(s:any,id:string)=>s.networks.find((n:any)=>n.id===id).sweep;
  await variant(s=>{
    // The daily budget: new sweeps resume at 03:00 Moscow as the text says, with no next try a quarter of an hour away.
    sweepOf(s,'polygon-amoy').wait={reason:'budget',since:Date.now()-3600000,until:Date.now()+900000};
    // A reason this cabinet does not know yet, and a maximum wait that has passed.
    Object.assign(sweepOf(s,'arbitrum-sepolia'),{wait:{reason:'later',since:Date.now()-60000,until:Date.now()+60000},maxWaitHours:1});
  });
  await expect(amoy.locator('.sweep-title .badge')).toHaveText('Ждёт предела запросов');
  await expect(amoy.locator('.sweep-wait')).toHaveText('Израсходовано 90% суточного предела запросов. Новый сбор начнётся после 03:00 по Москве, начатый идёт дальше.');
  // Below the reserve one sweep needs, the card says so instead of a count.
  await expect(amoy.locator('.sweep-address').first()).toContainText(/Остаток 3,5 POL, проверен .+, порог 20 POL, не хватит на следующий сбор$/);
  await expect(arbitrum.locator('.sweep-title .badge')).toHaveText('Пауза');
  await expect(arbitrum.locator('.sweep-wait')).toHaveText(/^Новый сбор пока не начинается\. Причина в «Событиях сетей» ниже\. Следующая попытка .+\.$/);
  await expect(arbitrum.locator('.sweep-rule')).toHaveText('Сбор начнётся при 500,00 USD по одной монете или через 1 ч после перевода. Сумма и срок считаются только по адресам, которые окупают свою долю комиссии вместе с частью платы за саму транзакцию.');
  await expect(attention.filter({hasText:'Arbitrum Sepolia: шаг сбора'})).toHaveCount(0);
  await variant(s=>{
    // Sweeping switched off: a gas payer below its threshold is no longer a warning, and a reading of another payer shows no balance.
    Object.assign(sweepOf(s,'polygon-amoy'),{enabled:false,wait:{reason:'off',since:null,until:null}});
    sweepOf(s,'arbitrum-sepolia').gas={...sweepOf(s,'arbitrum-sepolia').gas,balanceWei:null,checkedAt:null};
  });
  await expect(amoy.locator('.sweep-title .badge')).toHaveText('Выключен');await expect(amoy.locator('.sweep-address.warning')).toHaveCount(0);
  await expect(attention.filter({hasText:'Polygon Amoy: на адресе оплаты комиссий меньше порога'})).toHaveCount(0);
  await expect(arbitrum.locator('.sweep-address').first()).toContainText(/Остаток ещё не проверялся, порог 0,001 ETH$/);
  await noOverflow();await noEmDash();
  await variant(s=>{
    // A balance just below its threshold prints below it, not as the same figure: the balance rounded down, the threshold up.
    sweepOf(s,'arbitrum-sepolia').gas={...sweepOf(s,'arbitrum-sepolia').gas,balanceWei:'999640000000000'};
    // The report of an older payment service has no 7-day counts: the key and emptied items come from the rows it lists.
    delete sweepOf(s,'base-sepolia').key;delete sweepOf(s,'base-sepolia').frozen.emptied;sweepOf(s,'base-sepolia').foreign.recent=0;
  });
  await expect(arbitrum.locator('.sweep-address.warning')).toContainText(/Остаток 0,000999 ETH, проверен .+, порог 0,001 ETH/);
  await expect(attention.filter({hasText:'Сеть Arbitrum Sepolia: на адресе оплаты комиссий меньше порога.'})).toHaveClass('warning');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: замороженных адресов с расхождением за 7 дней: 1.'})).toHaveClass('critical');
  expect(errors).toEqual([]);
});

test('owner decides on player payouts: network blocks, decisions, recent payouts, every action and a stopped network at 1440 and 390',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const modal=page.locator('#modal'),notice=page.locator('#notice');
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')).map(([,value])=>JSON.parse(value)));
  const id=(n:number)=>`7a${n}b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4${n}`,tx=(n:number)=>'0x'+(n.toString(16).padStart(2,'0')+'5e7d9c1b').repeat(6)+'5e7d';
  const address='0x71c7656ec7ab88b098defb751b7401b5f6d8976f';
  const gatewayTab=()=>openNetworks(page),homeTab=async()=>{await openHome(page);await unfold(page);};
  const confirm=async(reasonLabel:string,reason:string,button:string)=>{
    await modal.getByLabel(reasonLabel).fill(reason);
    await modal.getByRole('button',{name:button,exact:true}).click();
  };
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await gatewayTab();
  const cards=page.locator('.network-card'),payout=(name:string)=>cards.filter({hasText:name}).locator('.network-payout'),halted=page.locator('.network-card[data-network="base-sepolia"]');
  const base=payout('Base Sepolia'),amoy=payout('Polygon Amoy'),arbitrum=payout('Arbitrum Sepolia');
  // Network blocks: a stopped network with its resume button, a wait for coins with a stuck transaction, refused settings.
  await expect(base.locator('h4')).toHaveText('Вывод игрокам');await expect(base.locator('.sweep-title .badge')).toHaveText('Остановлен');
  await expect(halted.locator('.payout-halt')).toContainText(/Вывод в сети остановлен\..*кошелёк казино отправил транзакцию не через платёжный сервис/s);
  await expect(halted.locator('.payout-halt code')).toHaveText('foreign transaction 0x'+'d4c3b2a1'.repeat(8)+' at nonce 7');
  await expect(halted.getByRole('button',{name:'Возобновить вывод',exact:true})).toBeVisible();
  await expect(base).toContainText(/Монеты в кошельке казино: 1\s500,00 USDC, 820,50 USDT/);
  await expect(base).toContainText('Очередь: проверка 0, ждут решения 2, к отправке 1 на 30,00 USD');
  await expect(base).toContainText('Автоматическое одобрение: выключено');
  await expect(base).not.toContainText('без решения владельца до');
  await expect(amoy).toContainText('Автоматическое одобрение: до 100,00 USD');
  await expect(base.locator('.full-address')).toHaveText('0x2f1a8c0e6b3d4957a8c1e0f2d3b4a5968778695a');
  await expect(base.getByRole('meter',{name:'Заявлено за 24 часа'})).toHaveAttribute('aria-valuenow','24');
  await expect(amoy.locator('.sweep-title .badge')).toHaveText('Нужны монеты');
  await expect(amoy.locator('.sweep-wait')).toHaveText(/^В кошельке казино не хватает монет на следующий вывод\. Пополни кошелёк, вывод продолжится сам\. Игрок видит «в обработке»\. Так с .+\.$/);
  await expect(amoy.locator('.sweep-open strong')).toHaveText('Отправляется вывод 7a4b1c2d');
  // Not in a block yet: no transaction hash is shown, as the payment service reports none.
  await expect(amoy.locator('.sweep-open')).toContainText(/^Отправляется вывод 7a4b1c2dпопытка 3, номер 18, подписана .+, ждёт блока/);await expect(amoy.locator('.sweep-open code')).toHaveCount(0);
  await expect(amoy.locator('.sweep-open')).toContainText('Больше часа не в блоке. Отменить его можно на «Главной».');
  await expect(amoy.locator('.sweep-address.warning')).toContainText(/Монета сети на комиссии: 3,5 POL.*Порог 20 POL/s);
  await expect(amoy.getByRole('meter',{name:'Отправлено за 24 часа'})).toHaveAttribute('aria-valuenow','100');
  await expect(amoy.locator('.meter.full')).toHaveCount(1);
  await expect(arbitrum.locator('.sweep-title .badge')).toHaveText('Выключен');
  await expect(arbitrum.locator('.sweep-wait')).toContainText('Блок payout в настройках сети не принят, вывод в сети выключен.');
  // What still happens there is said as it is: only a transfer already sent is followed, approved payouts wait with the money reserved.
  await expect(arbitrum.locator('.sweep-wait')).toContainText('Новые заявки не принимаются, новые переводы не отправляются. Перевод, уже отправленный в сеть, сервис доводит до конца. Одобренные выводы ждут в очереди, деньги игроков в резерве, их можно отклонить.');
  await expect(page.locator('#content')).not.toContainText('начатые выводы доводятся до конца');
  await expect(arbitrum.locator('.payout-detail code')).toHaveText('payout.maxUnits must not be below payout.minUnits');
  await expect(arbitrum).toContainText('Лимиты: не заданы');await expect(arbitrum.getByRole('meter')).toHaveCount(0);
  // Attention and saved alerts use the texts of chainGatewayAdmin.ts.
  const attention=page.locator('.attention li');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: вывод остановлен, кошелёк казино отправил чужую транзакцию.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: в кошельке казино не хватает монет на вывод.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Arbitrum Sepolia: вывод игрокам выключен.'})).toHaveClass('critical');
  // Decisions are on the first page with their buttons, so the networks do not remind of them.
  await expect(attention.filter({hasText:'ждут твоего решения'})).toHaveCount(0);
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: транзакция вывода не попадает в блок больше часа.'})).toHaveClass('warning');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: в кошельке казино меньше порога монеты сети.'})).toHaveClass('warning');
  const alerts=page.locator('.gateway-alerts tbody');
  await expect(alerts).toContainText('Сеть Base Sepolia: кошелёк казино отправил транзакцию не через платёжный сервис, номер 7.');
  await expect(alerts).toContainText('Сеть Base Sepolia: вывод 7a1b1c2d на 120,00 USDC ждёт решения.');
  await expect(alerts).toContainText('Сеть Polygon Amoy: в кошельке казино не хватает USDT на вывод 7a5b1c2d.');
  await expect(alerts).toContainText('Сеть Polygon Amoy: в сети найден перевод вывода 7a3b1c2d на 40,00 USDT, которого нет в базе.');
  expect(await page.locator('#content > *').evaluateAll(els=>els.map(el=>el.className).filter(c=>/networks|gateway-(payout-recent|sweeps|alerts)/.test(c))))
    .toEqual(['panel networks','panel fold gateway-payout-recent','panel fold gateway-sweeps','panel fold gateway-alerts']);
  const lists=page.locator('.gateway-services li');
  await expect(lists.nth(0)).toContainText('Санкционный список OFAC (США): адресов 127, публикация 17.12.2026, сверен');
  await expect(lists.nth(1)).toHaveClass('warning');await expect(lists.nth(1)).toContainText('Не обновляется, сайт издателя не успевает отдать файл: с');
  await expect(lists.nth(2)).toContainText(/Свой санкционный список: адресов 1284, файл от .+\./);
  // The latest payouts of all players with state, transaction and how each was decided. The stuck payout is older than this list (fixture):
  // its card above comes from the network's in-flight row.
  const recent=page.locator('.gateway-payout-recent tbody tr');
  await expect(recent).toHaveCount(7);
  await expect(recent.locator('.badge')).toHaveText(['Ждёт решения','Ждёт решения','В очереди','Ждёт решения','Выплачен','Отклонён','Отменён']);
  await expect(recent.filter({hasText:'60,00 USDT'})).toHaveCount(0);
  await expect(recent.nth(3).locator('.payout-how')).toHaveText('Ждёт решения');
  await expect(recent.nth(4).locator('code').last()).toHaveAttribute('title',tx(6));await expect(recent.nth(4)).toContainText('Одобрен автоматически');
  await expect(recent.nth(5)).toContainText('Адрес в санкционном списке');await expect(recent.nth(6)).toContainText('Отменён игроком');
  // Both pages at both widths: the networks first, then the decisions on the first page.
  await noOverflow();await noEmDash();
  await page.setViewportSize({width:1440,height:900});await noOverflow();
  await page.evaluate(()=>scrollTo(0,0));
  await page.screenshot({path:testInfo.outputPath('payouts-desktop.png'),fullPage:true});
  await base.evaluate(node=>node.scrollIntoView({block:'center'}));
  await page.screenshot({path:testInfo.outputPath('manual-admin-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('.gateway-payout-recent thead')).toBeHidden();
  await noOverflow();await noEmDash();
  const within=async(boxes:Awaited<ReturnType<ReturnType<Page['locator']>['all']>>)=>{for(const box of boxes){
    const b=await box.boundingBox();expect(b!.x).toBeGreaterThanOrEqual(0);expect(b!.x+b!.width).toBeLessThanOrEqual(390);
  }};
  const addressesFit=async()=>expect(await page.locator('.full-address').evaluateAll(els=>els.every(el=>el.getBoundingClientRect().right<=innerWidth))).toBe(true);
  await within([...await recent.all(),...await page.locator('.network-payout').all()]);await addressesFit();
  const resumeBox=await halted.getByRole('button',{name:'Возобновить вывод',exact:true}).boundingBox(),haltBox=await halted.locator('.payout-halt').boundingBox();
  expect(resumeBox!.width).toBeGreaterThan(haltBox!.width-40);
  await page.screenshot({path:testInfo.outputPath('payouts-mobile.png'),fullPage:true});
  await base.evaluate(node=>node.scrollIntoView({block:'center'}));
  await page.screenshot({path:testInfo.outputPath('manual-admin-mobile.png')});
  await page.setViewportSize({width:1440,height:1000});
  // Payouts waiting for the owner: three approvals and the stuck transaction, each with player, amount, address, reason and the three checks.
  const decisions=page.locator('.decision[data-payout]'),decision=(n:number)=>page.locator(`.decision[data-payout="${id(n)}"]`);
  await openHome(page);
  await expect(page.locator('.decisions .section-head')).toContainText('7 заявок');await expect(decisions).toHaveCount(4);
  // One line says why it waits; what the checks found is one click below.
  await expect(decision(1).locator('.decision-more')).toBeHidden();await expect(decision(1).locator('.decision-why .badge')).toHaveText('Проверки пройдены');
  await decision(1).getByRole('button',{name:'Подробнее',exact:true}).click();await expect(decision(1).locator('.decision-more')).toBeVisible();await unfold(page);
  await expect(decision(1)).toContainText('Maria_Volkova');await expect(decision(1)).toContainText('player@admin-fixture.test');
  await expect(decision(1).locator('.payout-amount')).toContainText('120,00 USDC');await expect(decision(1).locator('.payout-amount')).toHaveText('120,00 USDC');await expect(decision(1).locator('.decision-sum')).toContainText('Вывод, Base Sepolia');await expect(decision(1).locator('.payout-facts')).toContainText('7a1b1c2d');
  await expect(decision(1).locator('.full-address')).toHaveText(address);
  await expect(decision(1)).toContainText('Каждый вывод требует одобрения владельца.');
  // Whether the player deposits from the very address of the payout.
  await expect(decision(1)).toContainText('Все пополнения игрока пришли с этого адреса: 300,00 USD.');
  await expect(decision(2).locator('.payout-facts dd>.warning')).toHaveText('С этого адреса пришло 11,00 из 311,00 USD пополнений.');
  await expect(decision(3).locator('.payout-facts dd>.warning')).toHaveText('Среди пополнений с известным отправителем этого адреса нет. Из всей суммы у 5,00 USD отправитель неизвестен.');
  await expect(decision(4)).not.toContainText('пополн');
  await expect(decision(1).locator('.payout-checks li')).toHaveText(['1. Чёрный список эмитента: чисто','2. Санкционный список: чисто','3. Оценка риска: пропущена (тестовая сеть)']);
  await expect(decision(1).locator('.payout-actions button')).toHaveText(['Одобрить','Отклонить']);
  await expect(decision(2).locator('.decision-why .badge').first()).toHaveText('Высокий риск адреса: 82 из 100');await expect(decision(2).locator('.decision-hint')).toHaveText('С этого адреса пришло 11,00 из 311,00 USD пополнений.');
  await expect(decision(2)).toContainText('Каждый вывод требует одобрения владельца, высокая оценка риска адреса.');
  await expect(decision(2).locator('.payout-checks li').nth(2)).toHaveText('3. Оценка риска: оценка 82, High');await expect(decision(2).locator('.payout-checks li').nth(2)).toHaveClass('warning');
  await expect(decision(3)).toContainText('В сети найден перевод на этот адрес на эту сумму, которого нет в базе.');
  await expect(decision(3)).toContainText(/Найден перевод на адрес: 0x035e…5e7d, блок 18\s234\s567\./);
  // The transfer is on the chain: approving or rejecting is refused by the service, so only «Отметить выплаченным» is offered, and why.
  await expect(decision(3).locator('.decision-why .badge')).toHaveText('Перевод уже в сети');await expect(decision(3)).toContainText('Деньги до игрока дошли. Проверь перевод и отметь вывод выплаченным.');
  await expect(decision(3)).not.toContainText('отклонение сначала проверит сеть');
  await expect(decision(3).locator('.payout-actions button')).toHaveText(['Отметить выплаченным']);
  await expect(decision(3).locator('.payout-actions button')).toHaveClass('primary');
  await expect(decision(4).locator('.decision-why .badge')).toHaveText('Больше часа не в блоке');
  await expect(decision(4)).toContainText('Отмена отправит пустую транзакцию с тем же номером. Деньги вернутся игроку, когда она станет окончательной.');
  await expect(decision(4).getByRole('button',{name:'Отменить вывод',exact:true})).toBeVisible();
  await expect(decision(4).getByRole('button',{name:'Одобрить',exact:true})).toHaveCount(0);
  await noOverflow();await noEmDash();await page.screenshot({path:testInfo.outputPath('decisions-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await noOverflow();await noEmDash();
  await within([...await decisions.all(),...await page.locator('.payout-actions button').all()]);await addressesFit();
  await page.screenshot({path:testInfo.outputPath('decisions-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});

  // What the row warns about is said again where the payout is approved; a payout that passed the checks says so.
  await decision(2).getByRole('button',{name:'Одобрить',exact:true}).click();
  await expect(modal.locator('.payout-checked')).toContainText('Высокий риск адреса: 82 из 100');await expect(modal.locator('.payout-checked .warning')).toContainText('С этого адреса пришло 11,00 из 311,00 USD');
  await modal.locator('.close').click();
  // Approve: the payout joins the queue of its network.
  await decision(1).getByRole('button',{name:'Одобрить',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Одобрить вывод'})).toBeVisible();
  await expect(modal.locator('.payout-modal-facts')).toContainText('Maria_Volkova');await expect(modal.locator('.payout-modal-facts')).toContainText('120,00 USDC, Base Sepolia');
  await expect(modal.locator('.payout-modal-facts')).toContainText(address);
  await expect(modal.getByLabel('Почему вывод можно отправить')).toHaveAttribute('required','');await expect(modal.getByLabel('Почему вывод можно отправить')).toHaveAttribute('minlength','5');
  await noEmDash();
  // Without the confirmation the route saves nothing: no action waits to be checked again, the reason stays editable.
  const approvals:any[]=[];page.on('request',request=>{if(request.url().endsWith('/api/admin/chain/payouts/approve'))approvals.push(request.postDataJSON());});
  await unconfirmed(page,'chain/payouts/approve');
  await modal.getByLabel('Почему вывод можно отправить').fill('Сумма сверена с историей пополнений');
  await modal.getByRole('button',{name:'Одобрить вывод',exact:true}).click();await dismiss(page);
  await expect(modal.locator('.form-error')).toContainText('Действие не подтверждено');
  expect(await saved()).toEqual([]);
  await expect(modal.getByLabel('Почему вывод можно отправить')).not.toHaveAttribute('readonly','');
  await expect(modal.getByRole('button',{name:'Одобрить вывод',exact:true})).toBeEnabled();
  await page.locator('#modal > .close').click();await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.getByRole('button',{name:'Проверить тем же номером'})).toHaveCount(0);
  await homeTab();await decision(1).getByRole('button',{name:'Одобрить',exact:true}).click();
  await confirm('Почему вывод можно отправить','Сумма сверена с историей пополнений игрока','Одобрить вывод');
  await expect(modal).not.toBeVisible();await expect(notice).toContainText('Вывод одобрен и встал в очередь сети. Действие сохранено в истории.');
  await expect(decision(1)).toHaveCount(0);await gatewayTab();await expect(recent.first().locator('.badge')).toHaveText('В очереди');await expect(recent.first()).toContainText('Одобрен владельцем');
  expect(approvals).toHaveLength(2);expect(approvals[1].id).not.toBe(approvals[0].id);
  // Reject after a lost answer: the same number is checked after a reload, and the money returns once.
  const sent:any[]=[];let lose=true;
  await page.route('**/api/admin/chain/payouts/reject',async route=>{
    sent.push(route.request().postDataJSON());
    const response=await route.fetch({url:apiUrl+'/api/admin/chain/payouts/reject'});
    if(lose&&response.status()===200){lose=false;await route.abort('failed');}else await route.fulfill({response});
  });
  const reason='Адрес связан с площадкой из списка риска';
  await homeTab();await decision(2).getByRole('button',{name:'Отклонить',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Отклонить вывод'})).toBeVisible();
  await expect(modal).toContainText('Сервис сначала проверит перевод у обоих провайдеров.');
  await expect(modal).toContainText('Деньги вернутся на доступный баланс игрока');
  await expect(modal).toContainText('сумма останется в резерве');
  await confirm('Причина отклонения',reason,'Отклонить вывод');
  await expect(modal.locator('.form-error')).toContainText('Ответ сервера не получен. Проверь соединение и повтори запрос. Повтори действие с этим же номером.');
  await expect(modal.getByLabel('Причина отклонения')).toHaveAttribute('readonly','');
  const original=await saved();expect(original).toHaveLength(1);expect(original[0]).toMatchObject({action:'chain-payout-reject',payoutId:id(2),reason});
  await page.locator('#modal > .close').click();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Отклонить вывод'})).toBeVisible();
  await expect(modal.getByLabel('Причина отклонения')).toHaveValue(reason);await expect(modal.getByLabel('Причина отклонения')).toHaveAttribute('readonly','');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(modal).not.toBeVisible();
  await expect(notice).toContainText('Это действие уже было выполнено с этим номером. Вывод отклонён, деньги вернулись игроку. Действие сохранено в истории.');
  expect(await saved()).toHaveLength(0);
  expect(sent).toHaveLength(2);expect(sent.every(body=>body.id===original[0].id&&body.payoutId===id(2)&&body.reason===reason)).toBe(true);
  await page.unroute('**/api/admin/chain/payouts/reject');
  await homeTab();await expect(decision(2)).toHaveCount(0);await expect(decision(3)).toHaveCount(1);
  await gatewayTab();await expect(recent.nth(1).locator('.badge')).toHaveText('Отклонён');await expect(recent.nth(1)).toContainText('Отклонён владельцем');
  // Mark paid: a hash without the transfer is refused as the payment service says; the found transfer is accepted.
  await homeTab();await decision(3).getByRole('button',{name:'Отметить выплаченным',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Отметить вывод выплаченным'})).toBeVisible();
  await expect(modal.getByLabel('Хеш транзакции')).toHaveValue(tx(3));
  await modal.getByLabel('Хеш транзакции').fill('0x'+'ab'.repeat(32));
  await confirm('Что проверено','Перевод виден в обозревателе блоков','Отметить выплаченным');
  await expect(modal).not.toBeVisible();await expect(notice).toContainText('В этой транзакции нет перевода из кошелька казино на адрес вывода ровно на сумму вывода.');
  expect(await saved()).toHaveLength(0);await expect(decision(3)).toHaveCount(1);
  await decision(3).getByRole('button',{name:'Отметить выплаченным',exact:true}).click();
  await expect(modal.getByLabel('Хеш транзакции')).toHaveValue(tx(3));
  await confirm('Что проверено','Перевод виден в обозревателе блоков','Отметить выплаченным');
  await expect(modal).not.toBeVisible();await expect(notice).toContainText('Вывод отмечен выплаченным. Действие сохранено в истории.');
  await expect(decision(3)).toHaveCount(0);
  await gatewayTab();const paid=recent.filter({hasText:'40,00 USDT'});await expect(paid.locator('.badge')).toHaveText('Выплачен');
  await expect(paid.locator('code').last()).toHaveAttribute('title',tx(3));await expect(paid.locator('.payout-how small')).toHaveText('Отмечен выплаченным владельцем');
  // Cancel the stuck payout: the button gives way to the time the cancel was asked.
  await homeTab();await decision(4).getByRole('button',{name:'Отменить вывод',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Отменить зависший вывод'})).toBeVisible();
  await confirm('Причина отмены','Транзакция третий час не в блоке','Отменить зависший вывод');
  await expect(modal).not.toBeVisible();await expect(notice).toContainText('Отмена запрошена. Деньги вернутся игроку, когда отмена станет окончательной.');
  await expect(decision(4).getByRole('button',{name:'Отменить вывод'})).toHaveCount(0);await expect(decision(4)).toContainText('Отмена запрошена');
  await gatewayTab();await expect(amoy.locator('.sweep-open')).toContainText('Отмена запрошена');
  // Resume the stopped network.
  await halted.getByRole('button',{name:'Возобновить вывод',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Возобновить вывод в сети Base Sepolia'})).toBeVisible();
  await expect(modal).toContainText('кошелёк казино отправил транзакцию не через платёжный сервис');
  await confirm('Что проверено','Это был тестовый перевод владельца, ключ не утёк','Возобновить вывод');
  await expect(modal).not.toBeVisible();await expect(notice).toContainText('Остановка вывода в сети снята. Действие сохранено в истории.');
  await expect(base.locator('.sweep-title .badge')).toHaveText('Открыт');await expect(halted.locator('.payout-halt')).toHaveCount(0);
  await expect(attention.filter({hasText:'Сеть Base Sepolia: вывод остановлен'})).toHaveCount(0);
  await expect(alerts).toContainText('Сеть Base Sepolia: вывод возобновлён владельцем.');
  await expect(alerts).toContainText('Что проверено: Это был тестовый перевод владельца, ключ не утёк');
  await noOverflow();await noEmDash();
  await openTab(page,'audit');
  const audit=page.locator('tbody');
  for(const label of ['Одобрение вывода','Отклонение вывода','Вывод отмечен выплаченным','Отмена зависшего вывода','Возобновление вывода'])await expect(audit).toContainText(label);
  await expect(audit).toContainText('Вывод '+id(2)+': '+reason);await expect(audit).toContainText('Вывод в сети base-sepolia: Это был тестовый перевод владельца, ключ не утёк');
  expect(errors).toEqual([]);
});

test('owner payout report edge cases: a stuck payout without the latest list, a stop with another block, gateway off, odd codes shown as text',async({page})=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const modal=page.locator('#modal'),now=Date.now(),hour=3600000,address='0x71c7656ec7ab88b098defb751b7401b5f6d8976f';
  const row=(n:number,rest:Record<string,unknown>)=>({id:`7a${n}b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4${n}`,network:'polygon-amoy',playerId:'00000000-0000-4000-8000-000000000001',
    playerName:'Игрок Тест',playerEmail:'p@example.test',token:'USDT',address,units:'60000000',state:'sending',approval:'auto',review:[],checks:{blacklist:'clean',sanctions:'clean',risk:'skipped'},
    txHash:null,endReason:null,createdAt:now-3*hour,endedAt:null,signed:true,evidence:null,cancelRequestedAt:null,...rest});
  let gatewayOn=true;
  // From the address of the payout, in all, sender not known, and what the owner reads.
  const senders=[['0','0','0','Пополнений переводом у игрока нет.'],['0','8000000','0','С этого адреса игрок не пополнял.'],
    ['0','8000000','8000000','Отправитель пополнений неизвестен, сверить адрес нельзя.'],
    ['3000000','8000000','1000000','С этого адреса пришло 3,00 из 8,00 USD пополнений. Из всей суммы у 1,00 USD отправитель неизвестен.']];
  // The report as a busy casino would send it: the stuck payout is far older than the latest fifty, which list none of it.
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:route.request().url().replace('http://127.0.0.1:5194',apiUrl)}),s=await response.json();
    s.enabled=gatewayOn;
    const stuck=row(4,{});
    for(const n of s.payouts.networks){
      if(n.id==='polygon-amoy')n.queue.inflight={id:stuck.id,nonce:18,attempts:3,txHash:null,signedAt:now-2*hour,seenBlock:null,cancelRequestedAt:null,payout:stuck};
      if(n.id==='base-sepolia'){n.stop={seq:4,reason:'foreign transaction at nonce 9',at:now-hour};n.block='sanctions';n.blockDetail='lists';}
      if(!gatewayOn){n.block=n.stop?n.block:'off';n.enabled=false;}
    }
    s.payouts.approvals=[row(5,{state:'approval',approval:null,review:['<b>new-code</b>'],units:'10000000'}),
      ...senders.map(([from,total,unknown],i)=>row(i?i+6:3,{state:'approval',approval:null,units:'10000000',token:'USDC',deposited:{from,total,unknown}}))];
    s.payouts.approvalTotal=1+senders.length;
    s.payouts.recent=[row(6,{state:'failed',endReason:'reverted',endedAt:now-hour}),row(7,{state:'<i>odd</i>',approval:null})];
    await route.fulfill({response,json:s});
  });
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await unfold(page);
  // The stuck payout gets its card and its cancel from the in-flight row alone.
  const stuck=page.locator('.decision[data-payout]').filter({hasText:'Больше часа не в блоке'});
  await expect(stuck).toHaveCount(1);await expect(stuck.locator('.payout-amount')).toContainText('60,00 USDT');await expect(stuck).toContainText('Игрок Тест');
  await stuck.getByRole('button',{name:'Отменить вывод',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Отменить зависший вывод'})).toBeVisible();
  await expect(modal.locator('.payout-modal-facts')).toContainText('60,00 USDT, Polygon Amoy');await expect(modal.locator('.payout-modal-facts')).toContainText(address);
  await page.locator('#modal > .close').click();
  const odd=page.locator('.decision[data-payout]').filter({hasText:'10,00 USDT'});
  await expect(odd).toContainText('<b>new-code</b>.');await expect(odd.locator('.payout-facts b')).toHaveCount(0);
  await expect(page.locator('.decision .payout-facts dd>.warning')).toHaveText(senders.map(s=>s[3]));
  await openNetworks(page);
  // A stop over another block: both are said, and resuming promises only what it does.
  const halted=page.locator('.network-card[data-network="base-sepolia"]');
  await expect(halted.locator('.payout-halt')).toContainText('Кроме остановки: Для основной сети нужны санкционные списки, которые обновляются сами: добавь блок sanctions в файл сетей и перезапусти платёжный сервис. После возобновления вывод останется выключенным, пока это не исправлено.');
  await halted.getByRole('button',{name:'Возобновить вывод',exact:true}).click();
  await expect(modal.locator('.action-explanation')).toContainText('Остановка снимется, но вывод в сети останется выключенным, пока не исправлено: Для основной сети нужны санкционные списки, которые обновляются сами: добавь блок sanctions');
  await expect(modal).not.toContainText('новые заявки снова принимаются');
  await page.locator('#modal > .close').click();
  // A reverted payout says why; codes the cabinet does not know are shown as text, never as markup.
  const recent=page.locator('.gateway-payout-recent tbody tr');
  await expect(recent.nth(0).locator('.badge')).toHaveText('Откатился');await expect(recent.nth(0).locator('.payout-how small')).toHaveText('Одобрен автоматически, перевод откатился в сети, деньги вернулись игроку');
  await expect(recent.nth(1).locator('.badge')).toHaveText('<i>odd</i>');await expect(recent.nth(1).locator('.badge i')).toHaveCount(0);
  // With the payment gateway off nothing is followed, not even a transfer already sent.
  gatewayOn=false;await page.reload({waitUntil:'domcontentloaded'});
  await openNetworks(page);
  const amoy=page.locator('.network-card').filter({hasText:'Polygon Amoy'}).locator('.network-payout');
  await expect(amoy.locator('.sweep-wait').first()).toContainText('Платёжный шлюз выключен: новые заявки не принимаются, переводы не отправляются, и даже уже отправленный перевод сервис не проверяет, пока шлюз не включён.');
  await expect(page.locator('#content')).not.toContainText('доводит до конца');
  await expect(page.locator('body')).not.toContainText('\u2014');
  expect(errors).toEqual([]);
});

test('owner sees the allowance of the own signing server: its line in the card, the wait of the network, the alert and attention at 1440 and 390',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const now=Date.now(),hour=3600000,address='0x'+'7'.repeat(40),daily={feeWei:'4900000000000000',maxFeeWei:'5000000000000000',transactions:42,maxTransactions:100};
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:route.request().url().replace('http://127.0.0.1:5194',apiUrl)}),s=await response.json(),n=s.payouts.networks.find((item:{id:string})=>item.id==='base-sepolia');
    Object.assign(n,{signer:'server',stop:null,block:null,blockDetail:null,wait:{reason:'signer-daily',since:now-hour},
      safe:{safe:'0x'+'5'.repeat(40),module:'0x'+'a'.repeat(40),sender:address,check:{status:'ok',cause:null,at:now,nextAt:now+hour},view:null}});
    s.payouts.signer={kind:'server',organizationId:null,probe:{at:now-hour,ok:true,chainId:null,organizationName:null,cause:null},outage:null,refused:null,daily:[{network:'base-sepolia',at:now-60000,...daily}]};
    s.alerts=[{id:900,day:'2026-12-18',network:'base-sepolia',key:'payout-signer-daily',code:'payout-signer-daily',params:{...daily,symbol:'ETH'},firstAt:now-hour,lastAt:now,repeats:4},...s.alerts];
    await route.fulfill({response,json:s});
  });
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openNetworks(page);
  const card=page.locator('.network-card').filter({hasText:'Base Sepolia'}).locator('.network-payout');
  await expect(card.locator('.badge').first()).toHaveText('Предел подписи');
  await expect(card.locator('.sweep-wait')).toContainText('Запасной сервер подписи исчерпал свой предел на 24 часа в этой сети.');
  const line=card.locator('li.warning').filter({hasText:'Подписи запасного сервера за 24 часа:'});
  await expect(line).toContainText('переводов 42 из 100, комиссии не больше 0,0049 ETH из 0,005 ETH (по ответу ');
  await expect(page.locator('#content')).toContainText('Сеть Base Sepolia: запасной сервер подписи исчерпал свой предел на 24 часа, выводы ждут.');
  await expect(page.locator('#content')).toContainText('Сравни число подписанных переводов с выводами казино за сутки.');
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await card.screenshot({path:testInfo.outputPath(`signer-daily-${width}.png`)});
  }
  await expect(page.locator('body')).not.toContainText('\u2014');
  expect(errors).toEqual([]);
});

test('owner sees Base closed by its switch as a choice, not a fault, and a module with a higher limit as a stop, at 1440 and 390',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const now=Date.now(),hour=3600000;let limits=false;
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:route.request().url().replace('http://127.0.0.1:5194',apiUrl)}),s=await response.json(),n=s.payouts.networks.find((item:{id:string})=>item.id==='base-sepolia');
    Object.assign(n,{signer:'turnkey',stop:null,block:limits?'safe':'mainnet',blockDetail:limits?'limits':null,wait:null,
      safe:{safe:'0x'+'5'.repeat(40),module:'0x'+'a'.repeat(40),sender:'0x'+'7'.repeat(40),check:{status:limits?'mismatch':'ok',cause:limits?'limits':null,at:now,nextAt:now+hour},view:null}});
    n.queue.inflight=null;
    await route.fulfill({response,json:s});
  });
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openNetworks(page);
  const card=page.locator('.network-card').filter({hasText:'Base Sepolia'}).locator('.network-payout'),content=page.locator('#content');
  await expect(card.locator('.badge').first()).toHaveText('Закрыт');await expect(card.locator('.badge').first()).toHaveClass(/\boff\b/);
  await expect(card.locator('.sweep-wait')).toContainText('Вывод в основной сети закрыт выключателем, заявки не принимаются. Safe и подпись уже проверяются.');
  await expect(card.locator('.sweep-wait')).toContainText('CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED=true');await expect(card.locator('.sweep-wait.failed')).toHaveCount(0);
  await expect(content).not.toContainText('Сеть Base Sepolia: вывод игрокам выключен');await expect(content).not.toContainText('Сеть Base Sepolia: вывод остановлен');
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await card.screenshot({path:testInfo.outputPath(`mainnet-closed-${width}.png`)});
  }
  limits=true;await page.reload({waitUntil:'domcontentloaded'});
  await openNetworks(page);
  await expect(card.locator('.sweep-wait.failed')).toContainText('Вывод остановлен: модуль выпускает за сутки больше, чем разрешено в настройках.');
  await expect(content).toContainText('Сеть Base Sepolia: вывод остановлен, модуль выпускает за сутки больше, чем разрешено в настройках.');
  await expect(page.locator('body')).not.toContainText('\u2014');
  expect(errors).toEqual([]);
});

test('owner sees the casino wallets above the withdrawals: enough, little, short and closed, the address to copy, at 1440 and 390',async({page,context},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:'http://127.0.0.1:5194'});
  const now=Date.now(),usd=(n:number)=>String(n*1e6);let broken=false;
  await page.route('**/api/admin/chain',async route=>{
    if(broken){await route.fulfill({status:503,json:{error:'Платёжный сервис не отвечает.'}});return;}
    const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),s=await response.json(),base=s.payouts.networks.find((n:{id:string})=>n.id==='base-sepolia');
    const wallet=(id:string,name:string,held:number,rest={})=>({...base,id,name,stop:null,block:null,wait:null,treasury:'0x'+String(held%9+1).repeat(40),
      balances:{tokens:[{token:'USDC',units:usd(held)}],gasWei:'50000000000000000',lowGasWei:'10000000000000000',checkedAt:now-60000},queue:{checking:0,approval:0,queued:0,queuedUnits:'0',inflight:null},
      limits:{...base.limits,minUnits:usd(50),maxUnits:usd(500),playerDailyUnits:usd(500),casinoDailyUnits:usd(2000),casinoUsedUnits:'0',casinoSentUnits:'0'},
      safe:{token:'USDC',safe:'0x'+'5'.repeat(40),module:'0x'+'a'.repeat(40),sender:'0x'+'7'.repeat(40),check:{status:'ok',cause:null,at:now,nextAt:null},view:{payer:null,paused:false,at:now,
        limits:{minimum:usd(50),maximum:usd(500),playerDay:usd(500),casinoDay:usd(2000),reserve:usd(100),withdrawals:1,singleBps:5000,playerBps:5000,casinoBps:5000},
        left:{maximum:usd(Math.min(500,held/2)),casinoDay:usd(Math.min(2000,held/2)),casinoLeft:usd(Math.min(2000,held/2)),surplus:usd(held-100)}}},...rest});
    s.payouts.networks=[wallet('base','Base',8000),wallet('polygon','Polygon',1200),wallet('arbitrum','Arbitrum',400,{queue:{checking:0,approval:1,queued:0,queuedUnits:'0',inflight:null}}),wallet('ethereum','Ethereum',900,{block:'mainnet'})];
    // Its own request: the tests before this one decide on those of the fixture.
    s.payouts.approvals=[{id:'7a9b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c49',network:'arbitrum',playerId:'11111111-2222-4333-8444-555555555555',token:'USDC',address:'0x71c7656ec7ab88b098defb751b7401b5f6d8976f',units:usd(300),
      state:'approval',approval:null,review:['manual'],checks:{blacklist:'clean',sanctions:'clean',risk:{score:3,level:'Low'},checkedAt:now},signed:false,evidence:null,txHash:null,createdAt:now-600000,endedAt:null,endReason:null,cancelRequestedAt:null}];s.payouts.approvalTotal=1;s.payouts.recent=[];
    await route.fulfill({response,json:s});
  });
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openTab(page,'withdrawals');
  const panel=page.locator('.wallets'),line=(id:string)=>panel.locator(`[data-wallet="${id}"]`),note=(id:string)=>panel.locator(`[data-wallet="${id}"] + .wallet-note`);
  await expect(panel.locator('h2')).toHaveText('Кошельки казино');await expect(panel.locator('.section-head')).toContainText(/Всего 10\s500,00 \$/);
  await expect(line('base').locator('.badge')).toHaveText('Хватает');await expect(note('base')).toHaveCount(0);
  await expect(line('polygon').locator('.badge')).toHaveText('Мало');await expect(note('polygon')).toContainText(/пополни кошелёк примерно на 467,00\. Или подними процент на сутки/);
  await expect(line('arbitrum').locator('.badge')).toHaveText('Не хватает');await expect(line('arbitrum')).toContainText('1 заявка');
  await expect(note('arbitrum')).toContainText('Игроки ждут 300,00, а выплатить сейчас можно 120,00.');
  await expect(line('ethereum').locator('.badge')).toHaveText('Выплаты закрыты');
  await expect(page.locator('#results table')).toBeVisible();
  for(const [width,height] of [[1440,1000],[768,1024],[390,844]]){
    await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`wallets-${width}.png`)});
  }
  // The help stays open while the list below is searched, and copies the address of its own network.
  await panel.locator('.wallets-help summary').click();
  await panel.getByRole('button',{name:'Скопировать адрес: Polygon, USDC на выплаты',exact:true}).click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('0x'+'4'.repeat(40));
  await panel.getByRole('button',{name:'Скопировать адрес: Polygon, ETH на комиссии',exact:true}).click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe('0x'+'7'.repeat(40));
  await panel.screenshot({path:testInfo.outputPath('wallets-help-390.png')});
  const again=page.waitForResponse('**/api/admin/chain');await page.locator('#search').fill('Maria');await again;
  await expect(panel.locator('.wallets-help')).toHaveAttribute('open','');
  await expect(page.locator('body')).not.toContainText('\u2014');
  await panel.getByRole('button',{name:'Открыть сеть'}).click();await expect(page.locator('.networks h2')).toHaveText('Сети');
  // Without the payment service the list of the operations still opens. Only this list has the panel.
  broken=true;await openTab(page,'withdrawals');await expect(panel).toContainText('Остатки не загрузились. Платёжный сервис не отвечает.');await expect(page.locator('#results table')).toBeVisible();
  await openTab(page,'deposits');await expect(page.locator('#results table')).toBeVisible();await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('owner decides on deposits the risk check holds: list, network line, attention, credit and freeze at 1440 and 390',async({page},testInfo)=>{
  test.setTimeout(150000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const modal=page.locator('#modal'),notice=page.locator('#notice');
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  const key=(n:number)=>'arbitrum-sepolia:0x'+(n.toString(16).padStart(2,'0')+'d3e1f0a9').repeat(6)+'d3e1:2';
  const sender=(n:number)=>'0x'+(n.toString(16).padStart(2,'0')+'7b0c5e1f').repeat(4);
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  const section=page.locator('.decisions'),cards=section.locator('.decision[data-deposit]'),card=(n:number)=>section.locator(`.decision[data-deposit="${key(n)}"]`);
  const others=page.locator('.gateway-deposit-checks'),other=(n:number)=>others.locator(`.deposit-check[data-deposit="${key(n)}"]`);
  // Only those waiting for the owner are on the first page; what the service still does with the others is under the networks.
  const badge=page.locator('nav [data-section="home"] .nav-count'),waiting=async()=>await badge.isVisible()?Number(await badge.innerText()):0,before=await waiting();
  await expect(cards).toHaveCount(3);await expect(card(1).locator('.decision-more')).toBeHidden();
  await expect(card(1)).toContainText('Maria_Volkova');await expect(card(1).locator('.decision-why .badge')).toHaveText('Отправитель под подозрением: 85 из 100');
  await expect(card(1).locator('.payout-amount')).toHaveText('30,00 USDC');await expect(card(1).locator('.decision-sum')).toContainText('Пополнение, Arbitrum Sepolia');
  await card(1).getByRole('button',{name:'Подробнее',exact:true}).click();await expect(card(1).locator('.decision-more')).toBeVisible();await unfold(page);
  await expect(card(1).locator('.payout-facts')).toContainText(/Найдено .+, ждёт с .+/);
  await expect(card(1).locator('.full-address')).toHaveText(sender(1));
  await expect(card(1).locator('.payout-facts')).toContainText('оценка 85, High');
  await expect(card(1).locator('.payout-facts')).toContainText('Оценка риска отправителя не ниже порога сети.');
  await expect(card(1).locator('.payout-actions button')).toHaveText(['Зачислить','Заморозить']);
  await expect(card(2).locator('.decision-why .badge')).toHaveText('Отправитель не проверен');
  await expect(card(2).locator('.payout-facts')).toContainText('не получена, попыток 8 (код http-500)');
  await expect(card(2).locator('.payout-facts')).toContainText('MistTrack не ответил за час.');await expect(card(2).locator('.payout-amount')).toContainText('12,50 USDT');
  await expect(card(2).locator('.payout-facts')).toContainText(/Перевод пришёл на старый адрес игрока, заменённый .+\./);
  await expect(card(1).locator('.payout-facts')).not.toContainText('старый адрес');
  // Found after its address was replaced: a transfer to the old address, which the frozen deposit keeps out of sweeps.
  await expect(card(6).locator('.payout-facts')).toContainText(/Перевод пришёл на старый адрес игрока, заменённый .+\./);
  await noOverflow();await noEmDash();
  await page.screenshot({path:testInfo.outputPath('deposit-checks-desktop.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await noOverflow();await noEmDash();
  const within=async(boxes:Awaited<ReturnType<ReturnType<Page['locator']>['all']>>)=>{for(const box of boxes){
    const b=await box.boundingBox();expect(b!.x).toBeGreaterThanOrEqual(0);expect(b!.x+b!.width).toBeLessThanOrEqual(390);
  }};
  const addressesFit=async()=>expect(await page.locator('.full-address').evaluateAll(els=>els.every(el=>el.getBoundingClientRect().right<=innerWidth))).toBe(true);
  await within([...await cards.all(),...await section.locator('.payout-actions button').all()]);await addressesFit();
  await page.screenshot({path:testInfo.outputPath('deposit-checks-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});

  await openNetworks(page);
  await expect(others.locator('h2')).toHaveText('Проверяются и заморожены (3)');await expect(others.locator('.deposit-check')).toHaveCount(3);await expect(others.locator('button:not(.player-link)')).toHaveCount(0);
  await expect(other(3).locator('.badge')).toHaveText('Проверяется');
  await expect(other(3).locator('.payout-facts')).toContainText('MistTrack проверяет отправителя. Без ответа за час пополнение перейдёт к тебе.');
  await expect(other(4).locator('.badge')).toHaveText('Заморожено');
  await expect(other(4)).toContainText(/Заморожено .+\. Пополнение не зачислится, адрес не собирается по этой монете\. Игрок получил новый адрес пополнения .+\./);
  // A credit the owner decided and the service still finishes is shown apart and asks for nothing.
  await expect(other(5).locator('.badge')).toHaveText('Зачисляется');
  await expect(other(5).locator('.payout-facts')).toContainText('Ты решил зачислить пополнение. Зачисление завершится на следующем шаге сервиса.');
  await expect(page.locator('.gateway-services')).toContainText(/Запросы к MistTrack за сутки: 4\s120 из 5\s000\./);
  const arbitrum=page.locator('.network-card').filter({hasText:'Arbitrum Sepolia'});
  await expect(arbitrum.locator('li.warning').filter({hasText:'Проверка отправителя'})).toContainText(
    'MistTrack, порог 71; проверяются 1, ждут решения 3 на 48,50 USD, зачисляются по твоему решению 1, заморожено 1, адресов без сбора 3');
  await expect(arbitrum.locator('li.warning').filter({hasText:'Зачислено, но не соберётся'})).toContainText(
    '52,00 USD на адресах с замороженными пополнениями: 1. Сбор их не возьмёт, казино покрывает эту сумму из своих денег. Учитывай её при сверке кошелька казино.');
  await expect(page.locator('.network-card').filter({hasText:'Base Sepolia'})).not.toContainText('Зачислено, но не соберётся');
  await expect(page.locator('.network-card').filter({hasText:'Polygon Amoy'})).toContainText('выключена (тестовая сеть); заморожено 1');
  // A freeze whose address holds no credited money: the line says there is nothing the sweep will not take.
  await expect(page.locator('.network-card').filter({hasText:'Polygon Amoy'}).locator('li').filter({hasText:'Зачислено, но не соберётся'}))
    .toHaveText('Зачислено, но не соберётся: нет денег, которые сбор не возьмёт.');
  await expect(page.locator('.gateway-alerts tbody')).toContainText('Сеть Arbitrum Sepolia: пополнение 30,00 USDC ждёт твоего решения.');
  await noOverflow();await noEmDash();
  await page.setViewportSize({width:390,height:844});await noOverflow();await noEmDash();await within(await others.locator('.deposit-check').all());await addressesFit();
  await page.setViewportSize({width:1440,height:1000});await openHome(page);

  // The freeze dialog of a transfer still on the player's current address: the money stays there with what is credited on it, which the
  // casino covers, and the player gets a new address on every network that showed it.
  await card(1).getByRole('button',{name:'Заморозить',exact:true}).click();
  await expect(modal.locator('.action-explanation')).toHaveText('Решение окончательное: пополнение не зачислится игроку, а деньги останутся на его адресе пополнения. '
    +'Адрес не будет собираться в кошелёк казино по этой монете. Уже зачислено игроку и не будет собрано: 15,00 USD, это покроет казино. '
    +'Игрок получит новый адрес пополнения во всех сетях, где касса показывала этот адрес, и касса будет показывать только новый. '
    +'Действие и его автор сохранятся в истории.');
  await modal.getByRole('button',{name:'Закрыть',exact:true}).click();await expect(modal).not.toBeVisible();
  // «Зачислить»: password and reason, the deposit goes the normal way and leaves the list.
  await card(1).getByRole('button',{name:'Зачислить',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Зачислить пополнение'})).toBeVisible();
  await expect(modal.locator('.payout-modal-facts')).toContainText('30,00 USDC, Arbitrum Sepolia');await expect(modal.locator('.payout-modal-facts')).toContainText(sender(1));
  await expect(modal.locator('.payout-modal-facts')).toContainText('85, High');
  await expect(modal).toContainText('сумма зачислится на баланс игрока, а если она меньше минимума, добавится к накоплению до минимума');
  await expect(modal).not.toContainText('покроет казино');
  await noEmDash();
  await modal.getByLabel('Почему пополнение можно зачислить').fill('Отправитель проверен в обозревателе');
  await modal.getByRole('button',{name:'Зачислить',exact:true}).click();
  await expect(notice).toContainText('Решение сохранено, пополнение пошло обычным путём. Действие сохранено в истории.');
  await expect(card(1)).toHaveCount(0);await expect(cards).toHaveCount(2);
  // «Заморозить»: final, the card stays as frozen.
  await card(2).getByRole('button',{name:'Заморозить',exact:true}).click();
  await expect(modal.getByRole('heading',{name:'Заморозить пополнение'})).toBeVisible();
  // A sweep had moved this transfer before it was found, and its address was replaced before: the money is in the casino wallet, no new address.
  await expect(modal.locator('.action-explanation')).toHaveText(new RegExp('^Решение окончательное: пополнение не зачислится игроку\\. Деньги этого перевода уже в кошельке '
    +'казино: сбор перенёс их туда раньше, чем перевод нашёлся\\. Сбор с адреса по этой монете продолжится\\. Этот адрес игрока уже заменён .+, новый адрес '
    +'из-за этой заморозки не выдаётся\\. Действие и его автор сохранятся в истории\\.$'));
  await expect(modal).not.toContainText(/останутся на его адресе|не будет собрано/);
  await modal.getByLabel('Причина заморозки').fill('Отправитель связан с санкционным адресом');
  await modal.getByRole('button',{name:'Заморозить',exact:true}).click();
  await expect(notice).toContainText('Пополнение заморожено. Действие сохранено в истории.');
  await expect(card(2)).toHaveCount(0);await openNetworks(page);await expect(other(2).locator('.badge')).toHaveText('Заморожено');
  await expect(other(2)).toContainText(/Заморожено .+\. Пополнение не зачислится\. Его деньги уже в кошельке казино: сбор перенёс их раньше, чем перевод нашёлся\. Адрес был заменён раньше, .+, после другой заморозки\./);
  await openHome(page);await expect(cards).toHaveCount(1);
  // A credit on the address the frozen deposit keeps out of sweeps: the sweep will not take this money either, the casino covers it.
  await card(6).getByRole('button',{name:'Зачислить',exact:true}).click();
  await expect(modal.locator('.action-explanation')).toHaveText('Пополнение пойдёт обычным путём: сумма зачислится на баланс игрока, а если она меньше минимума, '
    +'добавится к накоплению до минимума. Отменить зачисление нельзя. Адрес этого перевода не собирается по этой монете из-за замороженного пополнения, '
    +'поэтому сбор не возьмёт и эти 6,00 USDC: их покроет казино. Действие и его автор сохранятся в истории.');
  await modal.getByLabel('Почему пополнение можно зачислить').fill('Отправитель проверен в обозревателе');
  await modal.getByRole('button',{name:'Зачислить',exact:true}).click();
  await expect(notice).toContainText('Решение сохранено, пополнение пошло обычным путём. Действие сохранено в истории.');
  await expect(card(6)).toHaveCount(0);
  await expect(cards).toHaveCount(0);await expect.poll(waiting).toBe(before-3);
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('royal-finance-action:')))).toEqual([]);
  expect(errors).toEqual([]);
});

test('owner changes the limits of the cashier: a wrong number is refused before sending, a lost answer is checked with the same number, history at 1440 and 390',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const modal=page.locator('#modal'),now=page.locator('.limits-now');
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')).map(([,value])=>JSON.parse(value)));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openTab(page,'limits');
  await expect(now).toBeVisible();await expect(page.locator('#search')).toHaveCount(0);
  // Four limits the owner changes with a press on the number, and the ceiling of all players that only the Safe changes.
  await expect(now.locator('tbody tr')).toHaveCount(5);await expect(now.locator('.limit-value')).toHaveCount(7);
  const cell=(title:string)=>page.getByRole('button',{name:'Изменить: '+title}),day=cell('Игрок за 24 часа, Base Sepolia');
  await expect(day).toHaveText('500,00');
  const total=page.locator('.limits-total td.number');await expect(total).toHaveCount(2);await expect(page.locator('.limits-total button')).toHaveCount(0);
  await expect(total.nth(0)).toContainText(/2\s000,00/);await expect(total.nth(1)).toContainText('Лимит Safe ещё не прочитан');
  await expect(page.locator('.limits-how p').first()).toBeHidden();await page.getByText('Как поднять потолок').click();
  await expect(page.locator('.limits-how')).toContainText('он включится через 24 часа');
  await expect(page.locator('.limits-history')).toHaveCount(0);
  const sent:any[]=[];let lose=true;
  await page.route('**/api/admin/chain/limits',async route=>{
    sent.push(route.request().postDataJSON());
    const response=await route.fetch({url:apiUrl+'/api/admin/chain/limits'});
    if(lose){lose=false;await route.abort('failed');}else await route.fulfill({response});
  });
  const submit=modal.getByRole('button',{name:'Изменить лимит',exact:true}),error=modal.locator('.form-error');
  // The Safe of Polygon Amoy was not read yet: a raise waits, nothing is sent.
  await page.getByRole('button',{name:'Изменить: Игрок за 24 часа, Polygon Amoy'}).click();
  await modal.getByLabel('Новая сумма, USD').fill('600');await submit.click();
  await expect(error).toHaveText('Лимиты Safe ещё не прочитаны. Повтори через минуту.');
  await page.locator('#modal > .close').click();
  await page.getByRole('button',{name:'Изменить: Игрок за 24 часа, Base Sepolia'}).click();
  await expect(modal).toContainText(/Можно от 10,00 до 1\s500,00 USD\./);await expect(modal).toContainText('Сумма уже принятых заявок не меняется.');
  await modal.getByLabel('Новая сумма, USD').fill('5000');await submit.click();
  await expect(error).toContainText(/Больше 1\s500,00 USD не пропустит Safe/);
  await modal.getByLabel('Новая сумма, USD').fill('500');await submit.click();await expect(error).toContainText('Сейчас и так 500,00 USD');
  expect(sent).toHaveLength(0);expect(await saved()).toHaveLength(0);
  await page.screenshot({path:testInfo.outputPath('limit-modal.png')});
  await modal.getByLabel('Новая сумма, USD').fill('800,50');await modal.getByLabel('Комментарий, если нужен').fill('Турнир выходного дня');await submit.click();
  await expect(error).toContainText('же номером');
  await page.locator('#modal > .close').click();await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(modal.getByLabel('Новая сумма, USD')).toHaveValue('800,50');await expect(modal.getByLabel('Новая сумма, USD')).toHaveAttribute('readonly','');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(modal).not.toBeVisible();await expect(page.locator('#notice')).toContainText('Игрок за 24 часа (Base Sepolia): 500,00 → 800,50 USD. Касса уже работает по новому числу.');
  expect(sent).toHaveLength(2);expect(sent[1].id).toBe(sent[0].id);expect(sent[1]).toMatchObject({name:'player-day',network:'base-sepolia',fromUnits:'500000000',units:'800500000'});
  expect(await saved()).toHaveLength(0);
  await openTab(page,'limits');
  await expect(day).toHaveText('800,50');
  // The share of all players: the page tells what it is in dollars now, the dialog speaks percent, the Safe is its ceiling.
  const share=cell('Все игроки за 24 часа, Base Sepolia');await expect(share).toHaveText('30 %');
  await expect(now.locator('td').filter({has:share})).toContainText('Сейчас это 756,15 USD');
  await share.click();await expect(modal).toContainText('Можно от 1 до 50 %.');
  await modal.getByLabel('Новый процент').fill('60');await submit.click();await expect(error).toContainText('Больше 50 % не пропустит Safe');
  await page.screenshot({path:testInfo.outputPath('share-modal.png')});
  await modal.getByLabel('Новый процент').fill('25');await submit.click();
  await expect(modal).not.toBeVisible();await expect(page.locator('#notice')).toContainText('Все игроки за 24 часа (Base Sepolia): 30 → 25 %. Касса уже работает по новому числу.');
  expect(sent[2]).toMatchObject({name:'casino-share',network:'base-sepolia',fromUnits:'30000000',units:'25000000'});await expect(share).toHaveText('25 %');
  // A raised smallest deposit still credits by the old number for a day, and the page says so.
  await page.getByRole('button',{name:'Изменить: Наименьшее пополнение'}).click();
  await modal.getByLabel('Новая сумма, USD').fill('10');await submit.click();
  await expect(modal).not.toBeVisible();
  await expect(now.locator('tbody tr').filter({hasText:'Наименьшее пополнение'})).toContainText(/От 5,00 до \d/);
  await page.locator('.limits-history summary').click();const history=page.locator('.limits-history tbody tr');await expect(history).toHaveCount(3);await expect(history.nth(1)).toContainText('25 %');
  await expect(history.nth(2)).toContainText('Orion');await expect(history.nth(2)).toContainText('Турнир выходного дня');await expect(history.nth(0).locator('td').last()).toHaveText('нет');
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});await noOverflow();
    // The number and its button are on the screen at both widths, without scrolling the table sideways.
    for(const part of [day,total.first().locator('.limit-fixed')]){
      const box=(await part.boundingBox())!;expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width);
    }
    await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:testInfo.outputPath(`limits-${width}.png`)});
    await page.locator('.limits-total').scrollIntoViewIfNeeded();await page.screenshot({path:testInfo.outputPath(`limits-${width}-end.png`)});
  }
  await expect(page.locator('body')).not.toContainText('\u2014');
  await page.setViewportSize({width:1440,height:1000});
  await openTab(page,'audit');
  await expect(page.locator('tbody')).toContainText('Изменение лимита кассы');await expect(page.locator('tbody')).toContainText('Игрок за 24 часа (base-sepolia): 500,00 → 800,50 USD. Турнир выходного дня');
  expect(errors).toEqual([]);
});
test('owner sees the money players hold in the games: the figures of the first page and of the bank only when such games are on, at 1440 and 390',async({page},testInfo)=>{
  let on=false,counted=false;
  await page.route('**/api/admin/report',async route=>{
    const response=await route.fetch({url:apiUrl+'/api/admin/report'}),report=await response.json();
    if(on)Object.assign(report.balances,{players:'24620000',reserved:'6000000',games:'14620000',gamesResult:'-380000',waiting:'9000000'});if(on&&counted)Object.assign(report,{cashPlay:true,totals:{...report.totals,ggr:'-1250000'}});
    await route.fulfill({response,json:report});
  });
  // The test server of the cabinet has no bank of its own.
  const state={bankUnits:1000000,shareBps:2000,updatedAt:0,updatedBy:null,reason:'Начальные настройки',todayNetUnits:0,effectiveBankUnits:1000000,brakeLevel:0,payoutCapUnits:200000,dayStartedAt:0};
  await page.route('**/api/admin/risk',route=>route.fulfill({json:{state,games:[],events:[],...(on?{cash:{...state,todayNetUnits:-350000,brakeLevel:1,payoutCapUnits:100000}}:{})}}));
  await page.setViewportSize({width:1440,height:1000});await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта').fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  const figure=(name:string)=>page.locator('.metrics .metric').filter({hasText:name}),content=page.locator('#content');
  await expect(figure('Из них у игроков')).toBeVisible();await expect(figure('Все деньги казино')).not.toContainText('подтверждает сеть');await expect(figure('Казино заработало')).toContainText('за сегодня');
  await openTab(page,'games');await expect(page.locator('.bank')).toBeVisible();await page.locator('.bank-more summary').click();
  await expect(content).toContainText('Казино сегодня, с 00:00 по Москве');await expect(content).not.toContainText('деньги кассы');await expect(page.locator('.bank-now')).toContainText('Не сработала');
  await openHome(page);on=true;await page.reload({waitUntil:'domcontentloaded'});
  // What the players hold is their balances with the games in them, and their withdrawals on the way.
  await expect(figure('Из них у игроков').locator('strong')).toHaveText('30,62');await expect(figure('Все деньги казино')).toContainText('ещё 9,00 подтверждает сеть');
  // A game server that cannot count these games by period gives an honest figure for all time only.
  await expect(figure('Казино заработало')).toContainText('за всё время');
  counted=true;await page.reload({waitUntil:'domcontentloaded'});
  await expect(figure('Казино заработало').locator('strong')).toHaveText(/^[-−]1,25$/);await expect(figure('Казино заработало')).toContainText('за сегодня');
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`cash-games-${width}.png`)});
  }
  await page.setViewportSize({width:1440,height:1000});await openTab(page,'games');
  // The protection of the games on real money is in sight, the numbers of both balances one click below.
  await expect(page.locator('.bank-now')).toContainText('Сработала, ступень 1');await expect(page.locator('.bank-now')).toContainText(/Самый большой выигрыш за раунд\s*1\s000,00/);
  await page.locator('.bank-more summary').click();
  const line=(name:string)=>page.locator('.bank-more dl > div').filter({hasText:name}).locator('dd');
  await expect(line('Игры на деньги кассы: казино сегодня')).toHaveText(/[-−]\$3\s500,00/);
  await expect(line('Игры на деньги кассы: самый большой выигрыш')).toHaveText(/1\s000,00/);
  await expect(content).toContainText('Защита сработала, ступень 1');
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`games-${width}.png`)});
  }
});
test('owner debits a player by hand, also the part in the games: what can be taken, a refusal, an answer that did not arrive, at 1440 and 390',async({page},testInfo)=>{
  const wallet={available:'24620000',reserved:'6000000',games:'14620000'} as {available:string;reserved:string;games?:string};
  let playerId='',house:string|null='1250500000',waiting:string|undefined,answer={status:200,json:{ok:true} as Record<string,unknown>};const sent:any[]=[];
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),status=await response.json();playerId=status.reviews.find((r:any)=>r.playerName==='Maria_Volkova').playerId;
    await route.fulfill({response,json:status});
  });
  await page.route('**/api/admin/report',async route=>{
    const response=await route.fetch({url:apiUrl+'/api/admin/report'}),report=await response.json();
    if(playerId){report.wallets[playerId]=wallet;report.balances={...report.balances,house,...(waiting?{waiting}:{}),...(house===null?{note:'Остаток кошелька казино сейчас не подтверждён: сеть не отвечает.'}:{})};}
    await route.fulfill({response,json:report});
  });
  await page.route('**/api/admin/actions',async route=>{sent.push(route.request().postDataJSON());
    await route.fulfill(answer.status===409?{status:409,json:{...answer.json,rejectedCommandId:sent.at(-1).id}}:answer);});
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта').fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  const modal=page.locator('#modal'),amount=modal.getByLabel('Сумма, USDT'),help=modal.locator('.debit-help'),profile=page.locator('#profile');
  const shot=async(name:string)=>{for(const [width,height] of [[390,844],[1440,1000]]){await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath(`${name}-${width}.png`)});}};
  const open=async()=>{
    if(await modal.isVisible())await modal.locator('.close').click();if(await profile.isVisible())await profile.locator('#close-profile').click();
    await openTab(page,'players');await openNetworks(page);
    await page.locator('#content [data-player]').filter({hasText:'Maria_Volkova'}).first().click();await page.getByRole('button',{name:'Изменить баланс'}).click();};
  const confirm=async()=>{await modal.locator('button.primary').click();};
  await open();
  // A credit says what the casino can give, a debit what there is, where it is, and what a withdrawal holds.
  const gives=modal.locator('.credit-help');await expect(gives).toHaveText('Можно начислить до 1 250,50 USDT: это свободный резерв казино.');await shot('credit');
  await expect(profile.locator('.profile-more')).toContainText(/Сейчас в играх\s*14,62/);
  await expect(modal.getByLabel('Направление')).toHaveValue('credit');await expect(help).toBeHidden();await expect(amount).toHaveValue('');
  await modal.getByLabel('Направление').selectOption('debit');await expect(help).toBeVisible();await expect(gives).toBeHidden();
  await expect(help).toContainText('Можно списать до 24,62 USDT, из них в играх 14,62 USDT. Ещё 6,00 USDT в заявках на вывод: сначала отклони неотправленную заявку.');
  await help.getByRole('button',{name:'Списать всё доступное'}).click();await expect(amount).toHaveValue('24,62');
  expect(await page.locator('body').innerText()).not.toContain('\u2014');await shot('debit');
  // The player has played meanwhile and the server refuses: the words reach the owner, nothing stays open.
  answer={status:409,json:{error:'Недостаточно денег для списания: у игрока доступно 20,00 USDT.'}};
  await modal.getByLabel('Причина').fill('Проверка списания');await confirm();
  await expect(page.locator('#notice')).toHaveText('Недостаточно денег для списания: у игрока доступно 20,00 USDT.');await expect(modal).not.toBeVisible();
  // No answer: the action stays saved, its sums stay as sent, and it is checked with the same number, also after a reload.
  answer={status:503,json:{error:'Касса не ответила. Проверь статус чуть позже.'}};
  house='0';await open();await expect(gives).toHaveText('Начислить сейчас нечего: всё, что есть у казино, уже принадлежит игрокам. Сначала пополни кошелёк казино.');
  waiting='7000000';await open();await expect(gives).toHaveText('Начислить сейчас нечего: всё, что есть у казино, уже принадлежит игрокам. Ещё 7,00 USDT пополнений ждут подтверждения сети, повтори позже.');
  house=null;await open();await expect(gives).toHaveText('Сколько можно начислить, сейчас не видно. Остаток кошелька казино сейчас не подтверждён: сеть не отвечает.');
  await modal.getByLabel('Направление').selectOption('debit');await amount.fill('9,5');await modal.getByLabel('Причина').fill('Проверка списания');await confirm();
  await expect(modal.locator('.form-error')).toHaveText('Касса не ответила. Проверь статус чуть позже. Повтори действие с этим же номером.');
  await expect(modal.locator('button.primary')).toHaveText('Повторить то же действие');await expect(modal.locator('button.primary')).toBeEnabled();await expect(amount).toHaveAttribute('readonly','');
  await help.getByRole('button',{name:'Списать всё доступное'}).click();await expect(amount).toHaveValue('9,5');
  await page.reload({waitUntil:'domcontentloaded'});await page.locator('#resume-action').click();await expect(amount).toHaveValue('9,50');
  answer={status:200,json:{ok:true}};await confirm();await expect(modal).not.toBeVisible();await expect(page.locator('#notice')).toHaveText('Действие выполнено и сохранено в истории.');
  expect(sent[2].id).toBe(sent[1].id);expect(sent.map(({id,...op})=>op)).toEqual(['-24620000','-9500000','-9500000'].map(deltaUnits=>({source:'payments',action:'adjust',playerId,deltaUnits,reason:'Проверка списания'})));
  // More than a thousand has no spaces in the field.
  wallet.available='1234567890';wallet.reserved='0';delete wallet.games;await open();
  await expect(profile.locator('.profile-more')).not.toContainText('в играх');await modal.getByLabel('Направление').selectOption('debit');
  await expect(help).toContainText(/Можно списать до 1\s234,56789 USDT\. Если игрок/);await help.getByRole('button',{name:'Списать всё доступное'}).click();await expect(amount).toHaveValue('1234,56789');
});
test('owner writes off a deposit that disappeared in one action: the calculation, the choice, a lost answer, a refusal and a close without a debit, at 1440 and 390',async({page},testInfo)=>{
  const tx='0x'+'5e1d9c07'.repeat(8),at=Date.now(),key=(n:string)=>`base-sepolia:${tx}:${n}`;let playerId='',closed=false;
  const sum=(takeUnits:string,leftUnits:string,cancel:[string,string][]=[])=>({takeUnits,leftUnits,cancel:cancel.map(([id,units])=>({id,units,createdAt:at}))});
  const plan=(units:string,rest:Record<string,unknown>)=>({token:'USDC',units,ownUnits:'0',gamesUnits:'0',inPayoutsUnits:'0',signedUnits:'0',otherUnits:'0',choice:false,...rest});
  const plans:Record<string,unknown>={
    // 25 arrived, 75 were won on it, all of it waits in a withdrawal.
    [key('1')]:plan('25000000',{resultUnits:'75000000',totalUnits:'100000000',inPayoutsUnits:'100000000',all:sum('100000000','0',[['a','100000000']]),deposit:sum('25000000','75000000',[['a','100000000']])}),
    // Own hundred and 50 won: nobody can tell what was won with which money.
    [key('2')]:plan('25000000',{resultUnits:'50000000',ownUnits:'100000000',totalUnits:'195000000',gamesUnits:'175000000',inPayoutsUnits:'20000000',otherUnits:'20000000',signedUnits:'7000000',choice:true,
      all:sum('75000000','120000000'),deposit:sum('25000000','170000000')}),
    // Played away.
    [key('5')]:plan('9500000',{resultUnits:'-9500000',totalUnits:'0',all:sum('0','0'),deposit:sum('0','0')})};
  let answer={status:200,json:{ok:true} as Record<string,unknown>},returnedAt:number|null|undefined;const sent:any[]=[],asked:any[]=[],resolved:any[]=[],back:any[]=[];
  await page.route('**/api/admin/chain/deposits/return',async route=>{back.push(route.request().postDataJSON());
    await route.fulfill(answer.status===409?{status:409,json:{...answer.json,rejectedCommandId:back.at(-1).id}}:answer);});
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),status=await response.json();
    const row=status.reviews.find((r:any)=>r.playerName==='Maria_Volkova');playerId=row.playerId;
    const lost=(id:string,units:string,rest={})=>({id:key(id),network:'base-sepolia',playerId,playerName:row.playerName,playerEmail:row.playerEmail,token:'USDC',units,txHash:tx,block:950,
      state:'rolled_back',cause:'rollback',deposit:'credited',createdAt:at-60000,rolledBackAt:at,resolvedAt:null,resolveReason:null,takenUnits:null,...rest});
    const done=(takenUnits:string|null,resolveReason:string)=>({state:'resolved',resolvedAt:at,takenUnits,resolveReason});
    await route.fulfill({response,json:{...status,rollbackTotal:4,rollbacks:[lost('1','25000000',closed?{...done('100000000','Перевода нет'),returnedAt}:{}),lost('2','25000000'),lost('3','500000',{deposit:'review'}),
      lost('4','1000000',done(null,'Перевод дошёл')),lost('5','9500000')]}});
  });
  await page.route('**/api/admin/chain/deposits/writeoff-plan',async route=>{const body=route.request().postDataJSON();asked.push(body);
    await route.fulfill(plans[body.depositId]?{json:{depositId:body.depositId,playerId:body.playerId,...plans[body.depositId] as object}}:{status:409,json:{error:'Разбор этого пополнения уже завершён. Обнови список.'}});});
  await page.route('**/api/admin/chain/deposits/writeoff',async route=>{sent.push(route.request().postDataJSON());
    await route.fulfill(answer.status===409?{status:409,json:{...answer.json,rejectedCommandId:sent.at(-1).id}}:answer);});
  await page.route('**/api/admin/chain/deposits/resolve',async route=>{resolved.push(route.request().postDataJSON());await route.fulfill({json:{ok:true}});});
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта').fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  // Those waiting for the owner are on the first page, the closed ones under the networks.
  const list=page.locator('.decisions'),card=(n:number)=>page.locator(`[data-rollback$=":${n}"]`),modal=page.locator('#modal'),submit=modal.locator('button.primary'),notice=page.locator('#notice');
  const line=(name:string)=>modal.locator('.writeoff-sums > div').filter({hasText:name}).locator('dd'),reason=modal.getByLabel('Что проверено');
  const shot=async(name:string)=>{for(const [width,height] of [[390,844],[1440,1000]]){await page.setViewportSize({width,height});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath(`${name}-${width}.png`)});}};
  const confirm=async(text?:string)=>{if(text)await reason.fill(text);await submit.click();};
  await expect(list.locator('[data-rollback]')).toHaveCount(4);await unfold(page);
  await expect(card(1).locator('.payout-actions button')).toHaveText(['Списать и закрыть','Закрыть без списания']);
  await expect(card(3).locator('.payout-actions button')).toHaveText(['Разбор завершён']);
  await openNetworks(page);await expect(page.locator('.gateway-rollbacks h2')).toHaveText('Разобранные пополнения (1)');await expect(card(4).locator('.payout-actions')).toHaveCount(0);
  await expect(card(4)).toContainText('Разбор завершён без списания.');await expect(card(4)).not.toContainText('Списано с игрока');await openHome(page);
  // The winnings wait in a withdrawal: everything is said before the password, and there is nothing to choose.
  await card(1).getByRole('button',{name:'Списать и закрыть'}).click();await expect(modal.locator('h2')).toHaveText('Списать пропавшее пополнение');
  expect(asked).toEqual([{depositId:key('1'),playerId}]);
  await expect(line('Пропавшее пополнение')).toHaveText('25,00');await expect(line('Выиграно в играх после него')).toHaveText('75,00');
  await expect(line('Сейчас у игрока')).toHaveText('100,00в заявках на вывод 100,00');await expect(line('Свои деньги игрока')).toContainText('0,00');
  await expect(modal.locator('.writeoff-total')).toHaveText('Спишется 100,00 USD, у игрока останется 0,00 USD. Заявка на вывод 100,00 USD отменится.');
  await expect(modal.locator('.writeoff-choice')).toHaveCount(0);await expect(modal.locator('.writeoff-sums')).not.toContainText('Уже отправлено');
  await expect(modal).not.toContainText('\u2014');await shot('writeoff');
  // No answer: saved with its calculation, nothing else opens, and after a reload the same number goes again.
  answer={status:503,json:{error:'Касса не ответила. Проверь статус чуть позже.'}};await confirm('Перевода нет в обозревателе');
  await expect(modal.locator('.form-error')).toHaveText('Касса не ответила. Проверь статус чуть позже. Повтори действие с этим же номером.');
  await expect(submit).toHaveText('Повторить то же действие');await expect(submit).toBeEnabled();await expect(reason).toHaveAttribute('readonly','');
  await modal.locator('.close').click();await card(2).getByRole('button',{name:'Списать и закрыть'}).click();await expect(notice.last()).toContainText('Сначала проверь действие');await expect(modal).not.toBeVisible();
  expect(asked.length).toBe(1);await page.reload({waitUntil:'domcontentloaded'});await page.locator('#resume-action').click();
  await expect(reason).toHaveValue('Перевода нет в обозревателе');await expect(modal.locator('.writeoff-total')).toContainText('Спишется 100,00 USD');
  answer={status:200,json:{ok:true,result:{takenUnits:'100000000',replayed:false}}};closed=true;await confirm();
  await expect(notice).toHaveText('Списано 100,00 USD, разбор завершён. Действие сохранено в истории.');await expect(modal).not.toBeVisible();
  expect(sent[1]).toEqual({...sent[0]});expect(sent[0]).toEqual({id:sent[0].id,depositId:key('1'),playerId,mode:'all',reason:'Перевода нет в обозревателе'});
  await openNetworks(page);await expect(card(1)).toContainText('Пополнение списано, разбор завершён.');await expect(card(1)).toContainText('Списано с игрока');await expect(card(1)).toContainText('100,00 USD');
  // Own money and winnings: the owner chooses, and nothing is chosen for them.
  await openHome(page);await card(2).getByRole('button',{name:'Списать и закрыть'}).click();const options=modal.locator('.writeoff-option');
  await expect(options).toHaveText(['Пополнение и весь выигрыш после негоСпишется 75,00 USD, у игрока останется 120,00 USD.','Только пополнение, выигрыш оставитьСпишется 25,00 USD, у игрока останется 170,00 USD.']);
  await expect(line('Свои деньги игрока')).toContainText('100,00');await expect(line('Другие пополнения без подтверждения сети')).toHaveText('20,00');await expect(line('Уже отправлено игроку')).toContainText('7,00');
  await expect(line('Сейчас у игрока')).toContainText('в играх 175,00, в заявках на вывод 20,00');await expect(modal.locator('input:checked')).toHaveCount(0);await shot('writeoff-choice');
  await confirm('Перевода нет в обозревателе');expect(sent.length).toBe(2);await expect(modal).toBeVisible();
  // A refusal with the number used up: nothing was taken, the words reach the owner and the next try is a new action.
  await options.nth(1).click();answer={status:409,json:{error:'У игрока не закончен раунд в игре: выигрыш с него пришёл бы уже после списания.'}};await submit.click();
  await expect(notice).toHaveText('У игрока не закончен раунд в игре: выигрыш с него пришёл бы уже после списания.');await expect(modal).not.toBeVisible();expect(sent[2].mode).toBe('deposit');
  answer={status:200,json:{ok:true,replayed:true}};await card(2).getByRole('button',{name:'Списать и закрыть'}).click();await options.nth(0).click();await confirm('Перевода нет в обозревателе');
  await expect(notice).toHaveText('Это действие уже было выполнено с этим номером. Пополнение списано, разбор завершён. Действие сохранено в истории.');expect(sent[3].mode).toBe('all');expect(sent[3].id).not.toBe(sent[2].id);
  // Nothing is left: the review still closes with the same button.
  await card(5).getByRole('button',{name:'Списать и закрыть'}).click();await expect(line('Проиграно в играх после него')).toHaveText('9,50');
  await expect(modal.locator('.writeoff-total')).toHaveText('Списывать нечего: этих денег у игрока уже нет. Разбор закроется, и его выводы больше не будут ждать.');
  answer={status:200,json:{ok:true,result:{takenUnits:'0',replayed:false}}};await confirm('Перевода нет в обозревателе');await expect(notice).toHaveText('Списывать было нечего, разбор завершён. Действие сохранено в истории.');
  // The calculation is refused: no form opens.
  delete plans[key('5')];await card(5).getByRole('button',{name:'Списать и закрыть'}).click();await expect(notice).toContainText('уже завершён');await expect(modal).not.toBeVisible();
  // The money did arrive: closed without a debit, and the words depend on whether the player has it.
  await card(2).getByRole('button',{name:'Закрыть без списания'}).click();await expect(modal.locator('.action-explanation')).toContainText('только если деньги всё-таки дошли');
  await confirm('Перевод есть в обозревателе');await expect.poll(()=>resolved.length).toBe(1);expect(resolved[0]).toMatchObject({depositId:key('2'),playerId,reason:'Перевод есть в обозревателе'});
  await card(3).getByRole('button',{name:'Разбор завершён'}).click();await expect(modal.locator('.action-explanation')).toContainText('Игроку это пополнение не зачислено, списывать нечего');
  // The transfer did arrive after the write-off: exactly the debited sum goes back, once. A service that cannot tell offers nothing.
  const reload=()=>openNetworks(page);
  await page.locator('#modal').evaluate(el=>(el as HTMLDialogElement).close());await reload();await expect(card(1)).toContainText('Списано с игрока');await expect(card(1).locator('.payout-actions')).toHaveCount(0);
  returnedAt=null;await reload();await expect(card(1).locator('.payout-actions button')).toHaveText(['Вернуть игроку']);await expect(card(4).locator('.payout-actions')).toHaveCount(0);
  const why=modal.getByLabel('Почему деньги возвращаются');await card(1).getByRole('button',{name:'Вернуть игроку'}).click();await expect(modal.locator('h2')).toHaveText('Вернуть списанное пополнение');
  await expect(modal.locator('dl > div').filter({hasText:'Вернётся игроку'}).locator('dd')).toHaveText('100,00 USD');await expect(modal.locator('.action-explanation')).toContainText('Отменённые заявки на вывод не восстановятся');
  await expect(modal).not.toContainText('\u2014');await shot('return');
  answer={status:409,json:{error:'Свободного резерва недостаточно для начисления: у казино свободно 12,00 USDT.'}};await why.fill('Перевод пришёл');await confirm();
  await expect(notice).toHaveText('Свободного резерва недостаточно для начисления: у казино свободно 12,00 USDT.');await expect(modal).not.toBeVisible();
  answer={status:503,json:{error:'Касса не ответила. Проверь статус чуть позже.'}};await card(1).getByRole('button',{name:'Вернуть игроку'}).click();await why.fill('Перевод пришёл');await confirm();
  await expect(submit).toHaveText('Повторить то же действие');await page.reload({waitUntil:'domcontentloaded'});await page.locator('#resume-action').click();await expect(why).toHaveValue('Перевод пришёл');
  await expect(modal.locator('dl > div').filter({hasText:'Вернётся игроку'}).locator('dd')).toHaveText('100,00 USD');answer={status:200,json:{ok:true,result:{returnedUnits:'100000000',replayed:false}}};returnedAt=at;await confirm();
  await expect(notice).toHaveText('Деньги возвращены игроку. Действие сохранено в истории.');expect(back[2]).toEqual(back[1]);expect(back[0].id).not.toBe(back[1].id);
  expect(back[0]).toEqual({id:back[0].id,depositId:key('1'),playerId,reason:'Перевод пришёл'});
  await openNetworks(page);await expect(card(1)).toContainText('Пополнение списали, а потом вернули деньги игроку.');await expect(card(1)).toContainText('Возвращено игроку');await expect(card(1).locator('.payout-actions')).toHaveCount(0);
});

test('owner sees when a lost deposit is written off by itself, why another waits for him, and the automatic author in the history',async({page})=>{
  const tx='0x'+'a17c0de5'.repeat(8),at=Date.UTC(2026,11,20,9,0),key=(n:string)=>`base-sepolia:${tx}:${n}`,auto='00000000-0000-4000-8000-000000000000';let playerId='';
  await page.route('**/api/admin/chain',async route=>{
    const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),status=await response.json(),row=status.reviews.find((r:any)=>r.playerName==='Maria_Volkova');playerId=row.playerId;
    const lost=(id:string,rest:Record<string,unknown>)=>({id:key(id),network:'base-sepolia',playerId,playerName:row.playerName,playerEmail:row.playerEmail,token:'USDC',units:'25000000',txHash:tx,
      block:950,state:'rolled_back',cause:'rollback',deposit:'credited',createdAt:at-60000,rolledBackAt:at,resolvedAt:null,resolveReason:null,takenUnits:null,...rest});
    await route.fulfill({response,json:{...status,autoWriteOff:true,rollbackTotal:3,rollbacks:[lost('1',{autoAt:at+30*60000,ownerNeeded:null}),lost('2',{autoAt:null,ownerNeeded:'choice'}),
      lost('3',{autoAt:null,ownerNeeded:'burst'}),lost('4',{state:'resolved',resolvedAt:at+30*60000,takenUnits:'30000000',resolveReason:'Перевода в сети нет, списано автоматически',auto:true,returnedAt:null})]}});
  });
  await page.route('**/api/admin/audit',route=>route.fulfill({json:{count:1,rows:[{seq:1,command_id:'5c7a0f10-6c1e-4d2b-9a4e-1f0e8d7c6b5a',actor_id:auto,player_id:playerId,source:'chain',
    action:'chain-deposit-writeoff',state:'completed',reason:`Пополнение ${key('4')}: Перевода в сети нет, списано автоматически`,created_at:at+30*60000}]}}));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта').fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();await unfold(page);
  const card=(n:number)=>page.locator(`[data-rollback$=":${n}"]`),fact=(n:number,title:string)=>card(n).locator('dt').filter({hasText:title}).locator('xpath=../dd');
  // Due: the time it goes, and the owner can still act before it.
  await expect(card(1).locator('.decision-hint')).toContainText('Спишется само');await expect(fact(1,'Спишется само')).toHaveText('20.12.2026, 12:30');await expect(card(1)).toContainText('Он спишет пополнение и выигрыш на нём сам в указанное время');
  await expect(card(1).locator('.payout-actions button')).toHaveText(['Списать и закрыть','Закрыть без списания']);
  // Left to the owner: why, and no time.
  await expect(card(2)).toContainText('Выбери, что списать');await expect(card(3)).toContainText('в этой сети пропало сразу больше 3 пополнений');
  for(const n of [2,3])await expect(card(n).locator('dt').filter({hasText:'Спишется само'})).toHaveCount(0);
  // Done by itself: who did it, and a mistake goes back the usual way.
  await openNetworks(page);await expect(card(4)).toContainText('Пополнение списано автоматически, разбор завершён.');await expect(fact(4,'Кто списал')).toHaveText('Автоматически');
  await expect(card(4).locator('.payout-actions button')).toHaveText(['Вернуть игроку']);await expect(page.locator('body')).not.toContainText('\u2014');
  await openTab(page,'audit');const row=page.locator('#content tbody tr').first();
  await expect(row.locator('td').nth(3)).toHaveText('Автоматически');await expect(row).toContainText('Списание пропавшего пополнения');await expect(row).not.toContainText(auto);
});
test('owner takes the casino money: a refusal, a lost answer, the steps for the phone, no signature yet, sent, final and in the history, at 1440 and 390',async({page,request},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const modal=page.locator('#modal'),content=page.locator('#content'),wallet='0x52908400098527886E0F7030069857D2E4169EE7';
  const look=async(name:string)=>{for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:testInfo.outputPath(`casino-${name}-${width}.png`),fullPage:true});
  }await page.setViewportSize({width:1440,height:1000});};
  const phone=async(data:object)=>(await (await request.post(apiUrl+'/fixture/casino',{data})).json()).received;
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await openTab(page,'casino');
  await expect(page.locator('.casino-free .big-sum')).toHaveText('900,00 USDC');await expect(page.locator('#search')).toHaveCount(0);
  await expect(page.locator('#environment')).toBeVisible();
  await expect(page.locator('.casino-free')).toContainText(/Все деньги казино\s*2\s000,00/);await expect(page.locator('.casino-free')).toContainText(/Принадлежит игрокам[^0-9]*100,00/);
  await expect(content).toContainText('Пока ничего не забирали.');
  await look('free');
  const sent:any[]=[];let lose=true;
  await page.route('**/api/admin/chain/casino/request',async route=>{
    sent.push(route.request().postDataJSON());const response=await route.fetch({url:apiUrl+'/api/admin/chain/casino/request'});
    if(lose&&response.ok()){lose=false;await route.abort('failed');}else await route.fulfill({response});
  });
  await page.getByRole('button',{name:'Забрать деньги',exact:true}).click();
  const submit=modal.locator('#casino-form button'),error=modal.locator('.form-error');
  const fill=async(sum:string,address=wallet)=>{await modal.getByLabel('Сумма, USDC').fill(sum);await modal.getByLabel(/Адрес твоего кошелька/).fill(address);await submit.click();};
  await fill('901');await expect(error).toHaveText('Сейчас можно забрать до 900,00 USDC.');
  await fill('100,555');await expect(error).toContainText('с точностью до цента');
  await fill('100,50','0x123');await expect(error).toContainText('40 символов');
  expect(sent).toHaveLength(0);
  // A mistyped address is refused by the server, and the next try is a new command.
  await fill('100,50','0x52908400098527886E0F7030069857D2E4169Ee7');await expect(error).toContainText('контрольная сумма');
  await page.screenshot({path:testInfo.outputPath('casino-modal.png')});
  await fill('100,50');await expect(error).toContainText('Ответ сервера не получен');await expect(error).toContainText('Заявка могла сохраниться');
  // The answer is lost, the request may be saved: only the very same one can be sent again.
  await expect(submit).toHaveText('Повторить ту же заявку');
  for(const field of [modal.getByLabel('Сумма, USDC'),modal.getByLabel(/Адрес твоего кошелька/),modal.getByLabel(/Комментарий/)])await expect(field).not.toBeEditable();
  await submit.click();
  await expect(modal).not.toBeVisible();
  expect(sent).toHaveLength(3);expect(sent[1].id).not.toBe(sent[0].id);expect(sent[2].id).toBe(sent[1].id);
  const open=page.locator('.casino-open');await expect(open).toHaveCount(1);
  await expect(open).toContainText('Ждёт подписи');await expect(open).toContainText('100,50 USDC');await expect(open.locator('.casino-steps')).toContainText(wallet);
  await expect(open.locator('.casino-steps')).toContainText('100.5 USDC');await expect(open.locator('.casino-steps')).toContainText(/контракт USDC: 0x[0-9a-fA-F]{40}/);
  await expect(open).toContainText(/Заявка от .+ МСК, создал Orion/);await expect(open).toContainText('Если это не ты, ничего не подписывай');
  await expect(open.getByRole('link',{name:'свой Safe'})).toHaveAttribute('href',/^https:\/\/app\.safe\.global\/home\?safe=basesep:0x[0-9a-fA-F]{40}$/);
  await expect(page.getByRole('button',{name:'Забрать деньги',exact:true})).toBeDisabled();
  await open.locator('summary').click();
  const [file]=await Promise.all([page.waitForEvent('download'),open.getByRole('button',{name:'Скачать файл'}).click()]);
  expect(file.suggestedFilename()).toMatch(/^safe-100\.5-usdc-\d+\.json$/);
  const hash=(await open.locator('.casino-file code').textContent())!;expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
  await look('signing');
  const send=open.getByRole('button',{name:'Проверить подпись и отправить'});
  await send.click();await expect(open.locator('.form-error')).toContainText('Подписи пока нет');
  expect(await phone({sign:hash})).toBe('0');
  // The page cannot be read again right after: what the server answered is on the screen all the same.
  let unread=1;await page.route(/\/api\/admin\/chain\/casino(\?watch=1)?$/,route=>unread-->0?route.abort('failed'):route.fallback());
  await send.click();await expect(page.locator('#notice')).toContainText('перевод отправлен');
  await expect(open).toContainText('Отправляется');await expect(open.getByRole('button')).toHaveCount(0);expect(unread).toBeLessThan(1);
  expect(await phone({mine:true})).toBe('100500000');
  // The page itself sees that the transfer is in a block.
  await expect(open).toContainText('Деньги уже на твоём адресе',{timeout:15000});await look('mined');
  expect(await phone({final:true})).toBe('100500000');
  await openTab(page,'casino');
  await expect(open).toHaveCount(0);await expect(page.locator('.casino-free .big-sum')).toHaveText('799,50 USDC');
  const history=page.locator('.casino-history details.taken');await expect(history).toHaveCount(1);
  await expect(history).toContainText('Выведено');await expect(history).toContainText('Orion');await expect(history).toContainText(wallet);await look('done');
  // A second request is dropped before the signature: the money stays.
  await page.getByRole('button',{name:'Забрать деньги',exact:true}).click();await expect(modal.getByLabel(/Адрес твоего кошелька/)).toHaveValue(wallet);
  let before:any,stale:any=null;await page.route(/\/api\/admin\/chain\/casino(\?watch=1)?$/,async route=>{
    // Taken when the request leaves: the quiet reload after the cancel must not show the old answer in place of the tab's own.
    const kept=stale,response=await route.fetch({url:apiUrl+'/api/admin/chain/casino'}),json=kept??await response.json();if(json.networks.some((n:any)=>n.open))before=json;await route.fulfill({response,json});
  });
  await fill('10');await expect(open).toHaveCount(1);
  await open.getByRole('button',{name:'Отменить',exact:true}).click();await expect(modal).toContainText('не нажимай там «Execute»',{ignoreCase:true});
  await modal.getByRole('button',{name:'Отменить вывод'}).click();
  await expect(open).toHaveCount(0);await expect(history).toHaveCount(2);await expect(history.first()).toContainText('Отменён');
  await expect(page.locator('#notice')).toHaveText('Вывод отменён, деньги остались в Safe.');
  // A tab that still shows the request cancelled elsewhere never says that anything was sent.
  stale=before;await openTab(page,'casino');await expect(open).toHaveCount(1);stale=null;
  await send.click();await expect(page.locator('#notice')).toHaveText('Эта заявка отменена, ничего не отправлено.');
  await expect(open).toHaveCount(0);await expect(history).toHaveCount(2);
  await expect(page.locator('body')).not.toContainText('\u2014');
  await openTab(page,'audit');
  await expect(page.locator('tbody')).toContainText('Вывод денег казино');await expect(page.locator('tbody')).toContainText(new RegExp('100,50 \\$ в сети [a-z-]+ на '+wallet));
  expect(errors).toEqual([]);
});
test('owner finds every part of the cabinet in seven sections, at the widths of a computer, a tablet and a phone, with the period and the search on top',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const asked:any[]=[];page.on('request',request=>{if(request.url().endsWith('/api/admin/report'))asked.push(request.postDataJSON());});
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('nav [data-section] > span')).toHaveText(['Главная','Игроки','Деньги','Поддержка','Игры','Промокоды','Настройки']);
  // The first page starts with today, a list with everything; a period narrows what is asked from the server.
  await expect(page.locator('#range .active')).toHaveText('Сегодня');await expect(page.locator('.metrics')).toBeVisible();
  await openTab(page,'operations');await expect(page.locator('#range .active')).toHaveText('Всё время');await expect(page.locator('tbody tr').first()).toBeVisible();
  expect(asked.at(-1).filters.from).toBeUndefined();
  await page.locator('#range [data-range="7"]').click();await expect(page.locator('#range .active')).toHaveText('7 дней');
  await expect.poll(()=>typeof asked.at(-1).filters.from).toBe('number');
  // Deposits and withdrawals are the same list with its operation chosen.
  for(const [tab,kind] of [['deposits','deposit'],['withdrawals','withdrawal']]){await openTab(page,tab);await expect.poll(()=>asked.at(-1).filters.kind).toBe(kind);}
  // Old payments stay readable: the archive is a source of the lists.
  await openTab(page,'operations');await page.locator('#toggle-filters').click();await expect(page.getByLabel('Источник').locator('option')).toHaveText(['Касса','Архив старых платежей']);
  // The search is on top of the players and opens the same card.
  await openTab(page,'players');await page.getByLabel('Игрок',{exact:true}).fill('Maria_Volkova');
  await expect(page.locator('#results tbody tr')).toHaveCount(1);await page.locator('#results [data-player]').click();
  await expect(page.locator('#profile').getByRole('heading',{name:'Maria_Volkova'})).toBeVisible();await page.keyboard.press('Escape');await expect(page.locator('#profile')).toBeHidden();
  for(const width of [1440,1100,800,390]){
    await page.setViewportSize({width,height:900});
    for(const tab of ['home','players','operations','casino','games','limits','gateway','audit']){
      await openTab(page,tab);await expect(page.locator('#content .loading')).toHaveCount(0);await expect(page.locator('#content')).not.toHaveClass(/updating/);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth),`${tab} at ${width}`).toBeLessThanOrEqual(0);
      if(width===1100||width===800||tab==='audit'||tab==='gateway')await page.screenshot({path:testInfo.outputPath(`${tab}-${width}.png`)});
    }
  }
  await page.locator('[data-more-menu]').click();await expect(page.locator('#more button')).toHaveText(['Поддержка','Игры','Промокоды','Настройки','Выйти'],{useInnerText:true});
  await page.screenshot({path:testInfo.outputPath('more-390.png')});
  await expect(page.locator('body')).not.toContainText('\u2014');
  expect(errors).toEqual([]);
});
test('a reload and the Back button keep the open part, and an account without access sees whose it is and how to change it',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const signIn=async(email:string)=>{await page.getByLabel('Почта',{exact:true}).fill(email);await page.getByRole('button',{name:'Получить код'}).click();};
  const settled=async()=>{await expect(page.locator('#content .loading')).toHaveCount(0);await expect(page.locator('#content')).not.toHaveClass(/updating/);await page.waitForLoadState('networkidle');};
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});await signIn('owner@admin-fixture.test');await openHome(page);
  await openTab(page,'deposits');expect(new URL(page.url()).hash).toBe('#deposits');await openTab(page,'audit');await settled();
  await page.reload({waitUntil:'domcontentloaded'});await expect(page.locator('#tabs [data-tab="audit"]')).toHaveAttribute('aria-current','true');await settled();
  await page.goBack();await page.goBack();await expect(page.locator('#tabs [data-tab="deposits"]')).toHaveAttribute('aria-current','true');
  await page.goForward();await expect(page.locator('.topbar h1')).toHaveText('Настройки');
  // The stand has no stake limits: the results of the games stay, without a column of «нет» and without an error.
  await openTab(page,'games');await expect(page.locator('.games-list tbody tr').first()).toBeVisible();
  await expect(page.locator('.games-list thead')).not.toContainText('Предел');await expect(page.locator('#content')).not.toContainText('не загрузились');await settled();
  await page.locator('.sidebar [data-logout]').click();await expect(page.getByLabel('Почта',{exact:true})).toBeVisible();expect(new URL(page.url()).hash).toBe('');
  await signIn('player@admin-fixture.test');
  await expect(page.getByRole('heading',{name:'Нет доступа'})).toBeVisible();await expect(page.locator('.login-card')).toContainText('player@admin-fixture.test');
  await page.screenshot({path:testInfo.outputPath('refused.png')});
  await page.getByRole('button',{name:'Войти с другой почтой'}).click();await signIn('owner@admin-fixture.test');await openHome(page);await settled();
  expect(errors).toEqual([]);
});
test('ordinary player cannot access financial APIs',async({request})=>{
  await request.post(apiUrl+'/api/auth/login',{data:{email:'player@admin-fixture.test',password:'Fixture-player-password-42!'}});
  expect((await request.get(apiUrl+'/api/admin/session')).status()).toBe(403);
});
test('owner previews a level range and confirms only the selected players, including on the next page', async ({page}) => {
  await page.goto('/admin.html');
  await page.getByLabel('Почта', {exact:true}).fill('owner@admin-fixture.test');
  await page.getByRole('button', {name:'Получить код'}).click();
  await openTab(page, 'players');
  await expect(page.locator('.players tr').filter({hasText:'Maria_Volkova'}).locator('[data-label=Уровень]')).toHaveText('12');
  await expect(page.locator('.players tr').filter({hasText:'Maria_Volkova'}).locator('[data-label=Грейд]')).toHaveText('3');
  await page.locator('.players [data-player]').filter({hasText:'Maria_Volkova'}).click();
  await expect(page.locator('#profile')).toContainText('Грейд 3 · Уровень 12');
  await page.keyboard.press('Escape');
  await page.locator('nav [data-section=promo]').click();
  await page.locator('[data-issue]').click();
  const dialog = page.locator('#modal'), button = (name:string) => dialog.getByRole('button', {name,exact:true});
  const commands:any[] = [];
  page.on('request', r => { if (r.url().endsWith('/promo/issue')) commands.push(r.postDataJSON()); });
  await expect(dialog.locator('textarea')).toBeVisible();
  await button('По уровню').click();
  const from = dialog.getByLabel('Уровень от'), to = dialog.getByLabel('Уровень до');
  await from.fill('90'); await to.fill('40'); await button('Показать получателей').click();
  await expect(dialog).toContainText('не может быть выше');
  await to.fill('100'); await button('Показать получателей').click();
  await expect(dialog).toContainText('Игроков нет');
  await from.fill('13'); await to.fill('39'); await button('Показать получателей').click();
  await expect(dialog).toContainText('Найдено: 27');
  await expect(dialog.locator('tr').filter({hasText:'Уже выдан'}).getByRole('checkbox')).toBeDisabled();
  await expect(dialog.locator('tr').filter({hasText:'Операции приостановлены'}).getByRole('checkbox')).toBeDisabled();
  await button('Выбрать всех').click();
  await expect(button('Выдать 25 игрокам')).toBeVisible();
  await button('Снять выделение').click();
  const first = dialog.getByRole('checkbox', {name:/^Guest_3\b/});
  await first.check(); const id = await first.inputValue();
  await button('Далее').click();
  await expect(dialog).toContainText('Страница 2 из 2');
  const last = dialog.getByRole('checkbox').last(); await last.check(); const id2 = await last.inputValue();
  await page.setViewportSize({width:375,height:812});
  await button('Назад').click(); await expect(first).toBeChecked();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button('Выдать 2 игрокам').click();
  await expect(dialog).toContainText('Всего фриспинов100');
  await expect(dialog).toContainText('выигрыш настоящий, его можно вывести: до 50 $ в сутки на всех вместе');
  await expect(dialog).not.toContainText('Только для тестового баланса');
  await expect(dialog).toContainText('10,00 USDT');
  await button('Назад к списку').click();
  await expect(first).toBeChecked(); await to.fill('38');
  await expect(dialog.locator('.level-list')).toHaveCount(0);
  await to.fill('39'); await button('Показать получателей').click();
  await expect(first).not.toBeChecked();
  await first.check(); await button('Далее').click(); await expect(dialog).toContainText('Страница 2 из 2'); await last.check();
  await button('Выдать 2 игрокам').click();
  expect(commands).toHaveLength(0);
  await button('Подтвердить выдачу').click();
  await expect(dialog.locator('#issue-result')).toContainText('Создано2');
  expect(commands).toHaveLength(1);
  expect(commands[0].levels).toEqual({min:13,max:39});
  expect(commands[0].players).toEqual([id,id2]);

  await dialog.locator('.close').click();
  await page.locator('[data-issue]').click();
  await button('По уровню').click();
  await from.fill('17'); await to.fill('17'); await button('Показать получателей').click();
  await button('Выбрать всех').click(); await button('Выдать 1 игроку').click();
  await page.route('**/api/admin/promo/issue', route => route.fulfill({status:409,json:{error:'Список получателей изменился.'}}), {times:1});
  await button('Подтвердить выдачу').click();
  await expect(dialog).toContainText('Список получателей изменился.');
  await expect(dialog.locator('[data-review]')).toHaveCount(0);
  await button('Показать получателей').click();
  await button('Выбрать всех').click(); await button('Выдать 1 игроку').click();
  await page.route('**/api/admin/promo/issue', async route => {
    expect((await route.fetch({url:apiUrl+'/api/admin/promo/issue'})).ok()).toBe(true);
    await route.abort('failed');
  }, {times:1});
  await button('Подтвердить выдачу').click();
  await expect(dialog).toContainText('Ответ сервера не получен');
  await button('Подтвердить выдачу').click();
  await expect(dialog.locator('#issue-result')).toContainText('повтор той же выдачи');
  expect(commands.at(-1)).toEqual(commands.at(-2));
  await dialog.locator('.close').click();
  await page.locator('[data-issue]').click();
  await button('По грейду').click();
  const lowest = dialog.getByLabel('Грейд от'), highest = dialog.getByLabel('Грейд до');
  expect(await lowest.locator('option').allTextContents()).toEqual(expect.arrayContaining(['1 (ур. 1–4)','2 (ур. 5–9)','21 (ур. 100)']));
  await expect(lowest.locator('option')).toHaveCount(21);
  await lowest.selectOption('4'); await expect(highest).toHaveValue('4');
  await highest.selectOption('2'); await button('Показать получателей').click();
  await expect(dialog).toContainText('Начальный грейд не может быть выше конечного');
  await highest.selectOption('5');
  const asked = page.waitForRequest(r => r.url().endsWith('/promo/preview'));
  await button('Показать получателей').click();
  expect((await asked).postDataJSON().levels).toEqual({min:15,max:24});
  await expect(dialog.locator('.level-list tbody tr')).toHaveCount(10);
  expect(new Set(await dialog.locator('.level-list [data-label=Грейд]').allTextContents())).toEqual(new Set(['4','5']));
  await button('Выбрать всех').click(); await dialog.locator('[data-review]').click();
  await expect(dialog.locator('.level-confirm')).toContainText('Грейд4–5');
  await expect(dialog.locator('.level-confirm')).toContainText('Уровни15–24');
  await button('Назад к списку').click(); await button('Вручную').click();
  await dialog.locator('textarea').fill('guest9@example.test');
  await button('Выдать промокоды').click();
  await expect(dialog.locator('#issue-result')).toContainText('Создано1');
  expect(commands.at(-1).levels).toBeUndefined();
});

test('owner takes the casino money on TRON: without a wallet the page says where to open it, with one it signs here and sends the signature, at 1440 and 390',async({page},testInfo)=>{
  const T='TJRabPrwbZy45sbavfcjinPJC18kjpRTv8',VAULT='TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9',owner='0xd2756312e1a621e9300f55f9ff7d42f9bd5fe2da',signature='0x'+'5a'.repeat(65);
  const typedData={primaryType:'Withdrawal',message:{recipient:T,dollars:'100',cents:'50',number:'4',deadline:'1'}},signUntil=Date.UTC(2099,11,26,8,50);
  let open:any=null,recent:any[]=[],answer:'ok'|'refuse'|'foreign'='ok';const requests:any[]=[],sends:any[]=[];
  const row=(rest:object)=>({id:'5c7a0f10-6c1e-4d2b-9a4e-1f0e8d7c6b5a',network:'tron',networkName:'TRON',token:'USDT',units:'100500000',address:T,reason:'',actorId:'a',actorName:'Orion',safeNonce:4,
    safeHash:'0x'+'11'.repeat(32),txHash:null,note:null,createdAt:Date.UTC(2026,11,25,9),sentAt:null,endedAt:null,...rest});
  await page.route(/\/api\/admin\/chain\/casino(\?watch=1)?$/,route=>route.fulfill({json:{generatedAt:Date.now(),total:recent.length,recent,networks:[{id:'tron',name:'TRON',vault:true,token:'USDT',
    tokenAddress:'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',native:'TRX',safe:VAULT,safeLink:null,block:null,freeUnits:'900000000',safeUnits:'2000000000',reserveUnits:'1000000000',
    sender:{address:VAULT,wei:'90000000000000000000',needWei:'20000000000000000000'},open}]}}));
  await page.route('**/api/admin/chain/casino/request',route=>{requests.push(route.request().postDataJSON());open=row({state:'signing',typedData,signUntil,signedBy:0});return route.fulfill({json:open});});
  await page.route('**/api/admin/chain/casino/cancel',route=>{const ended={...open,state:'cancelled',typedData:undefined,endedAt:1};open=null;recent=[ended];return route.fulfill({json:ended});});
  await page.route('**/api/admin/chain/casino/send',route=>{sends.push(route.request().postDataJSON());
    if(answer==='foreign')return route.fulfill({status:409,json:{error:CHAIN_CASINO_FOREIGN_SIGNATURE}});
    if(answer==='refuse'){open=row({state:'signing',typedData,signUntil,signedBy:1});return route.fulfill({status:409,json:{error:'Сеть сейчас не отвечает. Ничего не отправлено.'}});}
    open=row({state:'mined',txHash:'0x'+'ab'.repeat(32),sentAt:1});recent=[open];return route.fulfill({json:open});});
  // The wallet of the phone, present only when the page is opened in its browser.
  await page.addInitScript(({owner,signature})=>{
    if(!sessionStorage.getItem('wallet'))return;
    (window as any).asked=[];(window as any).ethereum={request:async(call:any)=>{
      (window as any).asked.push(call);if(call.method==='wallet_requestPermissions')return[];if(call.method==='eth_requestAccounts')return[owner];
      if(sessionStorage.getItem('wallet')==='refuses')throw Object.assign(new Error('User rejected'),{code:4001});return signature;}};
  },{owner,signature});
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();await openTab(page,'casino');
  const modal=page.locator('#modal'),panel=page.locator('.casino-open'),error=panel.locator('.form-error');
  await page.getByRole('button',{name:'Забрать деньги',exact:true}).click();
  await modal.getByLabel('Сумма, USDT').fill('100,50');const to=modal.getByLabel(/Адрес твоего кошелька/);await expect(to).toHaveAttribute('placeholder','T…');
  await to.fill('0x52908400098527886E0F7030069857D2E4169EE7');await modal.getByRole('button',{name:'Создать заявку'}).click();
  await expect(modal.locator('.form-error')).toContainText('Адрес в сети TRON начинается с T');expect(requests).toHaveLength(0);
  await to.fill(T);await modal.getByRole('button',{name:'Создать заявку'}).click();await expect(modal).not.toBeVisible();
  expect(requests[0]).toMatchObject({network:'tron',address:T,units:'100500000'});
  // An ordinary browser has no wallet: the page tells where to open it, and offers no button that cannot work.
  await expect(panel).toContainText('На телефоне открой MetaMask');await expect(panel.getByRole('button',{name:'Подписать и отправить'})).toHaveCount(0);await expect(panel).not.toContainText('Safe');
  const again=async(wallet:string)=>{await page.evaluate(value=>sessionStorage.setItem('wallet',value),wallet);await page.reload({waitUntil:'domcontentloaded'});await openTab(page,'casino');};
  await again('refuses');
  await expect(panel).not.toContainText('На телефоне открой MetaMask');
  await expect(panel).toContainText('подписать и отправить нужно до 26.12.2099');
  for(const text of [/recipient:\s*TJRabPrwbZy45sbavfcjinPJC18kjpRTv8/,/dollars:\s*100/,/cents:\s*50/,/number:\s*4/])await expect(panel.locator('.casino-steps')).toContainText(text);
  for(const [width,height] of [[1440,1000],[390,844]]){await page.setViewportSize({width,height});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`casino-tron-${width}.png`),fullPage:true});}
  const sign=panel.getByRole('button',{name:'Подписать и отправить'});
  await sign.click();await expect(error).toHaveText('Кошелёк не подписал, ничего не отправлено.');await expect(sign).toBeEnabled();expect(sends).toHaveLength(0);
  // Signed, but the network does not answer: the signature is kept and may be sent again without the wallet.
  await again('signs');answer='refuse';await sign.click();await expect(error).toContainText('Сеть сейчас не отвечает');
  expect(sends).toEqual([{id:open.id,signature}]);
  expect(await page.evaluate(()=>(window as any).asked)).toEqual([{method:'eth_requestAccounts'},{method:'eth_signTypedData_v4',params:[owner,JSON.stringify(typedData)]}]);
  // The reason stays while the page reads the request again and shows that the signature is there: no need to sign twice.
  await expect(panel).toContainText('Подписей принято: 1');await expect(error).toContainText('Подписывал счёт '+owner);
  // The signature of another account: the next time the wallet is asked to choose one.
  answer='foreign';await sign.click();await expect(error).toContainText('Это подпись не владельца');await expect(sign).toBeEnabled();await sign.click();
  await expect.poll(async()=>(await page.evaluate(()=>(window as any).asked)).slice(2).map((call:any)=>call.method)).toEqual(['eth_requestAccounts','eth_signTypedData_v4',
    'wallet_requestPermissions','eth_requestAccounts','eth_signTypedData_v4']);
  answer='ok';await again('signs');await expect(panel).toContainText('Подписей принято: 1');
  await panel.getByRole('button',{name:'Отправить с прежней подписью'}).click();await expect(panel).toContainText('Деньги уже на твоём адресе');expect(sends.at(-1)).toEqual({id:open.id});
  await expect(panel.getByRole('link')).toHaveAttribute('href','https://tronscan.org/#/transaction/'+'ab'.repeat(32));
  // The day of the signature is over: nothing to sign or to send, only to cancel; what was in the network once may still go through.
  for(const [signUntil,said] of [[Date.now()-60_000,'перевод ещё может пройти, на тот же адрес'],[Date.UTC(2026,0,1),'деньги остались в кошельке казино']] as const){
    open=row({state:'signing',signUntil,note:'lost'});recent=[];await again('signs');await expect(panel).toContainText('Срок подписи вышел');await expect(panel).toContainText('Подпись этой заявки уже уходила в сеть');
    await expect(panel).not.toContainText('ещё раз');await expect(panel.getByRole('button')).toHaveText(['Отменить']);await panel.getByRole('button',{name:'Отменить'}).click();
    await modal.getByRole('button',{name:'Отменить вывод'}).click();await expect(page.locator('body')).toContainText(said);
  }
  await expect(page.locator('body')).not.toContainText('Safe');await expect(page.locator('body')).not.toContainText('\u2014');
});
test('owner sees who plays with whom for money, and a pair where one side takes everything, at 1440 and 390',async({page},testInfo)=>{
  const now=Date.now(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const side=(n:number,name:string,won:number,net:number)=>({id:String(n).repeat(8)+'-2222-4333-8444-555555555555',name,email:`p${n}@example.test`,won,net});
  let pairs:unknown[]=[];
  await page.route('**/api/admin/duels',route=>route.fulfill({json:{pairs}}));
  await page.setViewportSize({width:1440,height:1000});await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта').fill('owner@admin-fixture.test');await page.getByRole('button',{name:'Получить код'}).click();
  await expect(page.locator('.metrics')).toBeVisible();await openTab(page,'games');
  const panel=page.locator('.duels');await expect(panel).toContainText('За неделю никто не играл с соперником на деньги кассы.');
  pairs=[{a:side(1,'Анна',9,8550),b:side(2,'Борис',0,-9000),games:9,today:4,stakes:18000,lastAt:now},{a:side(3,'<b>Вера</b>',3,-150),b:side(4,'Глеб',3,-150),games:6,today:0,stakes:6000,lastAt:now-86400000}];
  await openHome(page);await openTab(page,'games');
  const rows=panel.locator('tbody tr');await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Анна');await expect(rows.nth(0)).toContainText('9 : 0');await expect(rows.nth(0)).toContainText('85,50');await expect(rows.nth(0).locator('.badge')).toHaveText('В одни руки');
  await expect(rows.nth(1)).toContainText('<b>Вера</b>');await expect(rows.nth(1)).toContainText('3 : 3');await expect(rows.nth(1).locator('.badge')).toHaveCount(0);
  for(const [width,height] of [[1440,1000],[390,844]]){
    await page.setViewportSize({width,height});await panel.scrollIntoViewIfNeeded();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.screenshot({path:testInfo.outputPath(`duels-${width}.png`)});
  }
  expect(errors).toEqual([]);
});
