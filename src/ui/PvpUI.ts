import { PvpClient } from '../network/PvpClient';
import { ACTIVITIES, type ActivityId } from '../shared/activities';
import { PVP_GAMES, isPvpSnapshotGame, isDirectPvp, isFreePvp, isNegotiatedPvp, pvpPayout, validVirtualPvpWallet, validVirtualPvpStake, type PvpChallenge, type PvpGameId, type PvpRequest } from '../shared/pvp';
import { activityHall, hallLinks, type HallId, type PlayerView } from '../shared/world';
import type { TsuEFaTarget } from '../shared/tsuEFa';
import { PlayerDuelMenu } from './PlayerDuelMenu';
import { formatNileUnits } from '../shared/nileWallet';
import { usdtUnits } from '../shared/cryptoWallet';
import { demoWallet } from '../wallet/WalletClient';
import { cashGamesShown } from '../network/apiBase';
import { PLAY_ONLY } from '../shared/cashBalance';
import { IndependentGameUI } from '../modules/IndependentGameUI';
import type { RoomScene } from '../game/RoomScene';
import type { ActivitiesUI } from './ActivitiesUI';
import { registerGameChatDialog } from './GameChat';
import './pvp.css';
import {pvpSeat} from '../shared/pvpSeats';
import {prepareGameModule} from '../modules/GameModulePreparation';
import { TSU_DUEL_STAKES, TSU_DUEL_DEFAULT_STAKE, tsuDuelPayout } from '../shared/tsuDuel';
import { t, tr } from '../i18n/index';

