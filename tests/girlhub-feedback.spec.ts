import {test,expect,type Page} from '@playwright/test';
import {createServer,type ViteDevServer} from 'vite';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer as netServer} from 'node:net';
import {mkdir,writeFile} from 'node:fs/promises';
import {temporaryDatabase} from '../scripts/database-test';
import {PostgresDatabase,databaseConfig} from '../server/database';
import {startAfter} from '../server/games/afterglow';
import {validAfterSession} from '../src/shared/afterglow';
import {afterRoundTier} from '../src/ui/AfterglowFeedback';
import type {DemoWallet} from '../src/shared/demoWallet';
import {selectEntryMode} from './entry-mode';

let vite:ViteDevServer,backend:ChildProcess,db:Awaited<ReturnType<typeof temporaryDatabase>>,baseURL:string;
let logs='';const proof='artifacts/work/girlhub-unlock-order/feedback';
const profile={version:4,revision:0,selectedGirl:1,selectedLook:0,albumUnits:0,pointsUnits:[0,0,0,0],unlocked:[false,false,false,false],active:false,activeGirl:null};
const wallet:DemoWallet={balance:1000,entries:[]};
const result=(seed:number)=>{let n=seed;return startAfter({afterglow:{mode:'normal'}},'100',0,max=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n%max;});};
function session(seed:number,id:string){const r=result(seed);return{gameId:'studio-afterglow',id,rulesVersion:2,stakeUnits:'100',spentUnits:'100',returnedUnits:r.ended?r.view.totalPayoutUnits:'0',state:r.ended?'settled':'active',view:{afterglow:r.view,player:[],dealer:[],community:[],actions:r.actions,phase:r.view.revision+1,ended:r.ended,message:r.message}};}
const diag=(page:Page)=>page.evaluate(()=>(window as any).royalDemo?.getMiniState()??(window as any).moduleHarness.currentState());

test.beforeAll(async()=>{
 test.setTimeout(120000);db=await temporaryDatabase();
 const socket=netServer();await new Promise<void>(yes=>socket.listen(0,'127.0.0.1',yes));const port=(socket.address() as {port:number}).port;await new Promise<void>(yes=>socket.close(()=>yes()));
 backend=spawn(process.execPath,['--import','tsx','server/index.ts'],{env:{...process.env,...db.env,AUTH_DB_PATH:'girlhub_feedback_fixture',PORT:String(port)},stdio:['ignore','pipe','pipe']});
 backend.stdout?.on('data',b=>{logs=(logs+b.toString()).slice(-8000);});backend.stderr?.on('data',b=>{logs=(logs+b.toString()).slice(-8000);});
 const target=`http://127.0.0.1:${port}`;
 await expect.poll(async()=>{try{return(await fetch(target+'/healthz')).ok;}catch{return false;}},{timeout:60000,message:'Isolated backend startup: '+logs}).toBe(true);
 vite=await createServer({configFile:false,root:process.cwd(),cacheDir:'node_modules/.vite-girlhub-feedback',optimizeDeps:{entries:['index.html','tests/fixtures/independent-games.html']},server:{host:'127.0.0.1',port:0,proxy:{'/api':target,'/game-modules':target,'/multiplayer':{target,ws:true,rewrite:path=>path.replace(/^\/multiplayer/,'')}}}});
 await vite.listen();const address=vite.httpServer!.address() as {port:number};baseURL=`http://127.0.0.1:${address.port}`;await mkdir(proof,{recursive:true});await writeFile(proof+'/../owner.json',JSON.stringify({owner:'girlhub-unlock-order',purpose:'GirlHUB verification',cleanup:'Remove temporary media after verification; retain compact reports only'},null,2));
});
test.afterAll(async()=>{await vite?.close();if(backend&&backend.exitCode===null){backend.kill();await new Promise<void>(yes=>backend.once('exit',()=>yes()));}await db?.cleanup();});
test.afterEach(async({page})=>{
 if(await page.locator('#mini-dialog[open] .mini-top [data-close]').count()){
  await page.locator('#mini-dialog .mini-top [data-close]').click();
  await expect.poll(()=>page.evaluate(()=>(window as any).royalDemo?.getState().playing??false)).toBe(false);
 }
});

