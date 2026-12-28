import { CHAIN_ALERT_LEVEL,CHAIN_ROLLBACK_RETURN_TEXT,chainRollbackReturnable,chainTelegramText,CHAIN_PAYOUT_SAFE_TEXT,chainPayoutBlockText,chainPayoutStopText,chainSafeLines,chainSanctionsLines,chainSignerDailyLine,chainSignerText,chainStandbyLine,chainPayoutWaitText,type ChainPayoutSafeCause,type ChainPayoutSignerStatus,CHAIN_DEPOSIT_HOLD_TEXT,CHAIN_DEPOSIT_NO_REQUEST_TEXT,CHAIN_HALT_TEXT,CHAIN_PAYOUT_BLOCK_TEXT,CHAIN_SWEEP_STUCK_MS,CHAIN_SWEEP_WAIT_FALLBACK,CHAIN_SWEEP_WAIT_TEXT,CHAIN_USAGE_LABELS,chainAlertText,chainAttention,chainDepositCreditText,chainDepositFreezeText,chainDepositFrozenText,chainDepositOldAddressText,chainStrandedText,chainNativeAmount,chainPayoutReviewText,chainRollbackText,chainSweepRule,shortPayout,chainRollbackCloseText,CHAIN_WRITE_OFF_TEXT,type ChainGatewayStatus,type ChainRollbackRow,type ChainNetworkStatus,type ChainDepositCheckRow,type ChainPayoutCheck,type ChainPayoutChecks,type ChainPayoutNetworkStatus,type ChainPayoutRow,type ChainPayoutState,type ChainPayoutWait,type ChainProviderRole,type ChainProviderSpare,type ChainSweepNetworkStatus,type ChainSweepWaitReason,type ChainUsageKind } from '../shared/chainGatewayAdmin';
import {AUTO_WRITE_OFF_AFTER_MS,AUTO_WRITE_OFF_BURST,CHAIN_AUTO_ACTOR,type WriteOffCalculation,type WriteOffSumView} from '../shared/chainWriteOff';
import {chainAddress,inNetworkWords,isTronNetwork,shownHash} from '../shared/chainTron';
import {capital,clock,count,date,fold,h,money,moment,playerLink,plural,shortHash} from './format';
import {duelHint} from './duels';

const USAGE_ORDER:ChainUsageKind[]=['search','safety','retry','receipt','head','chain','sweep','payout','again'];
const ALERT_LEVEL_TEXT={critical:['failed','Важно'],warning:['review','Предупреждение'],info:['finished','Сведения']} as const;
const SWEEP_BADGE:Record<ChainSweepWaitReason|'open',readonly[string,string]>={open:['pending','Собирает'],gas:['failed','Нужен газ'],factory:['failed','Не запускается'],
  sweeper:['failed','Не запускается'],signer:['failed','Не запускается'],rejected:['failed','Не запускается'],fee:['review','Ждёт цены газа'],budget:['review','Ждёт предела запросов'],
  reverted:['review','Пауза после отката'],estimate:['review','Пауза'],retry:['review','Повтор'],off:['off','Выключен'],amount:['finished','Ждёт суммы']};
// foreign: another transaction of the gas payer took the sweep's number, so the key may be used outside the service (alert sweep-key).
const SWEEP_STATE={open:['pending','Идёт'],final:['finished','Собран'],reverted:['failed','Откатился'],rejected:['failed','Отвергнут'],foreign:['failed','Перебит другой транзакцией']} as const;
/** How many sweeps the gas payer can pay: none below the reserve one sweep needs, then one more per average fee. Null when unknown. */
function sweepsLeft(balance:bigint|null,reserve:bigint|null,per:bigint|null){
  if(balance===null||reserve===null||per===null)return null;
  return balance<reserve?0:1+Number((balance-reserve)/per);
}
function providerUsage(n:ChainNetworkStatus,role:ChainProviderRole){
  const u=n.usage[role],label=role==='primary'?'Основной провайдер':'Второй провайдер',pct=u.budget>0?Math.floor(u.requests*100/u.budget):0;
  // The meter cannot pass its maximum; the exact count stays in the text. A report from before sweeping has no sweep count.
  return`<div class="usage"><p><strong>${label}:</strong> ${count(u.requests)} из ${count(u.budget)} запросов (${pct}%)</p><div class="meter ${pct>=100?'full':pct>=80?'high':''}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="${u.budget}" aria-valuenow="${Math.min(u.requests,u.budget)}" aria-valuetext="${count(u.requests)} из ${count(u.budget)} запросов"><span style="width:${Math.min(pct,100)}%"></span></div><small>${USAGE_ORDER.map(k=>`${capital(CHAIN_USAGE_LABELS[k])} ${count(u.byKind[k]??0)}`).join(' · ')} · Отказы ${count(u.failed)}</small>${spareText(u.spare)}</div>`;
}
/** The spare behind a provider: whether it is there, checked, or working now. */
function spareText(s:ChainProviderSpare|undefined){
  if(!s)return'';
  const text=s.state==='works'?`Не отвечает, с ${date(s.since??0)} вместо него работает запасной узел`:s.state==='bad'?'Запасной узел не прошёл проверку, подменить нечем'
    :s.state==='ready'?'Запасной узел готов':'Запасного узла нет';
  return`<small class="spare ${s.state==='works'||s.state==='bad'?'warning':''}">${h(text)}</small>`;
}
/** The sweep to the casino wallet in a network card: why it waits, what lies on player addresses, the open transaction and the gas payer. */
function sweepBlock(id:string,w:ChainSweepNetworkStatus){
  // A reason of a newer payment service still gets a neutral badge and text, never the calm 'Ждёт суммы'.
  const [state,label]=(w.open?SWEEP_BADGE.open:w.wait?SWEEP_BADGE[w.wait.reason]??['review','Пауза']:SWEEP_BADGE.amount);
  // A balance shown next to its threshold is rounded down and the threshold up, so a balance below it never reads as the same figure.
  const coin=(wei:string|null,round?:'up'|'down')=>`${chainNativeAmount(wei,round)} ${h(w.symbol)}`;
  const reason=w.wait?.reason??(w.enabled?undefined:'off');
  // The budget wait ends at 03:00 Moscow, as its text says; a retry shows since when it repeats; the others their next try.
  const tail=w.wait?.reason==='retry'&&w.wait.since!==null?` Повторяется с ${h(date(w.wait.since))}.`
    :w.wait&&w.wait.until!==null&&!['amount','off','signer','budget','retry'].includes(w.wait.reason)?` Следующая попытка ${h(date(w.wait.until))}.`:'';
  const line=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const wei=(value:string|null|undefined,positive=false)=>(positive?/^[1-9][0-9]{0,77}$/:/^[0-9]{1,78}$/).test(value??'')?BigInt(value!):null;
  const balance=wei(w.gas.balanceWei),o=w.open;
  // No count while the sweeper itself says the gas is short: the badge already says so.
  const left=w.wait?.reason==='gas'?null:sweepsLeft(balance,wei(w.gas.reserveWei,true),wei(w.gas.perSweepWei,true));
  const lowWei=wei(w.gas.lowWei),low=(w.enabled||!!o)&&balance!==null&&lowWei!==null&&balance<lowWei;
  return`<section class="network-sweep"><div class="sweep-title"><h4>Сбор в кошелёк казино</h4><span class="badge ${state}">${inNetworkWords(id,label)}</span></div>`
    +(reason?`<p class="sweep-wait ${state}">${h(inNetworkWords(id,CHAIN_SWEEP_WAIT_TEXT[reason]??CHAIN_SWEEP_WAIT_FALLBACK))}${tail}</p>`:'')
    +(o?`<div class="sweep-open"><strong>Идёт сбор ${o.id}: ${money(o.expectedUnits)} ${h(o.token)} с ${count(o.addresses)} ${plural(o.addresses,'адреса','адресов','адресов')}</strong><span>Транзакция <code title="${h(shownHash(id,o.txHash))}">${h(shortHash(shownHash(id,o.txHash)))}</code>: попытка ${count(o.attempts)}, ${o.minedBlock===null?`отправлена ${h(date(o.acceptedAt??o.createdAt))}, ждёт блока`:`в блоке ${count(o.minedBlock)}, ждёт окончательного подтверждения`}</span></div>`:'')
    +(w.enabled&&!o?`<p class="sweep-rule">${h(chainSweepRule(w,Date.now(),money,date))}</p>`:'')
    +`<ul class="network-stats sweep-stats">${w.waiting.length?w.waiting.map(t=>line('На адресах игроков',`${money(t.units)} ${h(t.token)} на ${count(t.addresses)} ${plural(t.addresses,'адресе','адресах','адресах')}${t.oldestAt!==null?', самый старый перевод '+h(date(t.oldestAt)):''}`)).join(''):line('На адресах игроков','несобранных пополнений нет')}`
    +w.tokenWaits.map(t=>`<li class="critical"><strong>Монета ${h(t.token)} не переводится, проверка до ${h(date(t.until))}</strong></li>`).join('')
    +`<li class="sweep-address ${low?'warning':''}"><span>Адрес оплаты комиссий:</span> <code class="full-address">${h(w.payer)}</code><small>${balance===null?'Остаток ещё не проверялся':`Остаток <strong>${coin(w.gas.balanceWei,'down')}</strong>, проверен ${h(date(w.gas.checkedAt))}`}, порог ${coin(w.gas.lowWei,'up')}${left===null?'':left===0?', не хватит на следующий сбор':`, хватит примерно на ${count(left)} ${plural(left,'сбор','сбора','сборов')}`}</small></li>`
    +`<li class="sweep-address"><span>Кошелёк казино:</span> <code class="full-address">${h(w.treasury)}</code></li>`
    +line('За 7 дней',`${count(w.week.sweeps)} ${plural(w.week.sweeps,'сбор','сбора','сборов')}, ${money(w.week.units)} USD, комиссия ${coin(w.week.feeWei)}`)
    +line('Заморожено адресов',count(w.frozen.count)+(w.frozen.recent?`, за 7 дней ${count(w.frozen.recent)}`:''),w.frozen.recent?'critical':w.frozen.count?'warning':'')+`</ul></section>`;
}
// Payouts to players: why a network takes no requests or sends nothing now, as a badge of the card block.
const PAYOUT_BADGE:Record<ChainPayoutWait|'open'|'sending'|'stopped'|'blocked'|'off'|'mainnet',readonly[string,string]>={open:['finished','Открыт'],sending:['pending','Отправляет'],
  stopped:['failed','Остановлен'],blocked:['failed','Выключен'],off:['off','Выключен'],mainnet:['off','Закрыт'],tokens:['failed','Нужны монеты'],gas:['failed','Нужен газ'],factory:['failed','Не запускается'],
  rejected:['failed','Отвергнут'],fee:['review','Ждёт цены газа'],estimate:['review','Пауза'],'gas-cap':['review','Пауза'],nonce:['review','Повтор'],check:['review','Повтор проверки'],
  budget:['review','Ждёт предела запросов'],retry:['review','Повтор'],limit:['review','Суточный лимит'],previous:['review','Ждёт прежнюю транзакцию'],
  payment:['review','Ждёт одобрения'],deposit:['review','Ждёт пополнение'],signer:['review','Ждёт подпись'],'signer-daily':['failed','Предел подписи'],safe:['review','Ждёт проверки Safe']};
