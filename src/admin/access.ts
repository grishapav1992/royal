import { confirmByCode,ConfirmationCancelled,letterOf,mountCodeForm,type SentCode } from './codeForm';
import type { AdminAccessKey,AdminAccessState,AdminAssertion,AdminQuestion,AdminRegistration } from '../shared/adminAccess';

// The entry of the cabinet: a code from a letter or, on a server that uses keys, the key of a device (Touch ID, Face ID, a phone).
// The key confirms money actions too, and a recovery code replaces a lost device.

type Api=(path:string,body?:unknown)=>Promise<any>;
const text=(bytes:ArrayBuffer)=>btoa(Array.from(new Uint8Array(bytes),b=>String.fromCharCode(b)).join('')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const binary=(value:string)=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const listed=(q:AdminQuestion):PublicKeyCredentialDescriptor[]=>q.keys.map(k=>({type:'public-key',id:binary(k.id),transports:k.transports as AuthenticatorTransport[]}));
const TIMEOUT=120_000,FRESH=4*60_000;

/** The answer of the browser in words of the cabinet. */
function fault(error:unknown){
  const name=(error as Error)?.name;
  if(name==='NotAllowedError'||name==='AbortError')return'Не получилось: запрос отменён или время вышло. Попробуй ещё раз.';
  if(name==='InvalidStateError')return'На этом устройстве ключ уже есть.';
  if(name==='SecurityError')return'Ключ не подходит к адресу этой страницы. Обнови страницу. Если не поможет, напиши разработчику: телефон и браузер ни при чём.';
  if(name==='NotSupportedError')return'Этот браузер не может создать или прочитать ключ. Открой кабинет в другом браузере.';
  return(error as Error).message;
}
const supported=()=>{if(!window.PublicKeyCredential||!navigator.credentials)throw new DOMException('','NotSupportedError');};
async function useKey(q:AdminQuestion):Promise<AdminAssertion>{
  supported();
  const key=await navigator.credentials.get({publicKey:{challenge:binary(q.challenge),rpId:q.host,allowCredentials:listed(q),userVerification:'required',timeout:TIMEOUT}}) as PublicKeyCredential;
  const answer=key.response as AuthenticatorAssertionResponse;
  return{id:text(key.rawId),clientData:text(answer.clientDataJSON),authenticator:text(answer.authenticatorData),signature:text(answer.signature)};
}
async function makeKey(q:AdminQuestion):Promise<AdminRegistration>{
  supported();
  const key=await navigator.credentials.create({publicKey:{challenge:binary(q.challenge),rp:{id:q.host,name:'Рояль'},user:{id:binary(q.user!.id),name:q.user!.name,displayName:q.user!.name},
    pubKeyCredParams:q.algorithms!.map(alg=>({type:'public-key',alg})),excludeCredentials:listed(q),attestation:'none',timeout:TIMEOUT,
    authenticatorSelection:{residentKey:'preferred',userVerification:'required'}}}) as PublicKeyCredential;
  const answer=key.response as AuthenticatorAttestationResponse,publicKey=answer.getPublicKey?.();
  if(!publicKey)throw new DOMException('','NotSupportedError');
  return{id:text(key.rawId),clientData:text(answer.clientDataJSON),authenticator:text(answer.getAuthenticatorData()),publicKey:text(publicKey),
    algorithm:answer.getPublicKeyAlgorithm(),transports:answer.getTransports?.()??[]};
}
/** Asked for before the press: Safari shows its window only right after one. */
function asker(api:Api,purpose:string){
  let at=0,question:Promise<AdminQuestion>;
  const renew=()=>{at=Date.now();question=api('access/question',{purpose});question.catch(()=>{});};
  renew();
  return{renew,take:()=>{if(Date.now()-at>FRESH)renew();return question;}};
}
/** One action at a time; its error stays under the form. */
function runner(host:HTMLElement,failed:()=>void=()=>{}){
  let busy=false;
  return async(action:()=>Promise<void>)=>{
    if(busy)return;busy=true;
    const error=host.querySelector<HTMLElement>('.form-error')!,buttons=host.querySelectorAll<HTMLButtonElement>('button');
    error.textContent='';buttons.forEach(b=>b.disabled=true);
    try{await action();}catch(reason){error.textContent=fault(reason);failed();}
    finally{busy=false;buttons.forEach(b=>b.disabled=false);}
  };
}
const deviceName=()=>{const ua=navigator.userAgent;return/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/.test(ua)?'Телефон Android':/Mac/.test(ua)?'Mac':/Windows/.test(ua)?'Компьютер Windows':'Моё устройство';};

type KeyForm={purpose:'enter'|'confirm'|'manage';title:string;note:string;button:string;here?:boolean;done:(answer:{by?:'key'|'code';grant?:string})=>void;onCancel?:()=>void};
/** The key, or a recovery code when the device is not at hand. here: a key of this site exists. */
function mountKeyForm(host:HTMLElement,api:Api,{purpose,title,note,button,here=true,done,onCancel}:KeyForm){
  const ask=here?asker(api,purpose):undefined;
  const draw=(byCode:boolean)=>{
    host.innerHTML=`<form class="key-form" novalidate><h2 id="key-title"></h2><p></p>${byCode?'<label>Запасной код<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" placeholder="XXXX-XXXX-XXXX-XXXX"></label>':''}<p class="form-error" role="alert"></p><button class="primary" type="submit"></button>${here?'<button type="button" class="text-button" data-switch></button>':''}${onCancel?'<button type="button" class="text-button" data-cancel>Отмена</button>':''}</form>`;
    const form=host.querySelector('form')!,code=form.querySelector('input'),primary=form.querySelector<HTMLButtonElement>('[type=submit]')!;
    form.querySelector('h2')!.textContent=title;form.querySelector('p')!.textContent=byCode?'Введи один из кодов, которые ты сохранил. Каждый работает один раз.':note;
    primary.textContent=byCode?'Продолжить':button;(code??primary).focus();
    const run=runner(form,()=>{if(!byCode)ask!.renew();});
    form.onsubmit=event=>{event.preventDefault();void run(async()=>{
      if(code&&!code.value.trim())throw new Error('Введи запасной код.');
      done(await api('access/'+purpose,code?{code:code.value}:{key:await useKey(await ask!.take())}));
    });};
    const other=form.querySelector<HTMLButtonElement>('[data-switch]');
    if(other){other.textContent=byCode?'Войти по ключу':'Нет устройства под рукой? Ввести запасной код';if(byCode&&purpose!=='enter')other.textContent='Подтвердить ключом';other.onclick=()=>draw(!byCode);}
    form.querySelector<HTMLButtonElement>('[data-cancel]')?.addEventListener('click',()=>onCancel!());
  };
  draw(!here);
}
function mountNewKey(host:HTMLElement,api:Api,question:AdminQuestion,{title,note,cancel,done,onCancel}:{title:string;note:string;cancel?:string;done:(codes?:string[])=>void;onCancel?:()=>void}){
  host.innerHTML=`<form class="key-form" novalidate><h2 id="key-title"></h2><p></p><label>Название ключа<input name="name" maxlength="40" autocomplete="off"></label><p class="form-error" role="alert"></p><button class="primary" type="submit">Создать ключ</button>${cancel?'<button type="button" class="text-button" data-cancel></button>':''}</form>`;
  const form=host.querySelector('form')!,name=form.querySelector('input')!,back=form.querySelector<HTMLButtonElement>('[data-cancel]');
  form.querySelector('h2')!.textContent=title;form.querySelector('p')!.textContent=note;name.value=deviceName();
  if(back){back.textContent=cancel!;back.onclick=()=>onCancel!();}
  form.querySelector<HTMLButtonElement>('[type=submit]')!.focus();
  // The question stays good until the server takes an answer to it, so a closed window of the browser costs nothing.
  const run=runner(form);
  form.onsubmit=event=>{event.preventDefault();void run(async()=>{
    if(!name.value.trim())throw new Error('Назови ключ, чтобы потом его узнать.');
    done((await api('access/keys',{name:name.value.trim(),key:await makeKey(question)})).codes);
  });};
}
/** Shown once: the server keeps only their hashes. */
function mountCodes(host:HTMLElement,codes:string[],done:()=>void){
  host.innerHTML=`<div class="key-codes"><h2 id="key-title">Сохрани запасные коды</h2><p>Они откроют кабинет, если устройство потеряется. Каждый работает один раз, второй раз мы их не покажем. Держи их не в почте.</p><ol>${codes.map(code=>`<li><code>${code}</code></li>`).join('')}</ol><div class="actions"><button type="button" class="secondary" data-copy>Скопировать</button><button type="button" class="secondary" data-save>Скачать файл</button></div><button type="button" class="primary" data-done>Я сохранил коды</button></div>`;
  const copy=host.querySelector<HTMLButtonElement>('[data-copy]')!,all=codes.join('\n')+'\n';
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(all);copy.textContent='Скопировано';}catch{copy.textContent='Не получилось, скачай файл';}};
  host.querySelector<HTMLButtonElement>('[data-save]')!.onclick=()=>{
    const link=document.createElement('a');link.href=URL.createObjectURL(new Blob(['Запасные коды кабинета «Рояль»\n\n'+all],{type:'text/plain;charset=utf-8'}));
    link.download='royal-zapasnye-kody.txt';link.click();window.setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  host.querySelector<HTMLButtonElement>('[data-done]')!.onclick=done;
}