const chooseGame=(page:Page)=>page.locator('#casino-catalog [data-platform-game="studio-afterglow"]').click();
/** The fixture rounds are accepted at 1.00, while the game starts from the common 0.10. */
const chooseStake=async(page:Page)=>{await page.locator('[data-manual-stake]').fill('1,00');await expect(page.locator('[data-cc-stake]')).toHaveValue('100');};
/** The chat stays beside the game on a desktop and opens from the window header on a phone. */
async function connectedChat(page:Page){
 const input=page.locator('#chat-input');
 if(page.viewportSize()!.width>600){await expect(input).toBeInViewport();return;}
 await page.locator('#mini-dialog .game-chat-toggle').click();await expect(input).toBeInViewport();
 await page.locator('#mini-dialog .game-chat-close').click();await expect(input).toBeHidden();
}

async function open(page:Page,language='ru'){
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.route('https://luelonplay.com/**',route=>route.fulfill({json:{games:[]}}));
 await page.route('**/api/casinoapipro/status',route=>route.fulfill({json:{configured:false,walletConnected:false}}));
 await page.route('**/api/demo-wallet/afterglow-wardrobe',route=>route.fulfill({json:profile}));
 await page.route('**/api/demo-wallet',route=>route.fulfill({json:wallet}));
 // An empty test bank would cap every stake at 0.10.
 await page.route('**/api/risk/limits',route=>route.fulfill({json:{games:{'studio-afterglow':10000}}}));
 await page.route(/\/api\/demo-wallet\/(mines|flight|casino-sessions)$/,route=>route.fulfill({json:{wallet,sessions:[],session:null,serverNow:Date.now()}}));
 await page.addInitScript(()=>{localStorage.setItem('royal-language','ru');localStorage.setItem('royal-afterglow-music','0');localStorage.setItem('royal-afterglow-voices','0');});
 await page.goto(baseURL+'/?lang='+language);
 const en=language==='en';
 const email=`girlhub-${crypto.randomUUID()}@example.test`;
 // The casino entry opens the same game window with the connected chat.
 await selectEntryMode(page,'casino');
 await page.getByLabel(en?'Email':'Почта',{exact:true}).fill(email);
 await page.getByLabel(en?'Password':'Пароль',{exact:true}).fill('Girlhub-isolated-check-123!');
 await page.locator('#login-button').click();
 await page.locator('#entry-adult-yes').click();
 // The real PvP websocket also publishes this shared test balance.
 const fixtureDb=new PostgresDatabase('girlhub_feedback_fixture',{existingSchema:true,config:databaseConfig({...process.env,...db.env})});
 try{const account=await fixtureDb.prepare('SELECT id FROM accounts WHERE email=?').get(email);expect(account).toBeDefined();await fixtureDb.prepare('INSERT INTO demo_wallets(account_id,balance,fraction_units) VALUES(?,1000,0) ON CONFLICT(account_id) DO UPDATE SET balance=1000,fraction_units=0').run(account!.id);}finally{await fixtureDb.close();}
 await expect.poll(()=>page.evaluate(()=>(window as any).royalDemo?.getNetworkState()?.status),{timeout:30000}).toBe('connected');
 await page.evaluate(async()=>{const {demoWallet}=await import('/src/wallet/WalletClient.ts');await demoWallet.refresh();});
 await chooseGame(page);
 await expect(page.locator('[data-afterglow-game]')).toHaveAttribute('data-asset-state','ready',{timeout:30000});
 await page.locator('[data-cc-action=enter]').click();await expect(page.locator('[data-cc-spin]')).toBeEnabled();await chooseStake(page);
 await page.emulateMedia({reducedMotion:'no-preference'});
 await expect(page.locator('[data-afterglow-game]')).toHaveAttribute('data-reduced-motion','false');
}