const PAYOUT_STATE:Record<ChainPayoutState,readonly[string,string]>={checking:['pending','Проверка'],approval:['review','Ждёт решения'],queued:['pending','В очереди'],
  sending:['pending','Отправляется'],sent:['pending','В сети'],paid:['finished','Выплачен'],rejected:['failed','Отклонён'],cancelled:['off','Отменён'],failed:['failed','Откатился']};
const PAYOUT_END:Record<string,string>={player:'отменён игроком',owner:'отклонён владельцем','owner-mark':'отмечен выплаченным владельцем','owner-cancel':'зависший отменён владельцем',
  deposit:'отменён: пополнение пропало из сети и списано','check-blacklist':'адрес в чёрном списке эмитента','check-sanctions':'адрес в санкционном списке','check-address':'адрес нельзя использовать для вывода',
  reverted:'перевод откатился в сети, деньги вернулись игроку'};
const CHECK_TEXT:Record<ChainPayoutCheck,string>={clean:'чисто',listed:'адрес в списке',skipped:'пропущена (тестовая сеть)',absent:'у монеты его нет',failed:'не ответила, повторяется'};
/** A payout transaction signed this long ago and not in a block may be cancelled by the owner (PAYOUT_STUCK_ALERT_MS of the payment service). */
const stuckPayout=(p:ChainPayoutNetworkStatus,now:number)=>{const f=p.queue.inflight;return!!f&&f.seenBlock===null&&f.signedAt!==null&&now-f.signedAt>=CHAIN_SWEEP_STUCK_MS;};
/** One limit of the last 24 hours against its configured value, as a meter like the request budget of the card. */
function limitMeter(title:string,used:string,limit:string){
  const u=BigInt(used),l=BigInt(limit),pct=l>0n?Number(u*100n/l):0;
  return`<div class="usage payout-usage"><p><strong>${title}:</strong> ${money(used)} из ${money(limit)} USD (${pct}%)</p><div class="meter ${pct>=100?'full':pct>=80?'high':''}" role="meter" aria-label="${title}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(pct,100)}" aria-valuetext="${money(used)} из ${money(limit)} USD"><span style="width:${Math.min(pct,100)}%"></span></div></div>`;
}
/**
 * What still happens with started payouts in a network that takes no requests. A blocked network follows only a transfer already sent;
 * with the payment gateway switched off nothing is followed. Approved payouts wait in the queue with the money reserved.
 */
const blockedPayoutsText=(gatewayOn:boolean)=>gatewayOn
  ?'Новые заявки не принимаются, новые переводы не отправляются. Перевод, уже отправленный в сеть, сервис доводит до конца. Одобренные выводы ждут в очереди, деньги игроков в резерве, их можно отклонить.'
  :'Платёжный шлюз выключен: новые заявки не принимаются, переводы не отправляются, и даже уже отправленный перевод сервис не проверяет, пока шлюз не включён. Одобренные выводы ждут в очереди, деньги игроков в резерве.';
