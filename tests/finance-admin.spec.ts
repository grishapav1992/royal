import { test,expect } from '@playwright/test';
const apiUrl='http://127.0.0.1:2594';
test.beforeEach(async({page})=>{
  await page.route('https://fonts.googleapis.com/**',route=>route.fulfill({status:200,contentType:'text/css',body:''}));
  await page.route('**/api/**',async route=>{
    const response=await route.fetch({url:route.request().url().replace('http://127.0.0.1:5194',apiUrl)});
    await route.fulfill({response});
  });
});
test.afterEach(async({page})=>{await page.unrouteAll({behavior:'wait'});});
test('owner follows money from summary to a player, adjusts once after a lost response, controls access and exports a filtered page',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByLabel('Пароль',{exact:true}).fill('Fixture-admin-password-42!');await page.getByRole('button',{name:'Войти в кабинет'}).click();
  await expect(page.getByRole('heading',{name:'Финансы казино'})).toBeVisible();
  await expect(page.locator('.environment')).toHaveText('ТЕСТОВЫЕ СРЕДСТВА');
  await expect(page.locator('.undated')).toContainText('дата не сохранена');
  await page.screenshot({path:testInfo.outputPath('desktop.png'),fullPage:true});
  await page.locator('nav [data-tab="operations"]').click();
  await page.getByRole('combobox',{name:'Операция',exact:true}).selectOption('game');await page.getByRole('button',{name:'Применить',exact:true}).click();
  await expect(page.locator('tbody tr')).toHaveCount(12);
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'CSV страницы'}).click();expect((await download).suggestedFilename()).toContain('nile');
  await page.getByRole('button',{name:'Мария Волкова'}).first().click();
  await expect(page.getByRole('heading',{name:'Мария Волкова'})).toBeVisible();
  const beforeText=await page.locator('.profile-balance strong').innerText();
  await page.getByRole('button',{name:'Корректировать баланс',exact:true}).click();
  await page.getByLabel('Сумма, USDT',{exact:true}).fill('2,125');
  await page.getByLabel('Причина',{exact:true}).fill('Проверка начисления с потерей ответа');
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  let once=true;const sent:any[]=[];await page.route('**/api/admin/actions',async route=>{
    sent.push(route.request().postDataJSON());
    const response=await route.fetch({url:apiUrl+'/api/admin/actions'});
    if(once){once=false;await route.abort('failed');}else await route.fulfill({response});
  });
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('.form-error')).toContainText('же номером');
  await expect(page.getByLabel('Сумма, USDT',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByLabel('Причина',{exact:true})).toHaveAttribute('readonly','');
  await expect(page.getByLabel('Направление')).toBeDisabled();
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')));
  const original=await saved();expect(original).toHaveLength(1);
  // Even a stale editable DOM must not replace the payload of a sent command.
  await page.getByLabel('Сумма, USDT',{exact:true}).evaluate((input:HTMLInputElement)=>input.value='999');
  await page.getByLabel('Твой пароль для подтверждения').fill('incorrect-password');
  await page.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(page.locator('.form-error')).toContainText('Неверный пароль');
  expect(await saved()).toEqual(original);expect(sent[1].id).toBe(sent[0].id);expect(sent[1].deltaUnits).toBe('2125000');
  await page.locator('#modal > .close').click();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(page.getByLabel('Сумма, USDT',{exact:true})).toHaveValue('2,125');
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  await page.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(page.locator('#modal')).not.toBeVisible();
  expect(await saved()).toHaveLength(0);expect(sent.slice(0,3).every(op=>op.id===sent[0].id)).toBe(true);
  await page.getByRole('button',{name:'Мария Волкова'}).first().click();
  await expect(page.locator('.profile-balance strong')).not.toHaveText(beforeText);
  const current=await page.request.get(apiUrl+'/api/admin/session');const owner=(await current.json()).account;
  const response=await page.request.post(apiUrl+'/api/admin/report',{headers:{Origin:'http://127.0.0.1:5194','x-royal-admin-account':owner.id},data:{source:'nile',filters:{kind:'adjustment'}}});
  const report=await response.json();expect(report.totals.count).toBe(1);expect(report.totals.adjustments).toBe('2125000');
  await page.getByRole('button',{name:'Корректировать баланс',exact:true}).click();
  await page.getByLabel('Сумма, USDT',{exact:true}).fill('1000000');
  await page.getByLabel('Причина',{exact:true}).fill('Проверка подтверждённого отказа резерва');
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('#modal')).not.toBeVisible();expect(await saved()).toHaveLength(0);
  expect(sent[3].id).not.toBe(sent[0].id);
  await page.getByRole('button',{name:'Приостановить денежные операции',exact:true}).click();
  await page.getByLabel('Причина',{exact:true}).fill('Проверка приостановки платных игр');
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  await page.getByRole('button',{name:'Подтвердить действие',exact:true}).click();
  await expect(page.locator('#profile > .badge')).toContainText('приостановлены');
  await page.getByRole('button',{name:'Закрыть карточку'}).click();
  await page.locator('nav [data-tab="audit"]').click();await expect(page.locator('tbody')).toContainText('Проверка начисления с потерей ответа');
  await page.locator('nav [data-tab="players"]').click();await expect(page.locator('tbody')).toContainText('Мария Волкова');
  await page.getByRole('button',{name:'Сбросить',exact:true}).click();await page.locator('nav [data-tab="overview"]').click();
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('.metrics')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('mobile.png'),fullPage:true});
  const overflow=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,elements:[...document.querySelectorAll<HTMLElement>('body *')].map(el=>({tag:el.tagName,id:el.id,cls:el.className,right:el.getBoundingClientRect().right,width:el.getBoundingClientRect().width})).filter(el=>el.right>innerWidth+1).slice(0,20)}));
  if(overflow.scroll>overflow.width)console.log(JSON.stringify(overflow));
  expect(overflow.scroll<=overflow.width).toBe(true);
  await page.getByRole('combobox',{name:'Противник',exact:true}).selectOption('pvp');await page.getByRole('button',{name:'Применить',exact:true}).click();
  await expect(page.locator('.table-empty')).toContainText('Операций по этим фильтрам нет');
  expect(errors).toEqual([]);
});