async function openModule(page:Page){
 await page.route('**/api/demo-wallet/afterglow-wardrobe',route=>route.fulfill({json:profile}));
 await page.route('**/api/demo-wallet',route=>route.fulfill({json:wallet}));
 // An empty test bank would cap every stake at 0.10.
 await page.route('**/api/risk/limits',route=>route.fulfill({json:{games:{'studio-afterglow':10000}}}));
 await page.addInitScript(()=>{localStorage.setItem('royal-afterglow-music','0');localStorage.setItem('royal-afterglow-voices','0');});
 await page.goto(baseURL+'/tests/fixtures/independent-games.html');
 await page.waitForFunction(()=>!!(window as any).moduleHarness);
 await page.evaluate(()=>{(window as any).moduleHarness.account('girlhub-lifecycle');(window as any).moduleHarness.open('studio-afterglow');});
 await expect(page.locator('[data-afterglow-game]')).toHaveAttribute('data-asset-state','ready');
 await page.locator('[data-cc-action=enter]').click();await expect(page.locator('[data-cc-spin]')).toBeEnabled();await chooseStake(page);
}

test('album unlocks common, rare, epic and legendary in the real host with chat',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/api/demo-wallet/expansion',route=>route.fulfill({json:{wallet,sessions:[]}}));
 await open(page);
 const current={...profile,pointsUnits:[...profile.pointsUnits],unlocked:[...profile.unlocked]};
 const choices:number[]=[];
 await page.unroute('**/api/demo-wallet/afterglow-wardrobe');
 await page.route('**/api/demo-wallet/afterglow-wardrobe',route=>{
  expect(route.request().headers()['x-royal-afterglow-progress']).toBe('4');
  if(route.request().method()==='POST'){
   const value=route.request().postDataJSON();choices.push(value.girl);
   current.selectedGirl=value.girl;current.selectedLook=value.look;current.revision++;
  }
  return route.fulfill({json:current});
 });
 for(const [units,openGirls]of [[0,[1]],[16000,[1,3]],[44000,[1,3,2]],[89999,[1,3,2]],[90000,[1,3,2,0]]] as const){
  current.albumUnits=units;
  await page.locator('.slot-settings-button').click();
  await Promise.all([page.waitForResponse(response=>response.url().endsWith('/afterglow-wardrobe')&&response.request().method()==='GET'),page.locator('[data-cc-refresh]').click()]);
  await page.locator('.slot-settings-dialog header button').click();
  if(units===44000)await page.setViewportSize({width:390,height:844});
  await page.locator('[data-ag-album]').click();
  await expect(page.getByRole('heading',{name:'АЛЬБОМ ГЕРОИНЬ'})).toBeVisible();
  expect(await page.locator('.ag-gallery-card').evaluateAll(cards=>cards.map(card=>card.getAttribute('data-girl')))).toEqual(['1','3','2','0']);
  for(const girl of [1,3,2,0]){
   const button=page.locator(`[data-cc-action="girl-${girl}"]`);
   if((openGirls as readonly number[]).includes(girl))await expect(button).toBeEnabled();else await expect(button).toBeDisabled();
  }
  await connectedChat(page);
  await expect(page.locator('.ag-gallery')).toContainText('Легендарный');
  const next=openGirls[openGirls.length-1];
  await page.locator(`[data-cc-action="girl-${next}"]`).click();
  await expect(page.locator(`[data-ag-portrait] [data-girl="${next}"]`)).toHaveCount(1);
  if(units===0||units===90000)await page.screenshot({path:`${proof}/unlock-${units===0?'desktop':'mobile'}.png`,animations:'disabled'});
 }
 expect(choices).toEqual([1,3,2,2,0]);expect(errors).toEqual([]);
 await page.locator('#mini-dialog .mini-top [data-close]').click();
 await chooseGame(page);
 await expect(page.locator('[data-ag-portrait] [data-girl="0"]')).toHaveCount(1);
 await writeFile(`${proof}/unlock-order.json`,JSON.stringify({choices,errors,finalSelection:current.selectedGirl,viewports:['1440x1000','390x844']},null,2));
});