/** Block 'safe': what does not fit on chain and what the owner does about it. */
const safeBlockText=(id:string,cause:string|null)=>{const found=CHAIN_PAYOUT_SAFE_TEXT[cause as ChainPayoutSafeCause];return inNetworkWords(id,found?`Вывод остановлен: ${found.title} ${found.fix}`:CHAIN_PAYOUT_BLOCK_TEXT.safe);};
/** Safe mode: the Safe, the module, the payout key, the module's state and limits and the last on-chain check, as lines of the payout list. */
function safeLines(id:string,s:NonNullable<ChainPayoutNetworkStatus['safe']>){
  // The vault of TRON is the casino wallet itself, named above the lines already: no Safe and no module of their own.
  return chainSafeLines(s,money,date).filter(l=>!isTronNetwork(id)||l.value!==s.safe).map(l=>chainAddress(l.value)
    ?`<li class="sweep-address ${l.level}"><span>${h(inNetworkWords(id,l.title))}:</span> <code class="full-address">${h(l.value)}</code></li>`
    :`<li class="${l.level}"><span>${h(inNetworkWords(id,l.title))}:</span> <strong>${h(inNetworkWords(id,l.value))}</strong></li>`).join('');
}
/** Who signs payouts: for Turnkey its organization and the weekly probe signatures on every chain id (transactions that can never be mined). */
function signerText(p:ChainPayoutNetworkStatus,s:ChainPayoutSignerStatus|null|undefined){
  return h(chainSignerText(p.signer,s,date));
}
/** Payouts to players in a network card: whether the network takes requests, why the next one waits, the transaction in flight, the casino wallet and the limits. */
function payoutBlock(p:ChainPayoutNetworkStatus,gatewayOn:boolean,signerStatus?:ChainPayoutSignerStatus|null){
  const now=Date.now(),f=p.queue.inflight,stuck=stuckPayout(p,now);
  const [state,label]=p.stop?PAYOUT_BADGE.stopped:p.block?(p.block==='off'||p.block==='mainnet'?PAYOUT_BADGE[p.block]:PAYOUT_BADGE.blocked):p.wait?PAYOUT_BADGE[p.wait.reason]??['review','Пауза']:f?PAYOUT_BADGE.sending:PAYOUT_BADGE.open;
  const line=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const wei=(value:string|null)=>/^[0-9]{1,78}$/.test(value??'')?BigInt(value!):null;
  // A balance shown next to its threshold is rounded down and the threshold up, as in the sweep block.
  const coin=(value:string|null,round?:'up'|'down')=>`${chainNativeAmount(value,round)} ${h(p.symbol)}`;
  const gas=wei(p.balances.gasWei),low=wei(p.balances.lowGasWei),gasLow=p.enabled&&gas!==null&&low!==null&&gas<low,l=p.limits;
  const signer=signerText(p,signerStatus),standby=p.safe?chainStandbyLine(signerStatus?.standby,p.id,date,wei=>`${chainNativeAmount(wei,'down')} ${p.symbol}`):null;
  const daily=p.safe?chainSignerDailyLine(signerStatus?.daily,p.id,date,(wei,round)=>`${chainNativeAmount(wei,round)} ${p.symbol}`):null;
  const risk=p.risk==='misttrack'?'MistTrack':p.risk==='testnet-skip'?'пропускается (тестовая сеть)':'не задана';
  const waitLevel=p.wait&&['tokens','gas','factory','rejected','signer-daily'].includes(p.wait.reason)?'failed':'review';
  return`<section class="network-payout" data-payout-network="${h(p.id)}"><div class="sweep-title"><h4>Вывод игрокам</h4><span class="badge ${state}">${inNetworkWords(p.id,label)}</span></div>`
    +(p.stop?''
      :p.block==='safe'?`<p class="sweep-wait failed">${h(safeBlockText(p.id,p.blockDetail))} ${blockedPayoutsText(gatewayOn)}</p>`
      :p.block?`<p class="sweep-wait ${p.block==='off'||p.block==='mainnet'?'':'failed'}">${h(inNetworkWords(p.id,chainPayoutBlockText(p.block,p.blockDetail)))} ${blockedPayoutsText(gatewayOn)}</p>${p.blockDetail&&p.block!=='sanctions'?`<details class="payout-detail"><summary>Подробнее</summary><code>${h(p.blockDetail)}</code></details>`:''}`:'')
    +(p.wait&&!p.stop?`<p class="sweep-wait ${waitLevel}">${h(inNetworkWords(p.id,chainPayoutWaitText(p.wait.reason,p.signer)??'')||'Следующий вывод пока не отправляется. Причина в «Событиях сетей» ниже.')} Так с ${h(date(p.wait.since))}.</p>`:'')
    +(f?`<div class="sweep-open"><strong>Отправляется вывод ${h(shortPayout(f.id))}</strong><span>${f.txHash?`Транзакция <code title="${h(shownHash(p.id,f.txHash))}">${h(shortHash(shownHash(p.id,f.txHash)))}</code>: `:''}попытка ${count(f.attempts)}, номер ${count(f.nonce)}, ${f.seenBlock===null?(f.signedAt===null?'ещё не подписана':`подписана ${h(date(f.signedAt))}, ждёт блока`):`в блоке ${count(f.seenBlock)}, ждёт окончательного подтверждения`}</span>${f.cancelRequestedAt!==null?`<span>Отмена запрошена ${h(date(f.cancelRequestedAt))}: деньги вернутся игроку, ${inNetworkWords(p.id,'когда пустая транзакция кошелька казино станет окончательной')}.</span>`:stuck?'<span class="payout-stuck">Больше часа не в блоке. Отменить его можно на «Главной».</span>':''}</div>`:'')
    +`<ul class="network-stats sweep-stats">`
    +(p.treasury?`<li class="sweep-address"><span>${p.safe&&!isTronNetwork(p.id)?'Кошелёк казино (Safe)':'Кошелёк казино'}:</span> <code class="full-address">${h(p.treasury)}</code><small>Подпись: ${signer}. Проверка риска: ${risk}.</small></li>`:'')
    +(p.safe?safeLines(p.id,p.safe):'')
    +(standby?`<li class="${standby.level}"><span>Запасной сервер подписи:</span> <strong>${h(standby.text)}</strong></li>`:'')
    +(daily?`<li class="${daily.level}"><span>Подписи запасного сервера за 24 часа:</span> <strong>${h(daily.text)}</strong></li>`:'')
    +line('Монеты в кошельке казино',p.balances.tokens.length?p.balances.tokens.map(t=>`${money(t.units)} ${h(t.token)}`).join(', '):'ещё не проверялись')
    +`<li class="sweep-address ${gasLow?'warning':''}"><span>Монета сети на комиссии:</span> <strong>${gas===null?'ещё не проверялась':coin(p.balances.gasWei,'down')}</strong><small>${p.balances.lowGasWei!==null?`Порог ${coin(p.balances.lowGasWei,'up')}`:'Порог не задан'}${p.balances.checkedAt!==null?`, проверено ${h(date(p.balances.checkedAt))}`:''}</small></li>`
    +line('Очередь',`проверка ${count(p.queue.checking)}, ждут решения ${count(p.queue.approval)}, к отправке ${count(p.queue.queued)} на ${money(p.queue.queuedUnits)} USD`,p.queue.approval?'warning':'')
    +(l?line('Автоматическое одобрение',l.autoApproveUnits==='0'?'выключено, каждый вывод проверяет владелец':`до ${money(l.autoApproveUnits)} USD после проверок`)
      +line('Лимит одной заявки',`от ${money(l.minUnits)} до ${money(l.maxUnits)} USD`)
      +line('Высокий риск',`от ${count(l.riskReviewScore)} баллов`)
      +line('Лимит игрока за 24 часа',`${money(l.playerDailyUnits)} USD`):line('Лимиты','не заданы: блок payout в настройках сети не принят'))
    +`</ul>`+(l?limitMeter('Заявлено за 24 часа',l.casinoUsedUnits,l.casinoDayUnits??l.casinoDailyUnits)+limitMeter('Отправлено за 24 часа',l.casinoSentUnits,l.casinoDayUnits??l.casinoDailyUnits):'')+`</section>`;
}
/** The three checks of a payout: the issuer's blacklist, the sanctions list and the risk score. */
function payoutChecks(c:ChainPayoutChecks,review:string[]){
  const word=(v?:ChainPayoutCheck)=>v===undefined?'ещё не было':CHECK_TEXT[v]??v,level=(v?:ChainPayoutCheck)=>v==='listed'?'critical':v==='failed'?'warning':'';
  const risk=c.risk===undefined?'ещё не было':c.risk==='skipped'?'пропущена (тестовая сеть)':c.risk==='failed'?'не получена'+(c.riskError?` (${c.riskError})`:'')
    :`оценка ${c.risk.score}${c.risk.level?', '+c.risk.level:''}`;
  const riskLevel=c.risk==='failed'||review.includes('risk')?'warning':'';
  return`<ul class="payout-checks"><li class="${level(c.blacklist)}"><span>1. Чёрный список эмитента:</span> <strong>${h(word(c.blacklist))}</strong></li><li class="${level(c.sanctions)}"><span>2. Санкционный список:</span> <strong>${h(word(c.sanctions))}</strong></li><li class="${riskLevel}"><span>3. Оценка риска:</span> <strong>${h(risk)}</strong></li></ul>`;
}
/** How much of the player's deposits came from the very address of the payout: another address can be the player's own or a thief's. */
function payoutSender(d?:ChainPayoutRow['deposited']):{text:string;warning:boolean}|undefined{
  if(!d)return;const warn=(text:string)=>({text,warning:true});
  if(d.total==='0')return warn('Пополнений переводом у игрока нет.');
  if(d.from===d.total)return{text:`Все пополнения игрока пришли с этого адреса: ${money(d.total)} USD.`,warning:false};
  // Deposits without a known sender may have come from this very address: the owner must not read them as someone else's.
  if(d.unknown===d.total)return warn('Отправитель пополнений неизвестен, сверить адрес нельзя.');
  const known=d.unknown==='0';
  return warn(`${d.from==='0'?known?'С этого адреса игрок не пополнял.':'Среди пополнений с известным отправителем этого адреса нет.'
    :`С этого адреса пришло ${money(d.from)} из ${money(d.total)} USD пополнений.`}${known?'':` Из всей суммы у ${money(d.unknown)} USD отправитель неизвестен.`}`);
}
/** Where deposits of a network are credited and, for the safe block, what is not final yet or rolled back. */
function finalityText(f:NonNullable<ChainNetworkStatus['finality']>){
  const stage=f.creditAt==='safe'?'при безопасном блоке, до окончательного подтверждения':'после окончательного подтверждения';
  const open=[f.provisional?`не окончательны ${count(f.provisional)} на ${money(f.units)} USD${f.oldestAt!==null?', самое старое с '+date(f.oldestAt):''}`:'',
    f.stuck?`без ясного ответа после 10 проверок ${count(f.stuck)}`:'',f.rolledBack?`пропали из сети ${count(f.rolledBack)}`:''].filter(Boolean).join(', ');
  return stage+(open?'; '+open:'');
}
/** The deposit risk check of a network in one line: its settings and how many deposits it holds. */
function depositRiskText(r:NonNullable<ChainNetworkStatus['risk']>){
  const mode=r.mode==='misttrack'?`MistTrack, порог ${count(r.holdScore??0)}`:r.mode==='testnet-skip'?'выключена (тестовая сеть)':'настройки не позволяют проверку, пополнения ждут решения';
  const held=[r.checking?`проверяются ${count(r.checking)}`:'',r.small?`мелкие, копятся до проверки ${count(r.small)}`:'',r.tomorrow?`мелкие, ждут завтрашних проверок ${count(r.tomorrow)}`:'',r.review?`ждут решения ${count(r.review)} на ${money(r.units)} USD`:'',
    r.crediting?`зачисляются по твоему решению ${count(r.crediting)}`:'',r.frozen?`заморожено ${count(r.frozen)}`:'',
    r.addresses?`адресов без сбора ${count(r.addresses)}`:''].filter(Boolean).join(', ');
  return h(mode+(held?'; '+held:''));
}
/** Payouts of a network stopped until the owner resumes them: why, and the button, in sight without opening the technical data. */
const payoutStop=(p:ChainPayoutNetworkStatus)=>p.stop?`<div class="payout-halt"><strong>Вывод в сети остановлен.</strong><span>${p.stop.at===null?'Время остановки не сохранено':'Остановлен '+h(date(p.stop.at))}</span><p>${h(inNetworkWords(p.id,chainPayoutStopText(p.stop,p.signer)))}</p><details><summary>Подробнее</summary><code>${h(p.stop.reason)}</code></details><p>Новые заявки в этой сети не принимаются и выводы не подписываются, пока вывод не возобновлён. Деньги игроков в резерве.</p>${p.block&&p.block!=='stopped'?`<p class="sweep-wait ${p.block==='off'?'':'failed'}">Кроме остановки: ${h(inNetworkWords(p.id,chainPayoutBlockText(p.block,p.blockDetail)))} После возобновления вывод останется выключенным, пока это не исправлено.</p>${p.blockDetail?`<details class="payout-detail"><summary>Подробнее</summary><code>${h(p.blockDetail)}</code></details>`:''}`:''}<button class="primary" data-payout-resume="${h(p.id)}">Возобновить вывод</button></div>`:'';