test('owner sees gateway attention on every tab, reads network cards and resumes a halted network once after a lost response',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const banner=page.locator('#gateway-alert'),dot=page.locator('nav [data-tab="gateway"] .nav-dot'),modal=page.locator('#modal');
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  const saved=()=>page.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('royal-finance-action:')).map(([,value])=>JSON.parse(value)));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByLabel('Пароль',{exact:true}).fill('Fixture-admin-password-42!');await page.getByRole('button',{name:'Войти в кабинет'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await expect(banner).toContainText('Криптошлюз требует внимания. Сеть Base Sepolia остановлена, пополнения в ней не зачисляются. и ещё 8');
  await expect(dot).toBeVisible();await expect(dot).toHaveClass(/critical/);await noOverflow();await noEmDash();
  await page.screenshot({path:testInfo.outputPath('summary-banner-desktop.png')});
  await page.setViewportSize({width:390,height:844});
  await expect(banner).toBeVisible();await expect(dot).toBeVisible();await expect(page.locator('nav [data-tab="gateway"]')).toBeInViewport({ratio:1});
  await noOverflow();
  await page.screenshot({path:testInfo.outputPath('summary-banner-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await banner.getByRole('button',{name:'Открыть шлюз',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Состояние шлюза'})).toBeVisible();
  await expect(banner).toBeHidden();await expect(page.locator('.filters')).toBeHidden();
  const cards=page.locator('.network-card'),base=cards.filter({hasText:'Base Sepolia'}),amoy=cards.filter({hasText:'Polygon Amoy'});
  await expect(cards).toHaveCount(3);await expect(page.getByRole('meter')).toHaveCount(6);
  await expect(base.locator('.network-title .badge')).toHaveText('Остановлена');await expect(amoy.locator('.network-title .badge')).toHaveText('Поиск замедлен');
  await expect(base).toContainText('Провайдеры по-разному описывают один перевод.');
  await expect(base).toContainText('Поиск, подтверждения и зачисления по этой сети стоят, пока сеть не возобновлена.');
  await expect(amoy.getByRole('meter',{name:'Основной провайдер'})).toHaveAttribute('aria-valuenow','100000');
  await expect(amoy).toContainText('Суточный предел исчерпан: поиск по нажатию идёт раз в 15 минут.');
  await expect(page.locator('.attention li')).toHaveCount(9);
  await expect(page.locator('.gateway-reviews h2')).toHaveText('Пополнения на разборе (1)');const reviews=page.locator('.gateway-reviews tbody tr');
  await expect(reviews).toHaveCount(1);await expect(reviews).toContainText('Мария Волкова');await expect(reviews).toContainText('25,00 USDC');
  await expect(page.locator('.gateway-alerts tbody tr')).toHaveCount(7);
  await expect(page.locator('.gateway-alerts tbody')).toContainText('суточный предел запросов основного провайдера исчерпан');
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
  await page.getByLabel('Твой пароль для подтверждения').fill('incorrect-password');
  await modal.getByRole('button',{name:'Возобновить сеть',exact:true}).click();
  await expect(modal.locator('.form-error')).toContainText('Неверный пароль');
  await expect(page.getByLabel('Что проверено')).toHaveAttribute('readonly','');
  const original=await saved();expect(original).toHaveLength(1);expect(original[0]).toMatchObject({action:'chain-resume',network:'base-sepolia',haltSeq:1,reason});
  await noEmDash();
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(modal.locator('.form-error')).toContainText('же номером');
  expect(await saved()).toEqual(original);
  await page.locator('#modal > .close').click();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Проверить тем же номером',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Возобновить сеть Base Sepolia'})).toBeVisible();
  await expect(page.getByLabel('Что проверено')).toHaveValue(reason);await expect(page.getByLabel('Что проверено')).toHaveAttribute('readonly','');
  await page.getByLabel('Твой пароль для подтверждения').fill('Fixture-admin-password-42!');
  await modal.getByRole('button',{name:'Повторить то же действие',exact:true}).click();
  await expect(modal).not.toBeVisible();
  await expect(page.locator('#notice')).toContainText('Сеть Base Sepolia возобновлена. Действие сохранено в истории.');
  expect(await saved()).toHaveLength(0);
  expect(sent).toHaveLength(3);expect(sent.every(body=>body.id===original[0].id&&body.network==='base-sepolia'&&body.haltSeq===1&&body.reason===reason)).toBe(true);
  await page.locator('nav [data-tab="gateway"]').click();
  await expect(base.locator('.network-title .badge')).toHaveText('Работает');await expect(base.getByRole('button',{name:'Возобновить сеть'})).toHaveCount(0);
  await expect(page.locator('.gateway-alerts tbody')).toContainText('Сеть Base Sepolia возобновлена владельцем.');
  await page.locator('nav [data-tab="audit"]').click();
  const audit=page.locator('tbody');
  await expect(audit).toContainText('Возобновление сети');await expect(audit).toContainText('Собственный шлюз');await expect(audit).toContainText('Без игрока, шлюз');
  await expect(audit).toContainText('Сеть base-sepolia: '+reason);
  expect(errors).toEqual([]);
});