test('confirmed outcomes animate once in the real host with connected desktop and mobile chat',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));let seed=1,posts=0,saved:ReturnType<typeof session>|undefined;
 await page.route('**/api/demo-wallet/expansion',route=>{
  if(route.request().method()==='POST'){posts++;saved=session(seed,route.request().postDataJSON().id);expect(validAfterSession(saved)).toBe(true);return route.fulfill({json:{wallet,sessions:[saved],session:saved,replayed:false}});}
  return route.fulfill({json:{wallet,sessions:saved?[saved]:[]}});
 });
 await open(page);const game=page.locator('[data-afterglow-game]');
 const observations=[];
 for(const [selected,tier] of [[1,'win'],[143,'big'],[7085,'epic'],[3,'partial'],[2,'loss']] as const){
  // The card takes the place of the board when it appears, so the phone size is set before the spin.
  if(tier==='big')await page.setViewportSize({width:390,height:844});
  seed=selected;await page.locator('[data-cc-spin]').click();
  if(['win','big','epic'].includes(tier)){
   await expect(page.locator('.ag-live-lines polyline')).not.toHaveCount(0);
   await expect(page.locator('.ag-award')).toBeVisible();
   await expect(page.locator('.ag-result')).toBeVisible();await expect(page.locator('.ag-result')).toHaveAttribute('data-tier',tier);
   await expect(page.locator('[data-ag-skip]')).toBeInViewport();
   await page.screenshot({path:`${proof}/${tier}-${tier==='win'?'desktop':'mobile'}.png`,animations:'disabled'});
   if(tier==='epic')await page.locator('[data-ag-skip]').click();
  }
  await expect(page.locator('[data-cc-spin]')).toBeEnabled();await expect(game).toHaveAttribute('data-ag-outcome',tier);
  // The card is short, so the chat is checked once the outcome has been shown.
  await connectedChat(page);
  await expect(page.locator('[data-cc-total]')).toHaveAttribute('data-units',saved!.returnedUnits);
  const state=await diag(page);observations.push({tier,state});
  if(tier==='loss'||tier==='partial'){expect(state.accents.counts[tier]).toBeUndefined();await expect(page.locator('.ag-result')).toBeHidden();}
 }
 expect(posts).toBe(5);
 await page.locator('#mini-dialog .game-chat-toggle').click();
 await page.locator('#chat-input').fill('Проверка GirlHUB');await page.locator('#send-chat').click();await expect(page.locator('#chat-log')).toContainText('Проверка GirlHUB');
 await page.locator('#mini-dialog .game-chat-close').click();
 // Wallet refresh and reopen consume saved state without a second presentation.
 saved=session(143,crypto.randomUUID());
 await page.locator('.slot-settings-button').click();
 await page.locator('[data-cc-refresh]').click();await expect(page.locator('.ag-result')).toBeHidden();expect(posts).toBe(5);
 await expect(page.locator('[data-cc-total]')).toHaveAttribute('data-units','1380');
 await page.locator('.slot-settings-dialog header button').click();
 await page.locator('#mini-dialog .mini-top [data-close]').click();
 await chooseGame(page);await expect(game).toHaveAttribute('data-asset-state','ready');await page.locator('[data-cc-action=enter]').click();await chooseStake(page);
 expect((await diag(page)).accents.counts).toEqual({});expect(posts).toBe(5);
 seed=5;await page.locator('[data-cc-spin]').click();await expect(page.locator('[data-cc-action=bonus]')).toBeVisible();
 const bonus=await diag(page);expect(bonus.accents.counts.bonus).toBe(1);expect(bonus.accents.counts.win).toBeUndefined();expect(bonus.feedback.outcome).toBeNull();await expect(page.locator('.ag-result')).toBeHidden();expect(posts).toBe(6);
 expect(errors).toEqual([]);await writeFile(`${proof}/outcomes.json`,JSON.stringify({observations,posts,errors},null,2));
});