// Decisions of the owner, on the first page: who, how much, why it waits and the buttons. What the checks found is one click below.
type Tone='good'|'bad'|'warn';
type Row={id:string;kind:'payout'|'deposit'|'rollback';amount:string;what:string;player:string;note:string;tone:Tone;hint?:string;actions:string;facts:string};
const fact=(title:string,value:string)=>`<div><dt>${title}</dt><dd>${value}</dd></div>`;
const decisionRow=(r:Row)=>`<article class="decision" data-${r.kind}="${h(r.id)}"><div class="decision-sum"><strong class="payout-amount">${r.amount}</strong><small>${r.what}</small></div><div class="decision-player">${r.player}</div><div class="decision-why"><span class="badge ${r.tone}">${h(r.note)}</span>${r.hint??''}<button class="text-button" data-more aria-expanded="false">Подробнее</button></div><div class="payout-actions">${r.actions}</div><div class="decision-more" hidden><dl class="payout-facts">${r.facts}</dl></div></article>`;

/** Whether the payout may go with one look: every check passed and nothing but the rule «each payout is approved by the owner» holds it. */
function payoutNote(r:ChainPayoutRow):{note:string;tone:Tone}{
  const c=r.checks,review=r.review,risk=c.risk;
  if(r.evidence?.kind==='transfer')return{note:'Перевод уже в сети',tone:'warn'};
  if(c.blacklist==='listed'||review.includes('blacklist'))return{note:'Адрес в чёрном списке',tone:'bad'};
  if(c.sanctions==='listed'||review.includes('sanctions'))return{note:'Адрес в санкционном списке',tone:'bad'};
  if(review.includes('risk'))return{note:typeof risk==='object'?`Высокий риск адреса: ${risk.score} из 100`:'Высокий риск адреса',tone:'bad'};
  const rest=review.filter(x=>x!=='manual'&&x!=='amount');
  if(rest.length)return{note:({'risk-failed':'Оценка риска не получена',hold:'Игрок ограничен',foreign:'Номер занят чужим переводом',log:'Перевод не дошёл до адреса',address:'Адрес принадлежит казино',expired:'Не прошёл за сутки'} as Record<string,string>)[rest[0]]??capital(chainPayoutReviewText(rest[0])),tone:'warn'};
  if([c.blacklist,c.sanctions,risk].some(x=>x===undefined||x==='failed'))return{note:'Проверки не завершены',tone:'warn'};
  return{note:review.includes('amount')?'Проверки пройдены, крупная сумма':'Проверки пройдены',tone:'good'};
}
/** What the row warns about, repeated where the payout is approved. */
export const payoutWarning=(r:ChainPayoutRow)=>{const from=payoutSender(r.deposited);return{...payoutNote(r),hint:from?.warning?from.text:''};};
function payoutRows(s:ChainGatewayStatus,name:(id:string)=>string):Row[]{
  const p=s.payouts;if(!p)return[];const now=Date.now();
  // A stuck transaction comes with its own row from the network, so it is here however many newer payouts the latest list holds.
  const stuck=p.networks.filter(n=>stuckPayout(n,now)).map(n=>n.queue.inflight!.payout).filter((r):r is ChainPayoutRow=>!!r&&r.state==='sending');
  return[...p.approvals,...stuck].map(r=>{
    const waiting=r.state==='approval';
    // A transfer of this payout found on the chain: the payout is paid, only «Отметить выплаченным» applies (approving or rejecting it is refused).
    const found=waiting&&r.evidence?.kind==='transfer';
    const markable=waiting&&(r.signed||!!r.evidence||r.review.some(x=>['foreign','log','transfer'].includes(x)));
    const why=waiting?[h(capital(chainPayoutReviewText(r.review.join(','))||'причина не указана'))+'.',
      ...(r.evidence?[`${r.evidence.kind==='log'?'Транзакция вывода без перевода на адрес':'Найден перевод на адрес'}: <code title="${h(shownHash(r.network,r.evidence.txHash))}">${h(shortHash(shownHash(r.network,r.evidence.txHash)))}</code>, блок ${count(r.evidence.block)}.`]:[]),
      ...(r.signed&&!found?['Перевод уже подписывался: отклонение сначала проверит сеть.']:[]),
      ...(found?['Деньги до игрока дошли. Проверь перевод и отметь вывод выплаченным.']:[])]
      :[inNetworkWords(r.network,'Отмена отправит пустую транзакцию с тем же номером. Деньги вернутся игроку, когда она станет окончательной.')];
    const {note,tone}=waiting?payoutNote(r):{note:'Больше часа не в блоке',tone:'warn' as Tone};
    const button=(action:string,text:string,kind='secondary')=>`<button class="${kind}" data-payout-action="${action}" data-payout-id="${h(r.id)}">${text}</button>`;
    const actions=found?button('mark-paid','Отметить выплаченным','primary')
      :waiting?button('approve','Одобрить',tone==='good'?'primary':'secondary')+button('reject','Отклонить')+(markable?button('mark-paid','Отметить выплаченным'):'')
      :r.cancelRequestedAt===null?button('cancel-stuck','Отменить вывод'):`<span class="muted">Отмена запрошена ${h(date(r.cancelRequestedAt))}</span>`;
    const from=waiting?payoutSender(r.deposited):undefined,sender=from?`<span${from.warning?' class="warning"':''}>${h(from.text)}</span>`:'';
    const duels=waiting&&!found?duelHint(r.playerId,r.duels):'';
    return{id:r.id,kind:'payout',amount:`${money(r.units)} ${h(r.token)}`,what:`Вывод, ${h(name(r.network))}`,player:playerLink(r.playerId,r.playerName),note,tone,
      hint:(!found&&from?.warning?`<small class="decision-hint">${sender}</small>`:'')+(duels?`<small class="decision-hint"><span class="warning">${h(duels)}</span></small>`:''),actions,
      facts:fact('Адрес',`<code class="full-address">${h(r.address)}</code>${sender}`)+fact('Почему ждёт',why.map(t=>`<span>${t}</span>`).join(''))+fact('Проверки',payoutChecks(r.checks,r.review))
        +fact('Заявка',`${h(shortPayout(r.id))}, ${h(date(r.createdAt))}${r.playerEmail?`<span>${h(r.playerEmail)}</span>`:''}`)};
  });
}
/** Everything known about a deposit the risk check holds, for its row on the first page and in the list of the networks. */
function depositFacts(r:ChainDepositCheckRow){
  // A code that says no request was left for the deposit (daily limit, queue) is explained, not shown as a response code.
  const unasked=r.error?CHAIN_DEPOSIT_NO_REQUEST_TEXT[r.error]:undefined,failed=r.error&&!unasked?` (код ${r.error})`:'';
  const risk=r.score!==null?`оценка ${r.score}${r.level?', '+r.level:''}`:r.attempts?`не получена, попыток ${count(r.attempts)}${failed}`:r.state==='checking'?'ещё не получена':'не получена'+failed;
  const old=chainDepositOldAddressText(r,date);
  const why=(r.state==='review'&&r.decision==='credit'?'Ты решил зачислить пополнение. Зачисление завершится на следующем шаге сервиса.'
    :r.cause?(CHAIN_DEPOSIT_HOLD_TEXT[r.cause]??r.cause)+(r.cause==='no-answer'&&unasked?' '+unasked:'')
    :r.state==='checking'?'MistTrack проверяет отправителя. Без ответа за час пополнение перейдёт к тебе.'+(unasked?' '+unasked:''):'')+(old?' '+old:'');
  return fact('Отправитель',`<code class="full-address">${h(r.sender)}</code>`)+fact('Оценка риска',h(risk))+fact('Почему ждёт',why?h(why):'<span class="muted">не ждёт</span>')
    +fact('Транзакция',`<code title="${h(shownHash(r.network,r.txHash))}">${h(shortHash(shownHash(r.network,r.txHash)))}</code><span>Найдено ${h(date(r.createdAt))}${r.heldAt!==null?', ждёт с '+h(date(r.heldAt)):''}</span>`);
}
const waitsForOwner=(r:ChainDepositCheckRow)=>r.state==='review'&&r.decision===null;
const depositRows=(s:ChainGatewayStatus,name:(id:string)=>string):Row[]=>(s.depositChecks??[]).filter(waitsForOwner).map(r=>({id:r.id,kind:'deposit',
  amount:`${money(r.units)} ${h(r.token)}`,what:`Пополнение, ${h(name(r.network))}`,player:playerLink(r.playerId,r.playerName),
  note:r.score!==null?`Отправитель под подозрением: ${r.score} из 100`:r.cause==='no-answer'?'Отправитель не проверен':r.cause==='mint'?'Отправителя нет':'Проверить отправителя нельзя',tone:r.score!==null?'bad':'warn',
  actions:`<button class="secondary" data-deposit-action="credit" data-deposit-id="${h(r.id)}">Зачислить</button><button class="secondary" data-deposit-action="freeze" data-deposit-id="${h(r.id)}">Заморозить</button>`,facts:depositFacts(r)}));