type EntryOptions={message:string;done:()=>void};
/** A letter goes out only at a press: the page closes by itself every half an hour and must not write each time. */
function mountMailEntry(host:HTMLElement,api:Api,{message,done}:EntryOptions,returned=false){
  const letter=letterOf(api,'enter'),earlier=letter.earlier();
  const enterCode=(sent:SentCode)=>mountCodeForm(host,sent,{title:'Вход в кабинет',button:'Войти в кабинет',cancel:'Назад',send:letter.send,
    submit:async code=>{await api('access/enter',{challenge:letter.challenge(),code});letter.used();done();},onCancel:()=>mountMailEntry(host,api,{message,done},true)});
  if(earlier&&!returned){enterCode(earlier);return;}
  host.innerHTML=`<form class="key-form" novalidate><h2>Вход в кабинет</h2><p></p><p class="form-error" role="alert"></p><button class="primary" type="submit">Получить код</button>${earlier?'<button type="button" class="text-button" data-have>У меня уже есть код</button>':''}</form>`;
  const form=host.querySelector('form')!,run=runner(form);
  form.querySelector('p')!.textContent=(message?message+' ':'')+'Пришлём код на твою почту.';form.querySelector('button')!.focus();
  form.querySelector<HTMLButtonElement>('[data-have]')?.addEventListener('click',()=>enterCode(letter.earlier()??earlier!));
  form.onsubmit=event=>{event.preventDefault();void run(async()=>enterCode(await letter.send()));};
}
/** The step between the session of the club and the cabinet. */
export function mountEntry(host:HTMLElement,state:AdminAccessState,api:Api,{message,done}:EntryOptions){
  if(!state.keys){
    // Whoever has just signed in by a code is not asked for a second one.
    void api('access/enter',{}).then(done,()=>mountMailEntry(host,api,{message,done}));
    return;
  }
  const create=(question:AdminQuestion,first:boolean)=>mountNewKey(host,api,question,first
    ?{title:'Создай ключ входа',note:'Устройство попросит отпечаток, лицо или свой пароль. Дальше кабинет открывается только так.',done:codes=>codes?mountCodes(host,codes,done):done()}
    :{title:'Добавь новый ключ',note:'Ты вошёл по запасному коду. Создай ключ на этом устройстве, чтобы не тратить коды.',cancel:'Позже',done:()=>done(),onCancel:done});
  if(state.hosts.length){
    const here=state.hosts.includes(location.hostname);
    mountKeyForm(host,api,{purpose:'enter',title:'Кабинет владельца',button:'Войти по ключу',here,
      note:message||'Подтверди вход отпечатком, лицом или паролем устройства.',
      done:({by,grant})=>{if(by==='key'){done();return;}void api('access/question',{purpose:'create',grant}).then(q=>create(q,false),done);}});
    return;
  }
  host.innerHTML=`<form class="key-form" novalidate><h2>Защити кабинет</h2><p>Почты для входа больше мало. Создай ключ на этом устройстве: открывать кабинет и подтверждать деньги будешь отпечатком или лицом. Сначала пришлём код на твою почту.</p><p class="form-error" role="alert"></p><button class="primary" type="submit">Продолжить</button></form>`;
  const form=host.querySelector('form')!,run=runner(form);
  form.onsubmit=event=>{event.preventDefault();void run(async()=>{supported();const {grant}=await confirmByCode(api);create(await api('access/question',{purpose:'create',grant}),true);});};
}

