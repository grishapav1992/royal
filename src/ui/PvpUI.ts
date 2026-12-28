import { PvpClient } from '../network/PvpClient';
import { type ActivityId } from '../shared/activities';
import { PVP_GAMES, isPvpSnapshotGame, isDeferredPvp, isDirectPvp, isFreePvp, isInstantPvp, isNegotiatedPvp, isTableOffer, matchSeat, pvpPayout, validVirtualPvpWallet, validVirtualPvpStake, type PvpChallenge, type PvpGameId, type PvpRequest } from '../shared/pvp';
import { activityHall, hallLinks, type HallId, type PlayerView } from '../shared/world';
import type { TsuEFaTarget } from '../shared/tsuEFa';
import type { TableSeat } from '../shared/gameTables';
import { PlayerMenu } from './PlayerMenu';
import { PlayerInvites, type TableTrip } from './PlayerInvites';
import { TableMenu } from './TableMenu';
import { stakeText } from './pvpIcons';
import { formatNileUnits } from '../shared/nileWallet';
import { usdtUnits } from '../shared/cryptoWallet';
import { demoWallet } from '../wallet/WalletClient';
import { cashGamesShown } from '../network/apiBase';
import { followGameLabels } from './GameMoneyLabels';
import { clubMoney as money, clubText, clubWallet, largestStake, sameMoney, stakeRange } from './clubMoney';
import { IndependentGameUI } from '../modules/IndependentGameUI';
import type { RoomScene } from '../game/RoomScene';
import type { ActivitiesUI } from './ActivitiesUI';
import { registerGameChatDialog } from './GameChat';
import './pvp.css';
import './pvp-invitations.css';
import {pvpSeat} from '../shared/pvpSeats';
import {prepareGameModule} from '../modules/GameModulePreparation';
import { TSU_DUEL_STAKES, TSU_DUEL_DEFAULT_STAKE, tsuDuelPayout } from '../shared/tsuDuel';
import { t, tr } from '../i18n/index';

