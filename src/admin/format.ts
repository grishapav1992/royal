import {gameNames} from './gameNames';

export const h=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
/** Sources of the ledger that are not a casino game by their id: games against another player, wins of free spins, the fine of the club. */
export const gameTitle=(id:string):string=>id.startsWith('pvp:')?gameTitle(id.slice(4))+', с соперником':id.startsWith('reward:')?gameTitle(id.slice(7))+', бесплатные вращения':id==='club-fine'?'Штраф клуба':gameNames[id]??id;
export const money=(value:string|null|undefined)=>{
  if(value===null||value===undefined)return 'Не подтверждено';
  const n=BigInt(value),abs=n<0n?-n:n,fraction=(abs%1000000n).toString().padStart(6,'0').replace(/0+$/,'').padEnd(2,'0');
  return(n<0n?'−':'')+(abs/1000000n).toLocaleString('ru-RU')+','+fraction;
};
/** With a plus above zero: a change of a balance or the result of the casino. */
export const signed=(value:string)=>(BigInt(value)>0n?'+':'')+money(value);
export const tone=(value:string)=>BigInt(value)>0n?'positive':BigInt(value)<0n?'negative':'';
/** The amount as the owner types it and a spreadsheet reads it: no spaces between thousands, an ordinary minus. */
export const plain=(value:string)=>money(value).replace(/\s/g,'').replace('−','-');
export const units=(raw:string)=>{
  const v=raw.replace(/\s/g,'').replace(',','.');if(!/^\d{1,7}(\.\d{1,6})?$/.test(v))throw new Error('Укажи сумму с точностью до шести знаков.');
  const[a,b='']=v.split('.');return(BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'))).toString();
};
const MOSCOW={timeZone:'Europe/Moscow'} as const;
export const date=(at:number|null)=>at===null?'Дата не сохранена':new Intl.DateTimeFormat('ru-RU',{...MOSCOW,dateStyle:'short',timeStyle:'short'}).format(at);
export const clock=(at:number)=>new Intl.DateTimeFormat('ru-RU',{...MOSCOW,timeStyle:'short'}).format(at);
/** The day in Moscow as 2026-12-25: the days of the report and the date fields use the same form. */
export const day=(at:number)=>new Intl.DateTimeFormat('sv-SE',{...MOSCOW,year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
export const dayStart=(value:string)=>Date.parse(value+'T00:00:00+03:00');
export const DAY=86400000;
/** Today only the time, in this year the day with the time, before it the whole date. */
export const moment=(at:number|null,now=Date.now())=>{
  if(at===null)return'Без даты';const value=day(at),today=day(now);
  return value===today?clock(at):value.slice(0,4)===today.slice(0,4)?`${value.slice(8)}.${value.slice(5,7)}, ${clock(at)}`:date(at);
};
export const count=(n:number)=>n.toLocaleString('ru-RU');
export const capital=(text:string)=>text.slice(0,1).toUpperCase()+text.slice(1);
export const shortHash=(hash:string)=>hash.length>14?hash.slice(0,6)+'…'+hash.slice(-4):hash;
/** Russian noun form after a number: one, few (2-4) or many. */
export const plural=(n:number,one:string,few:string,many:string)=>{const a=Math.abs(n)%100,b=a%10;return a>10&&a<20?many:b===1?one:b>=2&&b<=4?few:many;};
export const playerLink=(id:string,name?:string,email?:string)=>id?`<button class="player-link" data-player="${h(id)}"><strong>${h(name??id.slice(0,8))}</strong>${email===undefined?'':`<small>${h(email)}</small>`}</button>`:'<span class="muted">Без игрока</span>';
/** A list that is needed rarely: only its title and size until it is opened. */
export const fold=(name:string,title:string,size:number|null,body:string,open=false)=>`<details class="panel fold ${name}"${open?' open':''}><summary><h2>${h(title)}${size===null?'':` (${count(size)})`}</h2><span class="fold-more"></span></summary>${body}</details>`;