let open:Promise<any>|undefined;
/** Asks for the key over whatever is on the screen. Requests made together share one question. */
export const confirmByKey=(api:Api):Promise<unknown>=>open??=askKey(api,'confirm').finally(()=>{open=undefined;});
/** Money: ten minutes of this session. A change of the keys: one permission, given to this page only. */
function askKey(api:Api,purpose:'confirm'|'manage'){
  return new Promise<{grant?:string}>((resolve,reject)=>{
    const dialog=document.createElement('dialog');dialog.className='code-dialog';dialog.setAttribute('aria-labelledby','key-title');document.body.append(dialog);
    let confirmed:{grant?:string}|undefined;
    dialog.onclose=()=>{dialog.remove();if(confirmed)resolve(confirmed);else reject(new ConfirmationCancelled());};dialog.showModal();
    mountKeyForm(dialog,api,{purpose,title:'Подтверди действие',note:'Отпечатком, лицом или паролем устройства.'+(purpose==='confirm'?' Подтверждение действует 10 минут.':''),button:'Подтвердить ключом',
      done:answer=>{confirmed=answer;dialog.close();},onCancel:()=>dialog.close()});
  });
}

type TabOptions={api:Api;ask:Api;notice:(message:string,error?:boolean)=>void;modal:(html:string)=>HTMLDialogElement;h:(value:unknown)=>string;date:(at:number)=>string;active:()=>boolean};
/** «Настройки», «Вход»: the keys and the recovery codes. */
export function createAccessTab({api,ask,notice,modal,h,date,active}:TabOptions){
  async function load(content:HTMLElement){
    const {keys,codesLeft}:{keys:AdminAccessKey[];codesLeft:number}=await api('access/keys');
    if(!active())return;
    content.innerHTML=`<section class="panel"><div class="section-head"><h2>Ключи входа</h2><button type="button" class="primary" data-add>Добавить ключ</button></div><p class="panel-copy muted">Ключом открывается кабинет и подтверждаются денежные действия. Добавь второе устройство на случай потери первого.</p>${keys.map(k=>`<div class="key-row"><div><strong>${h(k.name)}</strong><small>Добавлен ${h(date(k.createdAt))}. Последний раз ${h(date(k.usedAt))}${k.host===location.hostname?'':`. Работает на ${h(k.host)}`}</small></div>${keys.length>1&&(k.host!==location.hostname||keys.filter(other=>other.host===k.host).length>1)?`<button type="button" class="text-button" data-remove="${h(k.id)}" aria-label="Удалить ключ ${h(k.name)}">Удалить</button>`:''}</div>`).join('')}</section>
    <section class="panel access-codes"><div class="section-head"><h2>Запасные коды</h2><button type="button" class="secondary" data-codes>Создать новые</button></div><p class="panel-copy ${codesLeft<3?'warning':'muted'}">Осталось ${codesLeft} из 10. Новые коды заменяют прежние.</p></section>`;
    const act=(button:HTMLButtonElement,action:()=>Promise<void>)=>{button.onclick=async()=>{button.disabled=true;try{await action();}catch(error){notice((error as Error).message,true);}finally{button.disabled=false;}};};
    const codes=(list:string[])=>{const el=modal('<div class="entry-step"></div>');mountCodes(el.querySelector<HTMLElement>('.entry-step')!,list,()=>{el.close();void load(content);});};
    act(content.querySelector<HTMLButtonElement>('[data-add]')!,async()=>{
      const {grant}=await askKey(ask,'manage'),question:AdminQuestion=await api('access/question',{purpose:'create',grant}),el=modal('<div class="entry-step"></div>');
      mountNewKey(el.querySelector<HTMLElement>('.entry-step')!,api,question,{title:'Новый ключ',note:'Устройство попросит отпечаток, лицо или свой пароль. Телефон можно выбрать в окне браузера.',
        done:()=>{el.close();notice('Ключ добавлен.');void load(content);}});
    });
    act(content.querySelector<HTMLButtonElement>('[data-codes]')!,async()=>codes((await api('access/codes',await askKey(ask,'manage'))).codes));
    content.querySelectorAll<HTMLButtonElement>('[data-remove]').forEach(button=>act(button,async()=>{
      const key=keys.find(k=>k.id===button.dataset.remove)!,el=modal(`<h2>Удалить ключ «${h(key.name)}»?</h2><p>Он больше не откроет кабинет, а вход на других устройствах закроется.</p><p class="form-error" role="alert"></p><button type="button" class="secondary danger" data-yes>Удалить ключ</button>`);
      const run=runner(el);
      el.querySelector<HTMLButtonElement>('[data-yes]')!.onclick=()=>void run(async()=>{await api('access/keys/remove',{id:key.id,...await askKey(ask,'manage')});el.close();notice('Ключ удалён.');void load(content);});
    }));
  }
  return{load};
}