const escape=(value:unknown)=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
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
  private playerMenu:PlayerMenu;private tableMenu:TableMenu;private playing=false;private invites:PlayerInvites;private noticed='';private offered='';
  private autoOpened='';private autoReady=new Set<string>();private readyAt=-Infinity;private askedAt=-Infinity;private composing=false;
  private tick:ReturnType<typeof setInterval>;
  constructor(private scene:RoomScene,private activities:ActivitiesUI,transport:(value:PvpRequest)=>boolean){
    this.client=new PvpClient(transport);
    this.button.id='pvp-button';this.button.type='button';this.button.hidden=true;this.button.className='wallet-button';this.button.textContent=t('Поединки');
    this.button.onclick=()=>this.show();document.querySelector('.profile')!.prepend(this.button);
    this.dialog.id='pvp-dialog';this.dialog.className='pvp-dialog';this.dialog.setAttribute('aria-labelledby','pvp-title');this.dialog.setAttribute('data-game-chat-suspended','');
    this.body.className='pvp-content';this.body.innerHTML=tr`<header class="pvp-heading"><div><small>ROYAL · 1 НА 1</small><h2 id="pvp-title">Поединки</h2></div><button type="button" data-close aria-label="Вернуться в зал">×</button></header>
      <div class="pvp-balance"><span>Общий баланс</span><strong data-balance>…</strong><small data-reserved></small><button type="button" data-wallet>Пополнить USDT</button></div>
      <p class="pvp-message" role="status" data-message></p><button type="button" class="primary-button" data-retry hidden>Проверить отправленное действие</button>
      <section class="pvp-active" data-active hidden></section><div data-answer></div><div data-card-module></div><div class="pvp-active-actions pvp-rematch" data-module-rematch hidden></div>
      <form class="pvp-create" data-create><label>Игра<select name="game">${Object.entries(PVP_GAMES).map(([id,name])=>`<option value="${id}" ${id==='tsu-e-fa'?'selected':''}>${t(name)}</option>`).join('')}</select></label>
      <label data-stake-field>Ставка с каждого, USDT<input name="stake" inputmode="decimal" type="text" value="0,10" required autocomplete="off"></label>
      <fieldset class="pvp-stakes" data-duel-stakes><legend>Ставка с каждого, USDT</legend><input type="hidden" name="duelStake" value="${TSU_DUEL_DEFAULT_STAKE}"><div>${TSU_DUEL_STAKES.map(v=>`<button type="button" data-stake-preset="${v}" aria-pressed="${v===TSU_DUEL_DEFAULT_STAKE}">${formatNileUnits(v)}</button>`).join('')}</div></fieldset>
      <label data-target-field>С кем играем<select name="target"><option value="">Открытый стол для любого игрока</option></select></label>
      <p class="pvp-preview" data-preview></p><button type="submit" class="primary-button" data-create-button>Отправить предложение</button></form>
      <button type="button" class="primary-button pvp-new" data-new hidden>Предложить ещё игру</button>
      <section data-invites><h3>Открытые столы и приглашения</h3><div class="pvp-challenges" data-list></div></section>
      <p class="pvp-note">Деньги списываются у обоих сразу, когда игра начнётся. Вызов за столом виден всем и ждёт 10 минут, пока ты на этаже этого стола. В шахматах, бильярде и аэрохоккее у каждой пары свой стол: пока все столы заняты, нового соперника не позвать. Комиссия казино: 5% от общего банка. При ничьей или отмене до начала обе ставки возвращаются. При разрыве связи партия встаёт на паузу. На возвращение у каждого 60 секунд на всю партию.</p>`;
    this.dialog.append(this.body);document.body.append(this.dialog);this.moduleRoot=this.body.querySelector('[data-card-module]')!;
    registerGameChatDialog(this.dialog);
    this.body.querySelector<HTMLButtonElement>('[data-close]')!.onclick=()=>this.dialog.close();
    this.body.querySelector<HTMLButtonElement>('[data-wallet]')!.onclick=()=>{this.dialog.close();window.dispatchEvent(new Event('royal-open-wallet'));};
    this.body.querySelector<HTMLButtonElement>('[data-retry]')!.onclick=()=>this.client.retry();
    this.dialog.addEventListener('close',()=>{this.module?.destroy();this.module=undefined;this.moduleId='';this.scene.setLocked(!!document.querySelector('dialog[open]'));});
    const form=this.body.querySelector<HTMLFormElement>('[data-create]')!;
    const newOffer=()=>{this.client.error='';this.message='';this.composing=true;this.update();};
    this.body.querySelector<HTMLButtonElement>('[data-new]')!.onclick=newOffer;
    form.addEventListener('input',()=>{this.preview();this.update();});
    form.querySelectorAll<HTMLButtonElement>('[data-stake-preset]').forEach(button=>button.onclick=()=>{(form.elements.namedItem('duelStake')as HTMLInputElement).value=button.dataset.stakePreset!;this.preview();});
    form.onsubmit=event=>{event.preventDefault();this.run(()=>{
      const gameId=(form.elements.namedItem('game')as HTMLSelectElement).value as PvpGameId;
      const targetId=(form.elements.namedItem('target')as HTMLSelectElement).value;
      if(targetId&&!this.client.snapshot?.people.some(p=>p.accountId===targetId&&p.available))throw Error(t('Игрок сейчас недоступен. Отправь предложение, когда он вернётся.'));
      if(!targetId&&activityHall(gameId)!==this.scene.hall)throw Error(t('Открытый вызов ждёт за столом. Сначала приди на этаж, где стоит этот стол.'));
      const stakeUnits=gameId==='tsu-e-fa'?(form.elements.namedItem('duelStake')as HTMLInputElement).value
        :usdtUnits((form.elements.namedItem('stake')as HTMLInputElement).value.trim().replace(',','.'));
      this.invite(targetId||null,gameId,stakeUnits);
    });};
    this.playerMenu=new PlayerMenu(scene,this.client,(account,gameId,stakeUnits)=>this.run(()=>this.invite(account,gameId,stakeUnits)));
    this.tableMenu=new TableMenu(scene,this.client,{wait:(gameId,stakeUnits,table)=>this.run(()=>this.invite(null,gameId,stakeUnits,table)),play:id=>this.action('accept',id),withdraw:id=>this.action('cancel',id)});
    this.invites=new PlayerInvites(scene,this.client,{accept:id=>this.action('accept',id),cancel:id=>this.action('cancel',id),playing:()=>this.playing,
      go:()=>this.goToSeat(),trip:()=>this.trip(),
      resultHost:()=>this.dialog.open&&!this.composing&&['finished','cancelled'].includes(this.client.snapshot?.active?.status??'')?this.body.querySelector<HTMLElement>('[data-answer]'):null});
    followGameLabels(demoWallet,[this.dialog,this.invites.card,this.invites.pill]);
    this.client.addEventListener('change',()=>this.update());
    window.addEventListener('royal-account',event=>{
      const account=(event as CustomEvent<string|null>).detail;
      if(account===this.client.accountId)return;
      this.playerMenu.reset();this.tableMenu.close();this.invites.reset();this.autoOpened='';this.offered='';this.autoReady.clear();this.composing=false;this.dialog.close();this.travelId='';this.openedId='';this.client.setAccount(account);
    });
    activities.pvpOpen=(id,keyboard,table)=>{
      if(id==='piano')return false;
      const active=this.client.snapshot?.active;
      if(active?.status==='playing'&&active.gameId===id&&!isPvpSnapshotGame(id)){this.openPhysics(active);return true;}
      if(active?.status==='arriving'&&active.table){this.goToSeat();return true;}
      if(active&&['arriving','playing'].includes(active.status))this.show();else this.tableMenu.open(id as PvpGameId,keyboard,table);
      return true;
    };
    this.tick=setInterval(()=>{this.playerMenu.tick();this.tableMenu.tick();this.route();this.renderCountdown();this.invites.tick();},250);this.preview();
  }
  updatePlayers(players:PlayerView[],self:string){this.playing=!!players.find(p=>p.id===self)?.playing;this.playerMenu.update(players,self);this.tableMenu.update(players,self);}
  setLateTables(tables:readonly string[]){this.scene.tableStatus.late=tables;}
  openPlayer(id:string){this.playerMenu.open(id);}
  private invite(targetId:string|null,gameId:PvpGameId,stakeUnits:string,table?:string){this.client.send({id:crypto.randomUUID(),action:'invite',gameId,targetId,stakeUnits,...(table?{table}:{})});}
  /** With the window closed nothing else would tell the player why an action failed. */
  private noticeError(){
    const text=this.message||this.client.error;if(text===this.noticed)return;this.noticed=text;
    if(text&&!this.dialog.open)this.scene.onNotice(clubText(t(text)));
  }
  private opponent(c:PvpChallenge){return c.creatorId===this.client.accountId?c.opponentId:c.creatorId;}
  private rematchButton(c:PvpChallenge){
    if(c.status!=='finished'||isFreePvp(c)||this.invites.incoming()?.creatorId===this.opponent(c)||!this.client.snapshot?.people.some(p=>p.accountId===this.opponent(c)))return '';
    return tr`<button type="button" class="primary-button" data-rematch ${this.client.pending?'disabled':''}>Ещё раз за ${stakeText(c.stakeUnits)}</button> <button type="button" data-hall>В зал</button>`;
  }
  private bindRematch(root:HTMLElement,c:PvpChallenge){
    const button=root.querySelector<HTMLButtonElement>('[data-rematch]');if(button)button.onclick=()=>this.run(()=>this.invite(this.opponent(c)!,c.gameId,c.stakeUnits));
    const hall=root.querySelector<HTMLButtonElement>('[data-hall]');if(hall)hall.onclick=()=>this.dialog.close();
  }
  private run(action:()=>void){try{this.message='';action();}catch(error){this.message=error instanceof Error?error.message:t('Не удалось выполнить действие.');this.update();}}
  private show(){this.scene.setLocked(true);if(!this.dialog.open)this.dialog.showModal();this.update();}
  private preview(){
    const tsu=this.body.querySelector<HTMLSelectElement>('[name=game]')!.value==='tsu-e-fa';
    const input=this.body.querySelector<HTMLInputElement>('[name=stake]')!;input.disabled=tsu;input.required=!tsu;
    this.body.querySelector<HTMLElement>('[data-stake-field]')!.hidden=tsu;
    this.body.querySelector<HTMLElement>('[data-duel-stakes]')!.hidden=!tsu;
    const stake=this.body.querySelector<HTMLInputElement>('[name=duelStake]')!.value;
    this.body.querySelectorAll<HTMLButtonElement>('[data-stake-preset]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.stakePreset===stake)));
    if(tsu){const payout=tsuDuelPayout(stake);this.body.querySelector('[data-preview]')!.innerHTML=tr`Победителю <strong>${money(payout.payoutUnits)}</strong> · Комиссия ${money(payout.feeUnits)} (5%).<br>До 2 побед. Одна ставка на матч. Списание после принятия.`;return;}
    try{const stake=usdtUnits(this.body.querySelector<HTMLInputElement>('[name=stake]')!.value.trim().replace(',','.')),payout=pvpPayout(stake);
      const most=largestStake();if(!validVirtualPvpStake(stake)||most!==undefined&&BigInt(stake)>most)throw Error();
      this.body.querySelector('[data-preview]')!.textContent=tr`Оба ставят по ${money(stake)}. Банк ${money(payout.potUnits)}. Победителю ${money(payout.payoutUnits)}, казино ${money(payout.feeUnits)}.`;
    }catch{this.body.querySelector('[data-preview]')!.textContent=stakeRange();}
  }
  private action(action:'accept'|'cancel'|'ready'|'resign',id:string){this.run(()=>this.client.send({id:crypto.randomUUID(),action,challengeId:id}));}
  /** The page shows the other balance now. */
  moneyChanged(){this.update();}
  private update(){
    const snapshot=this.client.snapshot,c=snapshot?.active,self=this.client.accountId,busy=!!this.client.pending;
    if(c?.offeredStake&&(!this.client.connected||c.disconnected.length))this.autoReady.delete(c.id);
    if(c&&['open','arriving','playing'].includes(c.status))this.composing=false;
    const direct=!!c&&isInstantPvp(c);
    this.noticeError();
    // The answer is awaited in the hall, so the window gets out of the way once.
    if(c?.status==='open'&&c.offeredStake&&c.creatorId===self&&this.offered!==c.id){this.offered=c.id;if(this.dialog.open)this.dialog.close();}
    const negotiated=!!c&&isNegotiatedPvp(c);this.dialog.dataset.negotiated=String(negotiated);
    const directView=direct&&!this.composing;
    this.dialog.dataset.direct=String(directView);
    this.body.querySelector('#pvp-title')!.textContent=this.composing||!c?t('Предложить игру'):t(PVP_GAMES[c.gameId]);
    if(c&&direct&&['arriving','playing'].includes(c.status)&&this.autoOpened!==c.id){this.autoOpened=c.id;this.show();return;}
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
    this.button.textContent=c&&['open','arriving','playing'].includes(c.status)?t('Мой поединок'):t('Поединки')+`${snapshot?.challenges.some(c=>c.status==='open'&&c.creatorId!==self&&!snapshot.otherBalance?.includes(c.id))?t(' · Есть вызовы'):''}`;
    // The hall may already count the money of the cashier, or not yet: the page takes over and offers only the balance it shows.
    const wallet=clubWallet(snapshot);
    if(self&&snapshot&&!sameMoney(snapshot)&&performance.now()-this.askedAt>5_000){this.askedAt=performance.now();void demoWallet.refresh();}
    if(wallet&&self&&validVirtualPvpWallet(wallet))demoWallet.acceptExternalWallet(self,wallet.wallet);
    this.body.querySelector('[data-balance]')!.textContent=wallet?.state==='assigned'?money(wallet.balanceUnits):snapshot&&!wallet?'…':t('Кошелёк не подключён');
    this.body.querySelector('[data-reserved]')!.textContent=wallet?.state==='assigned'&&wallet.reservedUnits&&wallet.reservedUnits!=='0'?t('В ставках: ')+money(wallet.reservedUnits):'';
    this.body.querySelector('[data-message]')!.textContent=t(this.message||this.client.error)||(!this.client.connected?t('Нет связи с залом. Действия сохраняются до повторной проверки.'):busy?t('Действие отправлено. Дождись подтверждения.'):'');
    this.body.querySelector<HTMLButtonElement>('[data-retry]')!.hidden=!busy;
    const form=this.body.querySelector<HTMLFormElement>('[data-create]')!,active=!!c&&['open','arriving','playing'].includes(c.status);
    form.hidden=active||!this.composing&&!!c;this.body.querySelector<HTMLElement>('[data-invites]')!.hidden=active||showModule;
    this.body.querySelector<HTMLElement>('[data-new]')!.hidden=active||this.composing||!c;
    this.body.querySelector<HTMLElement>('.pvp-note')!.hidden=active||showModule;
    form.querySelector<HTMLButtonElement>('[data-create-button]')!.disabled=busy||!this.client.connected||wallet?.state!=='assigned'||!wallet.ready;
    const select=form.elements.namedItem('target')as HTMLSelectElement,selected=select.value;
    const options=`<option value="">${t('Открытый стол для любого игрока')}</option>`+(snapshot?.people??[]).map(p=>`<option value="${escape(p.accountId)}" ${!p.available?'disabled':''}>${escape(p.name)}${!p.available?t(' · занят'):''}</option>`).join('');
    if(select.innerHTML!==options){select.innerHTML=options;select.value=Array.from(select.options).some(o=>o.value===selected)?selected:'';}
    const panel=this.body.querySelector<HTMLElement>('[data-active]')!;panel.hidden=!c||this.composing;
    if(c){
      const opponent=c.creatorId===self?c.opponentName||t('Ожидаем соперника'):c.creatorName;
      const free=isFreePvp(c);
      const reason=c.status==='finished'?c.winnerId===null?free?t('Ничья.'):t('Ничья. Ставка возвращена.'):c.winnerId===self?free?t('Ты победил.'):tr`Ты победил. Начислено ${money(c.payoutUnits)}.`:t('Соперник победил.'):c.status==='cancelled'?isDeferredPvp(c)&&(negotiated||['cancel','expired','left'].includes(c.reason))?['cancel','expired','left'].includes(c.reason)?t('Игра отменена. Деньги не списаны.'):t('Матч отменён.'):free?t('Приглашение отменено.'):t('Средства возвращены на общий баланс.'):'';
      const html=`<div><h3>${escape(t(PVP_GAMES[c.gameId]))}</h3><span>${escape(opponent)}</span></div><strong>${direct&&c.status==='arriving'?t('Подготавливаем игру'):free&&c.status==='cancelled'?t('Приглашение отменено'):states[c.status]}</strong><p>${free?t('Бесплатная игра · Без комиссии'):tr`Ставка ${money(c.stakeUnits)} · Банк ${money(c.potUnits)} · Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)} (5%)`}${isDirectPvp(c)?tr` · До ${c.targetWins??3} побед`:''}</p>
        <p data-countdown></p>${c.disconnected.length?t('<p>Связь с участником прервалась. Ожидаем возвращения.</p>'):''}<p>${escape(reason)}</p><div class="pvp-active-actions">
        ${c.status==='open'||c.status==='arriving'?tr`<button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отменить вызов</button>`:''}
        ${c.status==='arriving'?`${direct?'':tr`<button type="button" data-route>Идти к столу</button><button type="button" class="primary-button" data-pvp-action="ready" data-id="${c.id}" ${busy||c.ready.includes(self!)||this.packages.get(c.id)!=='ready'?'disabled':''}>${c.ready.includes(self!)?t('Готовность подтверждена'):this.packages.get(c.id)==='ready'?t('Я готов за столом'):t('Подготавливаем игру…')}</button>`}${this.packages.get(c.id)==='failed'?t('<button type="button" data-prepare>Повторить загрузку игры</button>'):''}`:''}
        ${c.status==='playing'?tr`${!isPvpSnapshotGame(c.gameId)?t('<button type="button" class="primary-button" data-open-table>Открыть стол</button>'):''}<button type="button" data-pvp-action="resign" data-id="${c.id}" ${busy?'disabled':''}>Сдаться</button>`:''}${this.rematchButton(c)}</div>`;
      const panelHtml=c.table&&c.status==='arriving'?tr`<h3>Стол ваш</h3><p>Игра откроется, когда за столом будут оба. Пока ничего не списано. Ставка с каждого ${money(c.stakeUnits)}.</p><p data-countdown></p><button type="button" data-route>Идти к столу</button><button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отменить игру</button>`:c.offeredStake&&c.status==='arriving'?tr`<h3>Предложение принято</h3><p>Подготавливаем игру у обоих игроков. Ставка с каждого ${money(c.stakeUnits)}.</p><p data-countdown></p>${this.client.error||this.packages.get(c.id)==='failed'?t('<button type="button" data-prepare>Повторить подготовку</button>'):''}<button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отменить игру</button>`:c.status==='open'?tr`<small>ПРЕДЛОЖЕНИЕ ОТПРАВЛЕНО</small><h3>Ждём ответа${c.targetId?` · ${escape(snapshot?.people.find(p=>p.accountId===c.targetId)?.name??t('соперника'))}`:''}</h3><p><strong>${escape(t(PVP_GAMES[c.gameId]))} · ${money(c.stakeUnits)} с каждого</strong></p><p>${negotiated&&!c.offeredStake?t('Условия вы выберете вместе в окне игры.'):tr`Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)} (5%).`}${isDeferredPvp(c)?t(' Деньги пока не списаны.'):''}</p><p data-countdown></p><button type="button" data-pvp-action="cancel" data-id="${c.id}" ${busy?'disabled':''}>Отозвать предложение</button>`:html;
      if(panel.dataset.render!==panelHtml){panel.innerHTML=panelHtml;panel.dataset.render=panelHtml;}
      this.bindRematch(panel,c);
      const again=this.body.querySelector<HTMLElement>('[data-module-rematch]')!,againHtml=showModule?this.rematchButton(c):'';
      again.hidden=!againHtml;if(again.dataset.render!==againHtml){again.dataset.render=againHtml;again.innerHTML=againHtml;}this.bindRematch(again,c);
      const route=panel.querySelector<HTMLButtonElement>('[data-route]');if(route)route.onclick=()=>{if(c.table){this.goToSeat();return;}this.travelId=c.id;this.routeHall='';this.arrivedId='';this.dialog.close();this.route();};
      const open=panel.querySelector<HTMLButtonElement>('[data-open-table]');if(open)open.onclick=()=>this.openPhysics(c);
      const prepare=panel.querySelector<HTMLButtonElement>('[data-prepare]');if(prepare)prepare.onclick=()=>{this.packages.delete(c.id);this.autoReady.delete(c.id);this.update();};
      if(c.offeredStake&&!c.table&&c.status==='arriving'&&!c.disconnected.length&&this.packages.get(c.id)==='ready'&&!busy&&this.client.connected&&!c.ready.includes(self!)&&!this.autoReady.has(c.id)){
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
    const invitations=snapshot?.challenges.filter(item=>item.status==='open'&&item.creatorId!==self&&!snapshot.otherBalance?.includes(item.id)&&(this.composing||!c||item.id!==this.invites.incoming()?.id))??[];
    const list=this.body.querySelector<HTMLElement>('[data-list]')!,listHtml=invitations.length?invitations.map(item=>tr`<article><div><strong>${escape(t(PVP_GAMES[item.gameId]))}</strong><span>${escape(item.creatorName)}${item.targetId?t(' · Приглашает тебя'):''}</span></div><p>${isFreePvp(item)?t('Бесплатная игра · Без комиссии'):tr`Ставка ${money(item.stakeUnits)} · Победителю ${money(item.payoutUnits)}`}${isDirectPvp(item)?tr` · До ${item.targetWins??3} побед`:''}</p><button type="button" class="primary-button" data-pvp-action="accept" data-id="${item.id}" ${busy?'disabled':''}>Принять приглашение</button>${item.targetId?tr`<button type="button" data-pvp-action="cancel" data-id="${item.id}">Отклонить</button>`:''}</article>`).join(''):t('<p class="pvp-empty">Пока нет открытых вызовов. Создай свой стол или пригласи игрока.</p>');
    if(list.dataset.render!==listHtml){list.innerHTML=listHtml;list.dataset.render=listHtml;}
    this.body.querySelectorAll<HTMLButtonElement>('[data-pvp-action]').forEach(button=>button.onclick=()=>this.action(button.dataset.pvpAction as 'accept'|'cancel'|'ready'|'resign',button.dataset.id!));
    this.renderCountdown();
  }
  private renderCountdown(){const c=this.client.snapshot?.active,output=this.body.querySelector('[data-countdown]');if(!c||!output)return;
    const away=c.status==='playing'&&c.disconnected.length?Math.min(...c.disconnected.map(row=>row.until)):0;
    if(away){output.textContent=tr`Партия на паузе. Осталось на возвращение: ${Math.max(0,Math.ceil((away-this.client.now())/1000))} сек.`;return;}
    const remaining=Math.max(0,Math.ceil((c.expiresAt-this.client.now())/1000));output.textContent=c.status==='open'&&remaining>120?tr`Вызов ждёт ещё ${Math.ceil(remaining/60)} мин.`:c.status==='open'?tr`На принятие вызова: ${remaining} сек.`:c.status==='arriving'?(isInstantPvp(c)?t('На подготовку игры'):t('На встречу за столом'))+tr`: ${remaining} сек.`:c.status==='playing'&&isPvpSnapshotGame(c.gameId)?(c.gameId==='tsu-e-fa'?t('На выбор обоих'):t('На ход'))+tr`: ${remaining} сек.`:'';}
  private openPhysics(c:PvpChallenge){
    this.dialog.close();const shell=this.activities.openWager(c.gameId as ActivityId);if(!shell)return;
    const bar=document.createElement('div');bar.className='pvp-wager-bar';bar.textContent=tr`Банк ${money(c.potUnits)} · Победителю ${money(c.payoutUnits)} · Комиссия ${money(c.feeUnits)}`;
    const surrender=document.createElement('button');surrender.type='button';surrender.textContent=t('Сдаться');surrender.onclick=()=>this.action('resign',c.id);bar.append(surrender);
    shell.querySelector('.game-chat-game')?.prepend(bar);
  }
  /** The own place at the table held for the match that is about to start. */
  private place():TableSeat|undefined{const c=this.client.snapshot?.active;return c?.status==='arriving'&&this.client.accountId?matchSeat(c,this.client.accountId):undefined;}
  private atPlace(place:TableSeat){const {player,hall}=this.scene;return player.seat===place.id||hall==='tables'&&!player.path.length&&Math.hypot(player.x-place.entry.x,player.y-place.entry.y)<40;}
  private trip():TableTrip{
    const c=this.client.snapshot?.active,place=this.place();if(!c||!place)return 'walking';
    if(this.packages.get(c.id)==='failed')return 'failed';
    return this.scene.player.seat===place.id?'waiting':this.scene.player.path.length||this.atPlace(place)||this.routeHall!==this.scene.hall?'walking':'strayed';
  }
  private goToSeat(){
    const c=this.client.snapshot?.active;if(!c?.table)return;
    if(this.packages.get(c.id)==='failed'){this.packages.delete(c.id);this.update();}
    this.routeHall='';this.dialog.close();this.route();
  }
  /** Both players walk to their own places. The server takes the stakes when both have sat down. */
  private routeToTable(c:PvpChallenge,place:TableSeat){
    if(this.atPlace(place)){
      const now=performance.now();
      if(c.ready.includes(this.client.accountId!)||this.packages.get(c.id)!=='ready'||c.disconnected.length||this.client.pending||!this.client.connected||now-this.readyAt<3000)return;
      this.readyAt=now;this.run(()=>this.client.send({id:crypto.randomUUID(),action:'duel-ready',challengeId:c.id,termsRevision:c.termsRevision??0}));return;
    }
    if(document.querySelector('dialog[open]')||this.travelId===c.id&&this.routeHall===this.scene.hall)return;
    this.travelId=c.id;this.walkTo('tables',place.entry);
    // Another window or an elevator ride may hold the character for a moment.
    if(this.scene.hall!=='tables'||this.scene.player.path.length)this.routeHall=this.scene.hall;
  }
  private route(){
    const c=this.client.snapshot?.active,place=this.place();if(c&&place){this.routeToTable(c,place);return;}
    if(!c||isInstantPvp(c)||c.id!==this.travelId||c.status!=='arriving'){this.travelId='';return;}
    if(this.dialog.open||document.querySelector('dialog[open]'))return;
    const targetHall=activityHall(c.gameId),entry=pvpSeat(c.gameId,c.creatorId===this.client.accountId?0:1);
    const distance=this.scene.hall===targetHall?Math.hypot(this.scene.player.x-entry.x,this.scene.player.y-entry.y):Infinity;
    // The table window opens once on arrival. Reopening it every tick locked both players at the table when they did not want to play.
    if(distance<60){if(this.arrivedId!==c.id){this.arrivedId=c.id;this.show();}return;}
    if(this.arrivedId===c.id&&distance>120)this.arrivedId='';
    if(this.routeHall===this.scene.hall)return;this.routeHall=this.scene.hall;
    this.walkTo(targetHall,entry);
  }
  private walkTo(targetHall:HallId,entry:{x:number;y:number}){
    if(this.scene.hall===targetHall){this.scene.goTo(entry);return;}
    const queue:{hall:HallId;path:HallId[]}[]=[{hall:this.scene.hall,path:[]}],seen=new Set<HallId>();
    while(queue.length){const next=queue.shift()!;if(seen.has(next.hall))continue;seen.add(next.hall);
      if(next.hall===targetHall){this.scene.approachFloor(next.path[0]);break;}
      for(const link of hallLinks(next.hall))queue.push({hall:link.target,path:[...next.path,link.target]});
    }
  }
  destroy(){clearInterval(this.tick);this.playerMenu.destroy();this.tableMenu.destroy();this.invites.destroy();this.module?.destroy();this.dialog.close();this.dialog.remove();this.button.remove();}
}