test('owner reads the sweep to the casino wallet: card blocks, latest sweeps and frozen addresses at 1440 and 390 without scrolling sideways',async({page},testInfo)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const noEmDash=async()=>expect(await page.locator('body').innerText()).not.toContain('\u2014');
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.getByLabel('Почта',{exact:true}).fill('owner@admin-fixture.test');
  await page.getByLabel('Пароль',{exact:true}).fill('Fixture-admin-password-42!');await page.getByRole('button',{name:'Войти в кабинет'}).click();
  await expect(page.locator('.metrics')).toBeVisible();
  await page.locator('nav [data-tab="gateway"]').click();
  await expect(page.getByRole('heading',{name:'Состояние шлюза'})).toBeVisible();
  await expect(page.locator('.gateway-head')).toContainText('Здесь можно только возобновить остановленную сеть. Сбор в кошелёк казино идёт сам, кнопок для него нет.');
  const attention=page.locator('.attention li');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: адреса, замороженные эмитентом за 7 дней: 2.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Base Sepolia: эмитент списал деньги с замороженных адресов за 7 дней: 1.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: сбор ждёт пополнения адреса оплаты комиссий.'})).toHaveClass('critical');
  await expect(attention.filter({hasText:'Сеть Polygon Amoy: на адресе оплаты комиссий меньше порога.'})).toHaveClass('warning');
  await expect(attention.filter({hasText:'Сеть Arbitrum Sepolia: шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.'})).toHaveClass('warning');
  const cards=page.locator('.network-card'),base=cards.filter({hasText:'Base Sepolia'}).locator('.network-sweep'),amoy=cards.filter({hasText:'Polygon Amoy'}).locator('.network-sweep');
  const arbitrum=cards.filter({hasText:'Arbitrum Sepolia'}).locator('.network-sweep');
  await expect(cards.filter({hasText:'Base Sepolia'}).locator('.usage small').first()).toContainText('Сбор 46 · Вывод 0 · Отказы 38');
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
  expect(await page.locator('#content > *').evaluateAll(els=>els.map(el=>el.className).filter(c=>/network-grid|gateway-(sweeps|frozen|reviews|alerts)/.test(c))))
    .toEqual(['network-grid','panel gateway-sweeps','panel gateway-frozen','panel gateway-reviews','panel gateway-alerts']);
  const sweeps=page.locator('.gateway-sweeps tbody tr');
  await expect(page.locator('.gateway-sweeps h2')).toHaveText('Последние сборы');await expect(sweeps).toHaveCount(6);
  await expect(sweeps.locator('.badge')).toHaveText(['Идёт','Собран','Откатился','Отвергнут','Перебит другой транзакцией','Собран']);
  await expect(sweeps.nth(4).locator('.badge')).toHaveClass(/failed/);
  await expect(sweeps.nth(0)).toContainText('ожидается 187,50');await expect(sweeps.nth(0)).toContainText('ещё нет');
  await expect(sweeps.nth(1)).toContainText('312,00');await expect(sweeps.nth(1)).toContainText('0,000052 ETH');
  await expect(sweeps.nth(2)).toContainText('Polygon Amoy');await expect(sweeps.nth(2)).toContainText('не собрано');await expect(sweeps.nth(2)).toContainText('0,61 POL');
  await expect(sweeps.nth(5)).toContainText('0,00000036 ETH');
  await expect(sweeps.nth(1).locator('code')).toHaveAttribute('title','0x'+'0b'.repeat(32));
  const frozen=page.locator('.gateway-frozen tbody tr');
  await expect(page.locator('.gateway-frozen h2')).toHaveText('Адреса, с которых сбор невозможен');await expect(frozen).toHaveCount(2);
  await expect(frozen.nth(0)).toContainText('Мария Волкова');await expect(frozen.nth(0)).toContainText('player@admin-fixture.test');await expect(frozen.nth(0)).toContainText('12,50');
  await expect(frozen.nth(0).locator('code')).toHaveAttribute('title','0x'+'4e2a91c7'.repeat(5));await expect(frozen.nth(0)).not.toContainText('списано эмитентом');
  await expect(frozen.nth(1)).toContainText(/40,00\s*списано эмитентом .+/);
  await expect(page.locator('.gateway-frozen .panel-copy')).toContainText('на адресе меньше этой суммы: эмитент списал часть денег или все, и в кошелёк казино списанное не придёт.');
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
  await frozen.nth(0).getByRole('button',{name:/Мария Волкова/}).click();
  await expect(page.getByRole('heading',{name:'Мария Волкова'})).toBeVisible();
  await page.getByRole('button',{name:'Закрыть карточку'}).click();
  await page.setViewportSize({width:1440,height:1000});

  // Other states of the same report, changed on the way to the cabinet.
  const variant=async(change:(s:any)=>void)=>{
    await page.unroute('**/api/admin/chain');
    await page.route('**/api/admin/chain',async route=>{
      const response=await route.fetch({url:apiUrl+'/api/admin/chain'}),status=await response.json();change(status);await route.fulfill({response,json:status});
    });
    await page.locator('nav [data-tab="gateway"]').click();await expect(page.getByRole('heading',{name:'Состояние шлюза'})).toBeVisible();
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
  await expect(arbitrum.locator('.sweep-wait')).toHaveText(/^Новый сбор пока не начинается\. Причина в уведомлениях шлюза ниже\. Следующая попытка .+\.$/);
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
  await expect(attention.filter({hasText:'Сеть Base Sepolia: эмитент списал деньги с замороженных адресов за 7 дней: 1.'})).toHaveClass('critical');
  expect(errors).toEqual([]);
});

test('ordinary player cannot access financial APIs',async({request})=>{
  await request.post(apiUrl+'/api/auth/login',{data:{email:'player@admin-fixture.test',password:'Fixture-player-password-42!'}});
  expect((await request.get(apiUrl+'/api/admin/session')).status()).toBe(403);
});