function rollbackFacts(r:ChainRollbackRow){
  const when=r.cause==='settings'?(r.createdAt!==undefined?'зачислено '+h(date(r.createdAt))+', сети нет в настройках':'сети нет в настройках'):'пропало '+h(date(r.rolledBackAt??0));
  return fact('Что с пополнением',h(chainRollbackText(r))+`<span>${capital(when)}</span>`)+fact('Транзакция',`<code title="${h(shownHash(r.network,r.txHash))}">${h(shortHash(shownHash(r.network,r.txHash)))}</code>, последний блок ${count(r.block)}`)
    +(r.takenUnits!==undefined&&r.takenUnits!==null?fact('Списано с игрока',money(r.takenUnits)+' USD'):'')+(r.returnedAt?fact('Возвращено игроку',`${money(r.takenUnits??'0')} USD, ${h(date(r.returnedAt))}`):'')
    +(typeof r.autoAt==='number'?fact('Спишется само',h(date(r.autoAt))):'')+(r.auto?fact('Кто списал','Автоматически'):'')+(r.resolveReason?fact('Что проверено',h(r.resolveReason)):'');
}
/** Deposits the network lost after they were credited. The service writes some off by itself; the others and an earlier write-off are the owner's. */
const rollbackRows=(s:ChainGatewayStatus,name:(id:string)=>string):Row[]=>(s.rollbacks??[]).filter(r=>r.state!=='resolved').map(r=>({id:r.id,kind:'rollback',
  amount:`${money(r.units)} ${h(r.token)}`,what:`Пополнение, ${h(name(r.network))}`,player:playerLink(r.playerId,r.playerName),
  note:r.cause==='settings'?'Сеть убрана из настроек':'Перевод пропал из сети',tone:'bad',hint:typeof r.autoAt==='number'?`<small class="decision-hint">Спишется само ${h(moment(r.autoAt))}</small>`:'',
  actions:r.deposit==='credited'?`<button class="secondary" data-rollback-writeoff="${h(r.id)}">Списать и закрыть</button><button class="secondary" data-rollback-resolve="${h(r.id)}">Закрыть без списания</button>`
    :`<button class="secondary" data-rollback-resolve="${h(r.id)}">Разбор завершён</button>`,facts:rollbackFacts(r)}));