// The sound switch lives in the closed settings window; its event is sent directly to keep the short card on screen.
test('mute, reduced motion, hidden page and close cancel owned effects without replay',async({page})=>{
 let posts=0;
 await page.route('**/api/demo-wallet/expansion',route=>{
  if(route.request().method()==='POST'){posts++;const s=session(7085,route.request().postDataJSON().id);return route.fulfill({json:{wallet,sessions:[s],session:s,replayed:false}});}
  return route.fulfill({json:{wallet,sessions:[]}});
 });
 await openModule(page);await page.locator('[data-cc-spin]').click();await expect(page.locator('.ag-result')).toBeVisible({timeout:15000});
 await page.locator('[data-cc-sound]').dispatchEvent('click');expect((await diag(page)).accents.activeSources).toBe(0);
 await page.locator('[data-ag-skip]').click();await expect(page.locator('[data-cc-spin]')).toBeEnabled();
 await page.emulateMedia({reducedMotion:'reduce'});await page.locator('[data-cc-spin]').click();
 await expect(page.locator('[data-cc-spin]')).toBeEnabled();await expect(page.locator('[data-cc-total]')).toHaveAttribute('data-units','3555');
 expect((await diag(page)).accents.activeSources).toBe(0);await expect(page.locator('.ag-spark')).toHaveCount(0);
 await page.emulateMedia({reducedMotion:'no-preference'});await page.locator('[data-cc-sound]').dispatchEvent('click');
 await page.locator('[data-cc-spin]').click();await expect(page.locator('.ag-award')).toBeVisible();
 await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
 expect((await diag(page)).accents.activeSources).toBe(0);
 await page.evaluate(()=>{delete (document as any).hidden;document.dispatchEvent(new Event('visibilitychange'));});
 await expect(page.locator('.ag-result')).toBeHidden();expect((await diag(page)).feedback.active).toBe(false);
 await page.locator('[data-cc-spin]').click();await expect(page.locator('.ag-result')).toBeVisible();
 await page.evaluate(()=>(window as any).moduleHarness.close());await expect(page.locator('[data-afterglow-game]')).toHaveCount(0);
 expect(posts).toBe(4);
});

test('the game opens while Google Fonts does not answer or is blocked',async({page})=>{
 for(const blocked of [false,true]){
  let asked=0;await page.unroute('**/fonts.googleapis.com/**');
  await page.route('**/fonts.googleapis.com/**',route=>{asked++;return blocked?route.abort():new Promise<void>(()=>{});});
  await openModule(page);expect(asked).toBeGreaterThan(0);
 }
});

test('round tiers use the accepted full stake, including free continuations',()=>{
 expect(['0','29','100','130','1000','2500'].map(n=>afterRoundTier('100',n))).toEqual(['loss','partial','even','win','big','epic']);
 expect(afterRoundTier('100','999')).toBe('win');expect(afterRoundTier('100','2499')).toBe('big');
});

test('the actual accent synth renders bounded audio and exports a review sample',async({page})=>{
 await page.goto(baseURL+'/tests/fixtures/independent-games.html');
 const rendered=await page.evaluate(async()=>{
  const {AfterglowAudio}=await import('/src/ui/AfterglowAudio.ts');
  const {gameAudio}=await import('/src/game/GameAudio.ts');
  const previous={context:gameAudio.context,output:gameAudio.output};
  const context=new OfflineAudioContext(1,48000*8,48000),output=context.createGain();output.connect(context.destination);
  // Offline rendering shares the production synthesis code, with a running-state port.
  Object.defineProperty(context,'state',{get:()=> 'running'});
  gameAudio.context=context as unknown as AudioContext;gameAudio.output=output;
  const audio=new AfterglowAudio();
  // Sequential samples: line, ordinary win, big win, epic win.
  for(const [kind,offset] of [['line',0],['win',1],['big',3],['epic',5]] as const){
   Object.defineProperty(context,'currentTime',{configurable:true,get:()=>offset});audio.accent(kind);
  }
  delete (context as any).currentTime;
  const buffer=await context.startRendering(),data=buffer.getChannelData(0);
  let peak=0,sum=0;for(const n of data){peak=Math.max(peak,Math.abs(n));sum+=n*n;}
  const samples=Array.from(data,n=>Math.round(Math.max(-1,Math.min(1,n))*32767));
  audio.destroy();gameAudio.context=previous.context;gameAudio.output=previous.output;
  return{peak,rms:Math.sqrt(sum/data.length),samples};
 });
 expect(rendered.peak).toBeLessThan(.5);expect(rendered.rms).toBeGreaterThan(.001);
 const wav=Buffer.alloc(44+rendered.samples.length*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);rendered.samples.forEach((n,i)=>wav.writeInt16LE(n,44+i*2));
 await writeFile(`${proof}/accent-review.wav`,wav);await writeFile(`${proof}/audio.json`,JSON.stringify({peak:rendered.peak,rms:rendered.rms,sequence:['line','win','big','epic'],note:'Technical synthesis check. No listening-quality claim.'},null,2));
});