const escape=(value:unknown)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const money=(units:string)=>formatNileUnits(units)+' USDT';
const states:Record<PvpChallenge['status'],string>={open:t('Ожидает соперника'),arriving:t('Встреча за столом'),playing:t('Партия идёт'),finished:t('Партия завершена'),cancelled:t('Ставки возвращены')};
export class PvpUI {
  readonly client:PvpClient;
  private button=document.createElement('button');
  private dialog=document.createElement('dialog');
  private body=document.createElement('div');
  private moduleRoot=document.createElement('div');
  private module?:IndependentGameUI;private moduleId='';
  private travelId='';private routeHall='';private arrivedId='';private openedId='';private message='';
  private packages=new Map<string,'loading'|'ready'|'failed'>();
  private playerMenu:PlayerDuelMenu;
  private incoming=document.createElement('dialog');private seenInvites=new Set<string>();
  private autoOpened='';private autoReady=new Set<string>();private composing=false;
  private boundTarget='';
  private tick:ReturnType<typeof setInterval>;
  constructor(private scene:RoomScene,private activities:ActivitiesUI,transport:(value:PvpRequest)=>boolean){
    this.client=new PvpClient(transport);
    this.button.id='pvp-button';this.button.type='button';this.button.hidden=true;this.button.className='wallet-button';this.button.textContent=t('Поединки');
    this.button.onclick=()=>this.show();document.querySelector('.profile')!.prepend(this.button);
    this.dialog.id='pvp-dialog';this.dialog.className='pvp-dialog';this.dialog.setAttribute('aria-labelledby','pvp-title');this.dialog.setAttribute('data-game-chat-suspended','');
    this.body.className='pvp-content';this.body.innerHTML=tr`<header class="pvp-heading"><div><small>ROYAL · 1 НА 1</small><h2 id="pvp-title">Поединки</h2></div><button type="button" data-close aria-label="Вернуться в зал">×</button></header>
      <div class="pvp-balance"><span>Общий баланс</span><strong data-balance>…</strong><small data-reserved></small><button type="button" data-wallet>Пополнить USDT</button></div>
      <p class="pvp-message" role="status" data-message></p><button type="button" class="primary-button" data-retry hidden>Проверить отправленное действие</button>
      <section class="pvp-active" data-active hidden></section><div data-card-module></div>
      <form class="pvp-create" data-create><p class="pvp-recipient" data-recipient hidden></p><label>Игра<select name="game">${Object.entries(PVP_GAMES).map(([id,name])=>`<option value="${id}" ${id==='tsu-e-fa'?'selected':''}>${t(name)}</option>`).join('')}</select></label>
      <label data-stake-field>Ставка с каждого, USDT<input name="stake" inputmode="decimal" type="text" value="1" required autocomplete="off"></label>
      <fieldset class="pvp-stakes" data-duel-stakes><legend>Ставка с каждого, USDT</legend><input type="hidden" name="duelStake" value="${TSU_DUEL_DEFAULT_STAKE}"><div>${TSU_DUEL_STAKES.map(v=>`<button type="button" data-stake-preset="${v}" aria-pressed="${v===TSU_DUEL_DEFAULT_STAKE}">${formatNileUnits(v)}</button>`).join('')}</div></fieldset>
      <label data-target-field>С кем играем<select name="target"><option value="">Выбери игрока</option></select></label>
      <p class="pvp-preview" data-preview></p><button type="submit" class="primary-button" data-create-button>Отправить предложение</button></form>
      <button type="button" class="primary-button pvp-new" data-new hidden>Предложить ещё игру</button>
      <section data-invites><h3>Открытые столы и приглашения</h3><div class="pvp-challenges" data-list></div></section>
      <p class="pvp-note">Ставка автора резервируется сразу, ставка соперника при принятии. Комиссия казино: 5% от общего банка. При ничьей или отмене до начала обе ставки возвращаются. При разрыве связи партия встаёт на паузу. На возвращение у каждого 60 секунд на всю партию.</p>`;
    this.dialog.append(this.body);document.body.append(this.dialog);this.moduleRoot=this.body.querySelector('[data-card-module]')!;
    registerGameChatDialog(this.dialog);
    this.body.querySelector<HTMLButtonElement>('[data-close]')!.onclick=()=>this.dialog.close();
    this.body.querySelector<HTMLButtonElement>('[data-wallet]')!.onclick=()=>{this.dialog.close();window.dispatchEvent(new Event('royal-open-wallet'));};
    this.body.querySelector<HTMLButtonElement>('[data-retry]')!.onclick=()=>this.client.retry();
    this.dialog.addEventListener('close',()=>{this.module?.destroy();this.module=undefined;this.moduleId='';this.scene.setLocked(!!document.querySelector('dialog[open]'));});
    const form=this.body.querySelector<HTMLFormElement>('[data-create]')!;
    const newOffer=()=>{this.boundTarget='';this.client.error='';this.message='';this.composing=true;this.update();};
    this.body.querySelector<HTMLButtonElement>('[data-new]')!.onclick=newOffer;
    form.addEventListener('input',()=>{this.preview();this.update();});
    form.querySelectorAll<HTMLButtonElement>('[data-stake-preset]').forEach(button=>button.onclick=()=>{(form.elements.namedItem('duelStake')as HTMLInputElement).value=button.dataset.stakePreset!;this.preview();});
    form.onsubmit=event=>{event.preventDefault();this.run(()=>{
      const gameId=(form.elements.namedItem('game')as HTMLSelectElement).value as PvpGameId;
      const targetId=this.boundTarget||(form.elements.namedItem('target')as HTMLSelectElement).value;
      if(targetId&&!this.client.snapshot?.people.some(p=>p.accountId===targetId&&p.available))throw Error(t('Игрок сейчас недоступен. Отправь предложение, когда он вернётся.'));
      if(gameId==='tsu-e-fa'){
        if(!targetId)throw Error(t('Выбери игрока для приглашения.'));
        this.client.send({id:crypto.randomUUID(),action:'invite',gameId,targetId,stakeUnits:(form.elements.namedItem('duelStake')as HTMLInputElement).value});return;
      }
      this.client.send({id:crypto.randomUUID(),action:'create',gameId,
        stakeUnits:usdtUnits((form.elements.namedItem('stake')as HTMLInputElement).value.trim().replace(',','.')),
        targetId:targetId||null});
    });};
    this.playerMenu=new PlayerDuelMenu(scene,this.client,account=>{
      this.boundTarget=account;this.composing=true;
      (form.elements.namedItem('game')as HTMLSelectElement).value='tsu-e-fa';
      (form.elements.namedItem('duelStake')as HTMLInputElement).value=TSU_DUEL_DEFAULT_STAKE;
      this.preview();this.show();
    });
    this.incoming.id='pvp-incoming';this.incoming.className='pvp-incoming';this.incoming.setAttribute('aria-labelledby','pvp-incoming-title');document.body.append(this.incoming);
    this.incoming.addEventListener('close',()=>this.scene.setLocked(!!document.querySelector('dialog[open]')));
    this.client.addEventListener('change',()=>this.update());
    window.addEventListener('royal-account',event=>{
      const account=(event as CustomEvent<string|null>).detail;
      if(account===this.client.accountId)return;
      this.playerMenu.reset();this.incoming.close();this.seenInvites.clear();this.autoOpened='';this.autoReady.clear();this.boundTarget='';this.composing=false;this.dialog.close();this.travelId='';this.openedId='';this.client.setAccount(account);
    });
    activities.pvpOpen=id=>{
      if(id==='piano')return false;
      const active=this.client.snapshot?.active;
      if(active?.status==='playing'&&active.gameId===id&&!isPvpSnapshotGame(id)){this.openPhysics(active);return true;}
      this.boundTarget='';this.composing=true;(form.elements.namedItem('game')as HTMLSelectElement).value=id;this.preview();this.show();return true;
    };
    this.tick=setInterval(()=>{this.playerMenu.tick();this.route();this.renderCountdown();this.offerIncoming();},250);this.preview();
  }
  updatePlayers(players:PlayerView[],self:string){this.playerMenu.update(players,self);}
  openPlayer(id:string){this.playerMenu.open(id);}
  private offerIncoming(){
    const invitation=this.client.snapshot?.challenges.find(c=>c.status==='open'&&c.targetId===this.client.accountId&&!this.seenInvites.has(c.id));
    if(this.incoming.open){const id=this.incoming.dataset.match;if(!this.client.snapshot?.challenges.some(c=>c.id===id&&c.status==='open'))this.incoming.close();return;}
    if(!invitation||document.querySelector('dialog[open]')||!this.client.connected)return;
    this.seenInvites.add(invitation.id);this.incoming.dataset.match=invitation.id;
    this.incoming.innerHTML=tr`<small>ПРЕДЛОЖЕНИЕ ИГРЫ</small><h2 id="pvp-incoming-title">${escape(t(PVP_GAMES[invitation.gameId]))}</h2><p>${escape(invitation.creatorName)} приглашает тебя сыграть${isDirectPvp(invitation)?tr` до ${invitation.targetWins??3} побед`:''}.</p><p>${isNegotiatedPvp(invitation)&&!invitation.offeredStake?t('Ставку от 0,10 USDT вы выберете вместе в окне дуэли. Деньги списываются только после двух подтверждений «Готово».'):isFreePvp(invitation)?t('Бесплатная игра. Без списаний и комиссии.'):tr`Ставка с каждого <strong>${money(invitation.stakeUnits)}</strong>.<br>Победителю ${money(invitation.payoutUnits)} · Комиссия ${money(invitation.feeUnits)} (5%).`}</p>${invitation.offeredStake?t('<p>Принимая предложение, ты подтверждаешь эту ставку на весь матч. Списание после загрузки игры у обоих.</p>'):''}<button type="button" data-accept>${invitation.offeredStake?tr`Играть за ${money(invitation.stakeUnits)}`:t('Принять приглашение')}</button><button type="button" data-decline>Отклонить</button><button type="button" data-later>Позже</button>`;
    this.incoming.querySelector<HTMLButtonElement>('[data-accept]')!.onclick=()=>{this.incoming.close();this.show();this.action('accept',invitation.id);};
    this.incoming.querySelector<HTMLButtonElement>('[data-decline]')!.onclick=()=>{this.incoming.close();this.action('cancel',invitation.id);};
    this.incoming.querySelector<HTMLButtonElement>('[data-later]')!.onclick=()=>this.incoming.close();
    this.scene.setLocked(true);this.incoming.showModal();
  }
  private run(action:()=>void){try{this.message='';action();}catch(error){this.message=error instanceof Error?error.message:t('Не удалось выполнить действие.');this.update();}}
  private show(){this.scene.setLocked(true);if(!this.dialog.open)this.dialog.showModal();this.update();}
  private preview(){
    const tsu=this.body.querySelector<HTMLSelectElement>('[name=game]')!.value==='tsu-e-fa';
    const input=this.body.querySelector<HTMLInputElement>('[name=stake]')!;input.disabled=tsu;input.required=!tsu;
    this.body.querySelector<HTMLElement>('[data-stake-field]')!.hidden=tsu;
    this.body.querySelector<HTMLElement>('[data-duel-stakes]')!.hidden=!tsu;
    const first=this.body.querySelector<HTMLOptionElement>('[name=target] option')!;first.textContent=tsu?t('Выбери игрока'):t('Открытый стол для любого игрока');
    const stake=this.body.querySelector<HTMLInputElement>('[name=duelStake]')!.value;
    this.body.querySelectorAll<HTMLButtonElement>('[data-stake-preset]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.stakePreset===stake)));
    if(tsu){const payout=tsuDuelPayout(stake);this.body.querySelector('[data-preview]')!.innerHTML=tr`Победителю <strong>${money(payout.payoutUnits)}</strong> · Комиссия ${money(payout.feeUnits)} (5%).<br>До 2 побед. Одна ставка на матч. Списание после принятия.`;return;}
    try{const stake=usdtUnits(this.body.querySelector<HTMLInputElement>('[name=stake]')!.value.trim().replace(',','.')),payout=pvpPayout(stake);
      if(!validVirtualPvpStake(stake))throw Error();
      this.body.querySelector('[data-preview]')!.textContent=tr`Оба ставят по ${money(stake)}. Банк ${money(payout.potUnits)}. Победителю ${money(payout.payoutUnits)}, казино ${money(payout.feeUnits)}.`;
    }catch{this.body.querySelector('[data-preview]')!.textContent=t('Ставка от 1 до 500 USDT с шагом 0,10 USDT.');}
  }
  private action(action:'accept'|'cancel'|'ready'|'resign',id:string){this.run(()=>this.client.send({id:crypto.randomUUID(),action,challengeId:id}));}
  private update(){
    const snapshot=this.client.snapshot,c=snapshot?.active,self=this.client.accountId,busy=!!this.client.pending;
    if(c?.offeredStake&&(!this.client.connected||c.disconnected.length))this.autoReady.delete(c.id);
    if(c&&['open','arriving','playing'].includes(c.status))this.composing=false;
    const direct=!!c&&isDirectPvp(c);
    const negotiated=!!c&&isNegotiatedPvp(c);this.dialog.dataset.negotiated=String(negotiated);
    const directView=direct&&!this.composing;
    this.dialog.dataset.direct=String(directView);
    this.body.querySelector('#pvp-title')!.textContent=this.composing||!c?t('Предложить игру'):t(PVP_GAMES[c.gameId]);
    if(c&&direct&&['arriving','playing'].includes(c.status)&&this.autoOpened!==c.id){this.autoOpened=c.id;this.incoming.close();this.show();return;}
    if(c?.status==='arriving'&&!this.packages.has(c.id)){
      const id=c.id;this.packages.set(id,'loading');void prepareGameModule(c.gameId).then(ready=>{this.packages.set(id,ready?'ready':'failed');this.update();});
    }
    if(c&&['finished','cancelled'].includes(c.status)&&!isPvpSnapshotGame(c.gameId)&&this.openedId===c.id){this.openedId='';this.activities.closeWager();this.show();return;}
    const hasView=!!(snapshot?.cards||snapshot?.tsuEFa);
    const showModule=!this.composing&&!!c&&hasView&&(c.status==='playing'||negotiated&&!c.offeredStake&&c.status==='arriving'||c.gameId==='tsu-e-fa'&&['finished','cancelled'].includes(c.status));
    this.dialog.toggleAttribute('data-game-chat-suspended',!showModule);
    this.dialog.dataset.phase=c?.status??'lobby';this.dialog.dataset.cards=String(showModule);
    this.moduleRoot.hidden=!showModule;
    this.button.hidden=!self;
    this.button.textContent=c&&['open','arriving','playing'].includes(c.status)?t('Мой поединок'):t('Поединки')+`${snapshot?.challenges.some(c=>c.status==='open'&&c.creatorId!==self)?t(' · Есть вызовы'):''}`;
    // The lobby always sends the test balance. A page that shows the money of the cashier neither takes it over nor offers stakes from it.
    const cash=cashGamesShown(),wallet=cash?undefined:snapshot?.wallet;
    if(wallet&&self&&validVirtualPvpWallet(wallet))demoWallet.acceptExternalWallet(self,wallet.wallet);
    this.body.querySelector('[data-balance]')!.textContent=wallet?.state==='assigned'?money(wallet.balanceUnits):cash?t(PLAY_ONLY):t('Кошелёк не подключён');
    this.body.querySelector('[data-reserved]')!.textContent=wallet?.state==='assigned'&&wallet.reservedUnits&&wallet.reservedUnits!=='0'?t('В ставках: ')+money(wallet.reservedUnits):'';
    this.body.querySelector('[data-message]')!.textContent=t(this.message||this.client.error)||(!this.client.connected?t('Нет связи с залом. Действия сохраняются до повторной проверки.'):busy?t('Действие отправлено. Дождись подтверждения.'):'');
    this.body.querySelector<HTMLButtonElement>('[data-retry]')!.hidden=!busy;
    const form=this.body.querySelector<HTMLFormElement>('[data-create]')!,active=!!c&&['open','arriving','playing'].includes(c.status);
    form.hidden=active||!this.composing&&!!c;this.body.querySelector<HTMLElement>('[data-invites]')!.hidden=active||!!this.boundTarget||showModule;
    this.body.querySelector<HTMLElement>('[data-new]')!.hidden=active||this.composing||!c;
    this.body.querySelector<HTMLElement>('.pvp-note')!.hidden=active||!!this.boundTarget||showModule||(form.elements.namedItem('game')as HTMLSelectElement).value==='tsu-e-fa';
    const target=this.boundTarget||(form.elements.namedItem('target')as HTMLSelectElement).value;
    const person=snapshot?.people.find(p=>p.accountId===this.boundTarget);
    this.body.querySelector<HTMLElement>('[data-target-field]')!.hidden=!!this.boundTarget;
    const recipient=this.body.querySelector<HTMLElement>('[data-recipient]')!;recipient.hidden=!this.boundTarget;recipient.textContent=person?tr`Соперник: ${person.name}${person.available?'':t(' · сейчас занят')}`:t('Игрок сейчас недоступен');
    form.querySelector<HTMLButtonElement>('[data-create-button]')!.disabled=busy||!this.client.connected||wallet?.state!=='assigned'||!wallet.ready||!!this.boundTarget&&!person?.available||!target&&(form.elements.namedItem('game')as HTMLSelectElement).value==='tsu-e-fa';
    const select=form.elements.namedItem('target')as HTMLSelectElement,selected=select.value;
    const options=`<option value="">${(form.elements.namedItem('game')as HTMLSelectElement).value==='tsu-e-fa'?t('Выбери игрока'):t('Открытый стол для любого игрока')}</option>`+(snapshot?.people??[]).map(p=>`<option value="${escape(p.accountId)}" ${!p.available?'disabled':''}>${escape(p.name)}${!p.available?t(' · занят'):''}</option>`).join('');
    if(select.innerHTML!==options){select.innerHTML=options;select.value=Array.from(select.options).some(o=>o.value===selected)?selected:'';}
    const panel=this.body.querySelector<HTMLElement>('[data-active]')!;panel.hidden=!c||this.composing;
    if(c){
      const opponent=c.creatorId===self?c.opponentName||t('Ожидаем соперника'):c.creatorName;
      const free=isFreePvp(c);
      const reason=c.status==='finished'?c.winnerId===null?free?t('Ничья.'):t('Ничья. Ставка возвращена.'):c.winnerId===self?free?t('Ты победил.'):tr`Ты победил. Начислено ${money(c.payoutUnits)}.`:t('Соперник победил.'):c.status==='cancelled'?negotiated?c.reason==='cancel'||c.reason==='expired'?t('Дуэль отменена. Деньги не списаны.'):t('Матч отменён.'):free?t('Приглашение отменено.'):t('Средства возвращены на общий баланс.'):'';
      const html=`<div><h3>${escape(t(PVP_GAMES[c.gameId]))}</h3><span>${escape(opponent)}</span></div><strong>${direct&&c.status==='arriving'?t('Подготавливаем дуэль'):free&&c.status==='cancelled'?t('Приглашение отменено'):states[c.status]}</strong><p>${free?t('Бесплатная игра · Без комиссии'):tr`Ставка ${money(c.stakeUnits)} · Банк ${money(c.potUnits)} · Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)} (5%)`}${direct?tr` · До ${c.targetWins??3} побед`:''}</p>
        <p data-countdown></p>${c.disconnected.length?t('<p>Связь с участником прервалась. Ожидаем возвращения.</p>'):''}<p>${escape(reason)}</p><div class="pvp-active-actions">
        ${c.status==='open'||c.status==='arriving'?tr`<button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отменить вызов</button>`:''}
        ${c.status==='arriving'?`${direct?'':tr`<button type="button" data-route>Идти к столу</button><button type="button" class="primary-button" data-pvp-action="ready" data-id="${c.id}" ${busy||c.ready.includes(self!)||this.packages.get(c.id)!=='ready'?'disabled':''}>${c.ready.includes(self!)?t('Готовность подтверждена'):this.packages.get(c.id)==='ready'?t('Я готов за столом'):t('Подготавливаем игру…')}</button>`}${this.packages.get(c.id)==='failed'?t('<button type="button" data-prepare>Повторить загрузку игры</button>'):''}`:''}
        ${c.status==='playing'?tr`${!isPvpSnapshotGame(c.gameId)?t('<button type="button" class="primary-button" data-open-table>Открыть стол</button>'):''}<button type="button" data-pvp-action="resign" data-id="${c.id}" ${busy?'disabled':''}>Сдаться</button>`:''}</div>`;
      const panelHtml=c.offeredStake&&c.status==='arriving'?tr`<h3>Предложение принято</h3><p>Подготавливаем игру у обоих игроков. Ставка с каждого ${money(c.stakeUnits)}.</p><p data-countdown></p>${this.client.error||this.packages.get(c.id)==='failed'?t('<button type="button" data-prepare>Повторить подготовку</button>'):''}<button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отменить игру</button>`:c.status==='open'?tr`<small>ПРЕДЛОЖЕНИЕ ОТПРАВЛЕНО</small><h3>Ждём ответа${c.targetId?` · ${escape(snapshot?.people.find(p=>p.accountId===c.targetId)?.name??t('соперника'))}`:''}</h3><p><strong>${escape(t(PVP_GAMES[c.gameId]))} · ${money(c.stakeUnits)} с каждого</strong></p><p>${negotiated&&!c.offeredStake?t('Условия вы выберете вместе в окне игры.'):tr`Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)} (5%).`}${negotiated?t(' Деньги пока не списаны.'):''}</p><p data-countdown></p><button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отозвать предложение</button>`:html;
      if(panel.dataset.render!==panelHtml){panel.innerHTML=panelHtml;panel.dataset.render=panelHtml;}
      const route=panel.querySelector<HTMLButtonElement>('[data-route]');if(route)route.onclick=()=>{this.travelId=c.id;this.routeHall='';this.arrivedId='';this.dialog.close();this.route();};
      const open=panel.querySelector<HTMLButtonElement>('[data-open-table]');if(open)open.onclick=()=>this.openPhysics(c);
      const prepare=panel.querySelector<HTMLButtonElement>('[data-prepare]');if(prepare)prepare.onclick=()=>{this.packages.delete(c.id);this.autoReady.delete(c.id);this.update();};
      if(c.offeredStake&&c.status==='arriving'&&!c.disconnected.length&&this.packages.get(c.id)==='ready'&&!busy&&this.client.connected&&!c.ready.includes(self!)&&!this.autoReady.has(c.id)){
        this.autoReady.add(c.id);queueMicrotask(()=>{if(this.client.snapshot?.active?.id===c.id&&this.client.snapshot.active.status==='arriving'&&!this.client.pending)this.run(()=>this.client.send({id:crypto.randomUUID(),action:'duel-ready',challengeId:c.id,termsRevision:c.termsRevision??0}));else this.autoReady.delete(c.id);});
      }
      if(c.status==='arriving'&&!direct&&this.travelId!==c.id){this.travelId=c.id;this.routeHall='';this.dialog.close();}
      if(c.status==='arriving'&&direct&&!negotiated&&this.packages.get(c.id)==='ready'&&!busy&&this.client.connected&&!c.ready.includes(self!)&&!this.autoReady.has(c.id)){
        this.autoReady.add(c.id);queueMicrotask(()=>{if(this.client.snapshot?.active?.id===c.id&&this.client.snapshot.active.status==='arriving'&&!this.client.pending)this.action('ready',c.id);else this.autoReady.delete(c.id);});
      }
      if(c.status==='playing'&&!isPvpSnapshotGame(c.gameId)&&this.openedId!==c.id){this.openedId=c.id;this.openPhysics(c);}
      if(showModule&&isPvpSnapshotGame(c.gameId)&&this.dialog.open){
        if(this.moduleId!==c.id){this.module?.destroy();this.moduleId=c.id;
          this.module=new IndependentGameUI(this.moduleRoot,c.gameId,{pvp:{get:()=>this.client.snapshot,busy:()=>!!this.client.pending,
            now:()=>this.client.now(),
            terms:(stakeUnits,termsRevision)=>this.run(()=>this.client.send({id:crypto.randomUUID(),action:'terms',challengeId:c.id,stakeUnits,termsRevision})),
            ready:(termsRevision,ready)=>this.run(()=>this.client.send({id:crypto.randomUUID(),action:ready?'duel-ready':'unready',challengeId:c.id,termsRevision})),
            cancel:()=>this.action(this.client.snapshot?.active?.status==='playing'?'resign':'cancel',c.id),
            subscribe:callback=>{this.client.addEventListener('change',callback);return()=>this.client.removeEventListener('change',callback);},
            move:move=>this.run(()=>this.client.send({id:crypto.randomUUID(),action:'move',challengeId:c.id,revision:(this.client.snapshot!.tsuEFa??this.client.snapshot!.cards)!.revision,move}))}});
        }
      }else if(this.module&&(!showModule||!this.dialog.open)){this.module.destroy();this.module=undefined;this.moduleId='';}
    }
    const invitations=snapshot?.challenges.filter(item=>item.status==='open'&&item.creatorId!==self)??[];
    const list=this.body.querySelector<HTMLElement>('[data-list]')!,listHtml=invitations.length?invitations.map(item=>tr`<article><div><strong>${escape(t(PVP_GAMES[item.gameId]))}</strong><span>${escape(item.creatorName)}${item.targetId?t(' · Приглашает тебя'):''}</span></div><p>${isFreePvp(item)?t('Бесплатная игра · Без комиссии'):tr`Ставка ${money(item.stakeUnits)} · Победителю ${money(item.payoutUnits)}`}${isDirectPvp(item)?tr` · До ${item.targetWins??3} побед`:''}</p><button type="button" class="primary-button" data-pvp-action="accept" data-id="${item.id}" ${busy?'disabled':''}>Принять приглашение</button>${item.targetId?tr`<button type="button" data-pvp-action="cancel" data-id="${item.id}">Отклонить</button>`:''}</article>`).join(''):t('<p class="pvp-empty">Пока нет открытых вызовов. Создай свой стол или пригласи игрока.</p>');
    if(list.dataset.render!==listHtml){list.innerHTML=listHtml;list.dataset.render=listHtml;}
    this.body.querySelectorAll<HTMLButtonElement>('[data-pvp-action]').forEach(button=>button.onclick=()=>this.action(button.dataset.pvpAction as 'accept'|'cancel'|'ready'|'resign',button.dataset.id!));
    this.renderCountdown();
  }
  private renderCountdown(){const c=this.client.snapshot?.active,output=this.body.querySelector('[data-countdown]');if(!c||!output)return;
    const away=c.status==='playing'&&c.disconnected.length?Math.min(...c.disconnected.map(row=>row.until)):0;
    if(away){output.textContent=tr`Партия на паузе. Осталось на возвращение: ${Math.max(0,Math.ceil((away-this.client.now())/1000))} сек.`;return;}
    const remaining=Math.max(0,Math.ceil((c.expiresAt-this.client.now())/1000));output.textContent=c.status==='open'?tr`На принятие вызова: ${remaining} сек.`:c.status==='arriving'?(isDirectPvp(c)?t('На подготовку игры'):t('На встречу за столом'))+tr`: ${remaining} сек.`:c.status==='playing'&&isPvpSnapshotGame(c.gameId)?(c.gameId==='tsu-e-fa'?t('На выбор обоих'):t('На ход'))+tr`: ${remaining} сек.`:'';}
  private openPhysics(c:PvpChallenge){
    this.dialog.close();const shell=this.activities.openWager(c.gameId as ActivityId);if(!shell)return;
    const bar=document.createElement('div');bar.className='pvp-wager-bar';bar.textContent=tr`Банк ${money(c.potUnits)} · Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)}`;
    const surrender=document.createElement('button');surrender.type='button';surrender.textContent=t('Сдаться');surrender.onclick=()=>this.action('resign',c.id);bar.append(surrender);
    shell.querySelector('.game-chat-game')?.prepend(bar);
  }
  private route(){
    const c=this.client.snapshot?.active;if(!c||isDirectPvp(c)||c.id!==this.travelId||c.status!=='arriving'){this.travelId='';return;}
    if(this.dialog.open||document.querySelector('dialog[open]'))return;
    const targetHall=activityHall(c.gameId),entry=pvpSeat(c.gameId,c.creatorId===this.client.accountId?0:1);
    const distance=this.scene.hall===targetHall?Math.hypot(this.scene.player.x-entry.x,this.scene.player.y-entry.y):Infinity;
    // The table window opens once on arrival. Reopening it every tick locked both players at the table when they did not want to play.
    if(distance<60){if(this.arrivedId!==c.id){this.arrivedId=c.id;this.show();}return;}
    if(this.arrivedId===c.id&&distance>120)this.arrivedId='';
    if(this.routeHall===this.scene.hall)return;this.routeHall=this.scene.hall;
    if(this.scene.hall===targetHall){this.scene.goTo(entry);return;}
    const queue:{hall:HallId;path:HallId[]}[]=[{hall:this.scene.hall,path:[]}],seen=new Set<HallId>();
    while(queue.length){const next=queue.shift()!;if(seen.has(next.hall))continue;seen.add(next.hall);
      if(next.hall===targetHall){this.scene.approachFloor(next.path[0]);break;}
      for(const link of hallLinks(next.hall))queue.push({hall:link.target,path:[...next.path,link.target]});
    }
  }
  destroy(){clearInterval(this.tick);this.playerMenu.destroy();this.incoming.close();this.incoming.remove();this.module?.destroy();this.dialog.close();this.dialog.remove();this.button.remove();}
}