const networkNames=(s:ChainGatewayStatus)=>{const names=new Map([...(s.payouts?.networks??[]).map(n=>[n.id,n.name] as const),...s.networks.map(n=>[n.id,n.name] as const)]);return(id:string)=>names.get(id)??id;};
/** How many decisions wait for the owner, also those past the lists the report carries. */
export function decisionCount(s:ChainGatewayStatus){
  const now=Date.now(),stuck=(s.payouts?.networks??[]).filter(n=>stuckPayout(n,now)&&n.queue.inflight!.payout?.state==='sending').length;
  return(s.payouts?.approvalTotal??0)+stuck+(s.depositCheckTotal??(s.depositChecks??[]).filter(waitsForOwner).length)+Math.max(s.rollbackTotal??0,(s.rollbacks??[]).filter(r=>r.state!=='resolved').length);
}
/** Problems of the networks. What waits for a decision is on the first page with its buttons, so its reminders are left out. */
export const networkProblems=(s:ChainGatewayStatus)=>chainAttention(s,Date.now()).filter(i=>!/твоего (решения|разбора)|ждёт тебя на «Главной»/.test(i.text));

export function decisionsView(s:ChainGatewayStatus){
  const name=networkNames(s),rows=[...payoutRows(s,name),...depositRows(s,name),...rollbackRows(s,name)],total=decisionCount(s),problems=networkProblems(s),shown=problems.slice(0,3);
  return`<section class="panel decisions"><div class="section-head"><h2>Ждёт твоего решения</h2><span class="muted">${total?`${count(total)} ${plural(total,'заявка','заявки','заявок')}`:''}</span></div>`
    +(rows.length?rows.map(decisionRow).join(''):`<p class="decisions-empty">${total?'Заявки есть, но их список не пришёл. Обнови страницу.':'Заявок нет, всё решено.'}</p>`)
    +(rows.length&&total>rows.length?`<p class="panel-copy">Показаны ${count(rows.length)} из ${count(total)}, остальные появятся после решения этих.</p>`:'')
    +shown.map(i=>{const [head,...rest]=i.text.split(': ');return`<div class="network-alert ${i.level}"><p>${rest.length?`<strong>${h(head)}:</strong> ${h(rest.join(': '))}`:h(i.text)}</p><button class="text-button" data-open-network="${h(i.network)}">${i.network?'Открыть сеть':'Открыть сети'}</button></div>`;}).join('')
    +(problems.length>shown.length?`<div class="network-alert more"><p>И ещё ${count(problems.length-shown.length)} ${plural(problems.length-shown.length,'замечание','замечания','замечаний')} по сетям</p><button class="text-button" data-open-network="">Показать все</button></div>`:'')+`</section>`;
}

type NetworkLine={state:string;label:string;text:string};
/** One line about a network: what the owner has to know before opening it. */
function networkLine(id:string,s:ChainGatewayStatus,n?:ChainNetworkStatus,p?:ChainPayoutNetworkStatus):NetworkLine{
  const first=networkProblems(s).find(i=>i.network===id),text=first?capital(first.text.replace(/^Сеть [^:]+: /,'')):'';
  if(n?.halt)return{state:'failed',label:'Остановлена',text:'Пополнения не зачисляются, пока ты её не возобновишь'};
  if(p?.stop)return{state:'failed',label:'Вывод остановлен',text:'Выводы не отправляются, пока ты их не возобновишь'};
  if(first?.level==='critical')return{state:'failed',label:'Нужны действия',text};
  if(n?.limited)return{state:'review',label:'Поиск замедлен',text:'До 03:00 пополнения находятся медленнее'};
  if(first)return{state:'review',label:'Внимание',text};
  const pays=p?p.enabled&&!p.block:false;
  return n?{state:'finished',label:'Работает',text:pays?'Пополнения и выводы идут':'Пополнения идут, вывод выключен'}:{state:'off',label:'Только вывод',text:pays?'Выводы идут, приём выключен':'Приём и вывод выключены'};
}
/** The figures of a network the owner looks at first; everything else is in its technical data. */
function networkFacts(s:ChainGatewayStatus,n?:ChainNetworkStatus,p?:ChainPayoutNetworkStatus){
  const wei=(v:string|null|undefined)=>/^[0-9]{1,78}$/.test(v??'')?BigInt(v!):null;
  const gas=p?{have:p.balances.gasWei,low:p.balances.lowGasWei,symbol:p.symbol}:n?.sweep?{have:n.sweep.gas.balanceWei,low:n.sweep.gas.lowWei,symbol:n.sweep.symbol}:null;
  const have=wei(gas?.have),low=wei(gas?.low),short=have!==null&&low!==null&&have<low;
  const swept=n?(s.sweeps??[]).filter(r=>r.network===n.id&&r.state==='final').reduce((at,r)=>Math.max(at,r.createdAt),0):0;
  const share=n?Math.max(...(['primary','secondary'] as const).map(role=>n.usage[role].budget>0?Math.floor(n.usage[role].requests*100/n.usage[role].budget):0)):0;
  return`<dl class="network-facts">${gas?fact('Монета на комиссии',have===null?'ещё не проверялась':`<b class="${short?'warning':''}">${chainNativeAmount(gas.have,'down')} ${h(gas.symbol)}${short?`, нужно от ${chainNativeAmount(gas.low,'up')}`:''}</b>`):''}`
    +(n?fact('Ждут подтверждения',`${count(n.pending.count)} ${plural(n.pending.count,'пополнение','пополнения','пополнений')}`):'')
    +(p?fact('В кошельке казино',p.balances.tokens.length?p.balances.tokens.map(t=>`${money(t.units)} ${h(t.token)}`).join(', '):'ещё не проверялось'):'')
    +(p?.limits?fact('Выведено за 24 часа',`${money(p.limits.casinoSentUnits)} из ${money(p.limits.casinoDayUnits??p.limits.casinoDailyUnits)}`):'')
    +(n?fact('Запросы к сети за сутки',`${share}%`)+(n.sweep?fact('Последний сбор',swept?h(date(swept)):'не было'):''):'')+`</dl>`;
}
function networkCard(id:string,s:ChainGatewayStatus,open:boolean,n?:ChainNetworkStatus,p?:ChainPayoutNetworkStatus){
  const line=networkLine(id,s,n,p),halt=n?.halt?CHAIN_HALT_TEXT[n.halt.kind]??CHAIN_HALT_TEXT.unknown:undefined;
  const stat=(title:string,value:string,level='')=>`<li class="${level}"><span>${title}:</span> <strong>${value}</strong></li>`;
  const safety=!n?'':n.safety.running&&n.safety.startedAt!==null?'идёт с '+date(n.safety.startedAt):n.safety.nextAt!==null?'следующая '+date(n.safety.nextAt):'ещё не проходила';
  return`<details class="network-card" data-network="${h(id)}"${open||n?.halt||p?.stop?' open':''}><summary class="network-title"><h3>${h(n?.name??p!.name)}</h3><span class="badge ${line.state}">${h(line.label)}</span><span class="network-line">${h(line.text)}</span><span class="fold-more"></span></summary><div class="network-body">`
    +(n?.halt&&halt?`<div class="network-halt"><strong>${h(halt.title)}</strong><span>${n.halt.at===null?'Время остановки не сохранено':'Остановлена '+h(date(n.halt.at))}</span><p>${h(halt.advice)}</p><details><summary>Подробнее</summary><code>${h(n.halt.reason)}</code></details><button class="primary" data-resume="${h(id)}">Возобновить сеть</button></div>`:'')
    +(p?payoutStop(p):'')+networkFacts(s,n,p)
    +`<details class="network-tech"><summary>Технические данные</summary><p class="network-note">Код сети: <code>${h(id)}</code></p>`
    +(n?providerUsage(n,'primary')+providerUsage(n,'secondary')+`<p class="network-note">Счётчик обнулится ${h(date(s.resetAt))}.</p>`
      +(n.limited?'<p class="network-limited">Суточный предел исчерпан: поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления не замедляются.</p>':'')
      +`<ul class="network-stats">${stat('Поиски игроков',`идут ${count(n.searches.active)}, ждут проверки ${count(n.searches.due)}`)}${stat('Ждут подтверждения',count(n.pending.count)+(n.pending.oldestAt!==null?', самый старый с '+h(date(n.pending.oldestAt)):''))}${stat('Не подтверждены после 10 попыток',count(n.pending.stuck),n.pending.stuck?'warning':'')}${stat('Отложенные блоки',`${count(n.skipped.open)}, не читаются после 5 попыток: ${count(n.skipped.stuck)}`,n.skipped.stuck?'critical':'')}${stat('На ручном разборе',`${count(n.review.count)} на ${money(n.review.units)} USD`,n.review.count?'warning':'')}${n.risk?stat('Проверка отправителя',depositRiskText(n.risk),n.risk.review||n.risk.mode===null?'warning':''):''}${n.risk?.stranded&&(n.risk.stranded.addresses||n.risk.frozen)?stat('Зачислено, но не соберётся',h(chainStrandedText(n.risk.stranded,money)),n.risk.stranded.addresses?'warning':''):''}${n.finality?stat('Зачисление',h(finalityText(n.finality)),n.finality.rolledBack?'critical':n.finality.stuck?'warning':''):''}${stat('Страховка',h(safety))}</ul>${n.sweep?sweepBlock(n.id,n.sweep):''}`:'')
    +(p?payoutBlock(p,s.enabled,s.payouts?.signer):'')+`</details></div></details>`;
}
const DEPOSIT_CHECK_STATE:Record<string,readonly[string,string]>={review:['pending','Зачисляется'],checking:['pending','Проверяется'],frozen:['failed','Заморожено']};
/** Deposits the owner has nothing to decide about: still being checked, being credited by his word, and his freezes of the last 7 days. */
function otherDeposits(s:ChainGatewayStatus,name:(id:string)=>string){
  const rows=(s.depositChecks??[]).filter(r=>!waitsForOwner(r));if(!rows.length)return'';
  return fold('gateway-deposit-checks','Проверяются и заморожены',rows.length,`<div class="payout-list">${rows.map(r=>{
    const [badgeClass,stateText]=DEPOSIT_CHECK_STATE[r.state]??['review',String(r.state)];
    return`<article class="deposit-check" data-deposit="${h(r.id)}"><div class="payout-head"><div><strong class="payout-amount">${money(r.units)} ${h(r.token)}</strong><small>${h(name(r.network))}</small></div>${playerLink(r.playerId,r.playerName)}<span class="badge ${badgeClass}">${stateText}</span></div><dl class="payout-facts">${depositFacts(r)}</dl>${r.state==='frozen'?`<p class="muted">${h(chainDepositFrozenText(r,date,s.networks.some(n=>n.id===r.network)))}</p>`:''}</article>`;
  }).join('')}</div>`);
}
/** Reviews of lost deposits closed in the last 7 days: a write-off made by mistake is given back here. */
function closedRollbacks(s:ChainGatewayStatus,name:(id:string)=>string){
  const rows=(s.rollbacks??[]).filter(r=>r.state==='resolved');if(!rows.length)return'';
  return fold('gateway-rollbacks','Разобранные пополнения',rows.length,`<div class="payout-list">${rows.map(r=>`<article class="deposit-check" data-rollback="${h(r.id)}"><div class="payout-head"><div><strong class="payout-amount">${money(r.units)} ${h(r.token)}</strong><small>${h(name(r.network))}${r.resolvedAt!==null?', разбор '+h(date(r.resolvedAt)):''}</small></div>${playerLink(r.playerId,r.playerName)}<span class="badge finished">Разбор завершён</span></div><dl class="payout-facts">${rollbackFacts(r)}</dl>${chainRollbackReturnable(r)?`<div class="payout-actions"><button class="secondary" data-rollback-return="${h(r.id)}">Вернуть игроку</button></div>`:''}</article>`).join('')}</div>`);
}
const table=(head:string,rows:string,columns:number,empty:string)=>`<div class="table-scroll"><table class="cards"><thead><tr>${head}</tr></thead><tbody>${rows||`<tr><td colspan="${columns}"><div class="table-empty">${empty}</div></td></tr>`}</tbody></table></div>`;
/** The latest payouts of all players with their state and transaction. */
function payoutRecent(s:ChainGatewayStatus,name:(id:string)=>string){
  const p=s.payouts!,rows=p.recent.map(r=>{
    const [badgeClass,stateText]=PAYOUT_STATE[r.state]??['review',h(String(r.state))];
    const how=[r.approval==='auto'?'одобрен автоматически':r.approval==='owner'?'одобрен владельцем':'',r.endReason?PAYOUT_END[r.endReason]??r.endReason:'',r.cancelRequestedAt!==null&&!r.endReason?'отмена запрошена':'',
      r.depositWait?'ждёт окончательного подтверждения пополнения игрока':''].filter(Boolean).join(', ');
    return`<tr><td>${playerLink(r.playerId,r.playerName)}<small>${h(date(r.createdAt))}</small></td><td class="number"><strong>${money(r.units)} ${h(r.token)}</strong><small>${h(name(r.network))}</small></td><td data-label="Адрес"><code title="${h(r.address)}">${h(shortHash(r.address))}</code></td><td data-label="Транзакция">${r.txHash?`<code title="${h(shownHash(r.network,r.txHash))}">${h(shortHash(shownHash(r.network,r.txHash)))}</code>`:'<span class="muted">нет</span>'}</td><td class="payout-how"><span class="badge ${badgeClass}">${stateText}</span>${how?`<small>${h(capital(how))}</small>`:''}</td></tr>`;
  }).join('');
  return fold('gateway-payout-recent','Последние выводы',p.recent.length,table('<th>Игрок</th><th class="number">Сумма</th><th>Адрес</th><th>Транзакция</th><th>Состояние</th>',rows,5,'Выводов пока не было'));
}
export function networksView(s:ChainGatewayStatus,opened:ReadonlySet<string>){
  const name=networkNames(s),items=networkProblems(s),network=(id:string)=>id?h(name(id)):'Шлюз',payouts=s.payouts?.networks??[];
  const reviews=s.reviews.map(r=>`<tr><td>${playerLink(r.playerId,r.playerName)}<small>${h(date(r.createdAt))}</small></td><td class="number"><strong>${money(r.units)} ${h(r.token)}</strong><small>${network(r.network)}</small></td><td data-label="Транзакция"><code title="${h(shownHash(r.network,r.txHash))}">${h(shortHash(shownHash(r.network,r.txHash)))}</code></td></tr>`).join('');
  const alerts=s.alerts.map(a=>{
    const [badgeClass,levelText]=ALERT_LEVEL_TEXT[CHAIN_ALERT_LEVEL[a.code]??'warning'],text=chainAlertText(a,name(a.network),money);
    const detail=a.params?.detail??(a.code==='halt'?a.params?.reason:undefined);
    return`<tr><td class="alert-event"><strong>${h(text.title)}</strong><small>${h(text.advice)}</small>${detail!==undefined&&detail!==''?`<details><summary>Подробнее</summary><code>${h(detail)}</code></details>`:''}</td><td>${network(a.network)}<small>${h(date(a.lastAt))}</small></td><td><span class="badge ${badgeClass}">${levelText}</span>${a.repeats>1?`<small>${count(a.repeats)} ${plural(a.repeats,'раз','раза','раз')} за сутки</small>`:''}</td></tr>`;
  }).join('');
  const symbols=new Map(s.networks.map(n=>[n.id,n.sweep?.symbol??'']));
  const sweeps=(s.sweeps??[]).map(r=>{
    const [badgeClass,stateText]=SWEEP_STATE[r.state==='released'?r.endReason??'rejected':r.state]??['review',String(r.state)];
    const swept=r.sweptUnits!==null?money(r.sweptUnits):r.state==='open'?`<span class="muted">ожидается ${money(r.expectedUnits)}</span>`:'<span class="muted">не собрано</span>';
    const fee=r.feeWei!==null?`${chainNativeAmount(r.feeWei)} ${h(symbols.get(r.network)??'')}`.trim():`<span class="muted">${r.state==='open'?'ещё нет':'нет'}</span>`;
    return`<tr><td>${network(r.network)}, ${h(r.token)}<small>${h(date(r.createdAt))}</small></td><td class="number" data-label="Собрано">${swept}<small>${count(r.addresses)} ${plural(r.addresses,'адрес','адреса','адресов')}</small></td><td class="number" data-label="Комиссия">${fee}</td><td data-label="Транзакция">${r.txHash?`<code title="${h(shownHash(r.network,r.txHash))}">${h(shortHash(shownHash(r.network,r.txHash)))}</code>`:'<span class="muted">нет</span>'}</td><td><span class="badge ${badgeClass}">${stateText}</span></td></tr>`;
  }).join('');
  const frozen=(s.frozen??[]).map(r=>`<tr><td>${playerLink(r.playerId,r.playerName)}<small>${network(r.network)}, ${h(r.token)}</small></td><td class="number"><strong>${money(r.units)}</strong>${r.emptiedAt!==undefined?`<small class="emptied">расхождение ${h(date(r.emptiedAt))}</small>`:''}</td><td data-label="Адрес"><code title="${h(r.address)}">${h(shortHash(r.address))}</code></td><td data-label="Заморожен">${h(date(r.since))}</td><td data-label="Проверка">${h(date(r.checkedAt))}</td></tr>`).join('');
  const telegram=s.enabled?chainTelegramText(s.telegram,date):null,usage=s.depositRiskUsage;
  const services=[...(s.payouts?chainSanctionsLines(s.payouts.sanctions,date).map(l=>`<li class="${l.failed?'warning':''}">${h(l.text)}</li>`):[]),
    ...(usage?[`<li>Запросы к MistTrack за сутки: ${count(usage.requests)} из ${usage.budget===null?'лимит не задан':count(usage.budget)}.</li>`]:[]),
    ...(telegram===null?[]:[`<li class="gateway-telegram${s.telegram?.fault?' warning':''}">${h(telegram)}</li>`])];
  const cards=[...s.networks.map(n=>networkCard(n.id,s,opened.has(n.id),n,payouts.find(p=>p.id===n.id))),...payouts.filter(p=>!s.networks.some(n=>n.id===p.id)).map(p=>networkCard(p.id,s,opened.has(p.id),undefined,p))];
  return(s.enabled?'':'<div class="undated gateway-off">Шлюз выключен на платёжном сервисе. Ниже сохранённые записи.</div>')
    +(s.unsavedAlerts>0?`<div class="undated gateway-unsaved">Ещё не сохранено уведомлений: ${count(s.unsavedAlerts)}. База платёжного сервиса не принимала записи.</div>`:'')
    +`<section class="panel networks"><div class="section-head"><h2>Сети</h2><span class="muted">Проверено в ${h(clock(s.generatedAt))}</span></div>${cards.join('')||'<div class="table-empty">Сетей в настройках нет</div>'}</section>`
    +(items.length?`<section class="panel attention"><div class="section-head"><h2>Требует внимания (${count(items.length)})</h2></div><ul>${items.map(i=>`<li class="${i.level}">${h(i.text)}</li>`).join('')}</ul></section>`:'')
    +(s.reviewTotal?fold('gateway-reviews','Пополнения на разборе',s.reviewTotal,`<p class="panel-copy">Их не зачислили автоматически. Проверь перевод и начисли деньги в карточке игрока. Запись останется в списке.</p>`+table('<th>Игрок</th><th class="number">Сумма</th><th>Транзакция</th>',reviews,3,'Переводов на разборе нет')):'')
    +otherDeposits(s,name)+closedRollbacks(s,name)+(s.payouts?payoutRecent(s,name):'')
    +(s.sweeps?fold('gateway-sweeps','Сбор в кошелёк казино',s.sweeps.length,table('<th>Сеть</th><th class="number">Собрано</th><th class="number">Комиссия</th><th>Транзакция</th><th>Состояние</th>',sweeps,5,'Сборов пока не было')):'')
    +(frozen?fold('gateway-frozen','Адреса, с которых сбор невозможен',s.frozen!.length,`<p class="panel-copy">Их заморозил эмитент монеты. Сервис проверяет адреса раз в сутки. «Расхождение»: на адресе меньше денег, чем в таблице, проверь его в обозревателе блоков.</p>`+table('<th>Игрок</th><th class="number">Сумма</th><th>Адрес</th><th>Заморожен</th><th>Проверка</th>',frozen,5,'')):'')
    +(services.length?fold('gateway-services','Проверки и уведомления',null,`<ul class="services">${services.join('')}</ul>`):'')
    +fold('gateway-alerts','События сетей',s.alerts.length,table('<th>Событие</th><th>Сеть</th><th>Важность</th>',alerts,3,'Событий нет'));
}
