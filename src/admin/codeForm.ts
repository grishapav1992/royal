/** Seconds until another letter; `kept` means that no new one is sent for now and the last code still works. */
export type SentCode={retryIn:number;kept:boolean;/** The code confirms money: its letter has a subject of its own. */money?:boolean;/** The letter went out before this page was opened or drawn again. */earlier?:boolean};
export type CodeFormOptions={title:string;button:string;cancel:string;
  send:()=>Promise<SentCode>;submit:(code:string)=>Promise<void>;onCancel:()=>void};

const clock=(seconds:number)=>`${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;

/** Six digits from a letter: the sign-in to the cabinet and the confirmation of a money action. */
export function mountCodeForm(host:HTMLElement,first:SentCode|undefined,{title,button,cancel,send,submit,onCancel}:CodeFormOptions){
  host.innerHTML=`<h2 id="code-title"></h2><p class="code-status" role="status"></p><form class="code-form" novalidate><label>Код из письма<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" required></label><p class="form-error" role="alert"></p><button class="primary" type="submit"></button></form><p><button type="button" class="text-button" data-resend></button></p><p><button type="button" class="text-button" data-cancel></button></p>`;
  const form=host.querySelector<HTMLFormElement>('.code-form')!,code=form.querySelector('input')!,primary=form.querySelector('button')!;
  const error=host.querySelector<HTMLElement>('.form-error')!,status=host.querySelector<HTMLElement>('.code-status')!;
  const resend=host.querySelector<HTMLButtonElement>('[data-resend]')!,back=host.querySelector<HTMLButtonElement>('[data-cancel]')!;
  host.querySelector('h2')!.textContent=title;primary.textContent=button;back.textContent=cancel;
  let busy=false,until=0;
  const refresh=()=>{
    const left=Math.max(0,Math.ceil((until-Date.now())/1000));
    primary.disabled=back.disabled=busy;code.readOnly=busy;resend.disabled=busy||left>0;
    resend.textContent=left?`Новый код через ${clock(left)}`:'Запросить новый код';
  };
  const timer=window.setInterval(()=>{if(host.isConnected&&form.isConnected)refresh();else window.clearInterval(timer);},1000);
  const sent=({retryIn,kept,money,earlier}:SentCode)=>{
    until=Date.now()+retryIn*1000;
    status.textContent=(kept?'Новое письмо пока не отправить. Введи код из последнего письма.':earlier?'Код уже отправлен на твою почту. Введи его или запроси новый.':'Код отправлен на твою почту и действует 10 минут. Проверь и папку «Спам».')
      +(money?' Тема письма: withdrawal confirmation code.':'');
    if(!kept)code.value='';
  };
  const run=async(action:()=>Promise<void>)=>{
    if(busy)return;busy=true;error.textContent='';refresh();
    try{await action();}catch(reason){error.textContent=(reason as Error).message;}finally{busy=false;refresh();code.focus();}
  };
  code.oninput=()=>{code.value=code.value.replace(/\D/g,'').slice(0,6);};
  form.onsubmit=event=>{
    event.preventDefault();
    if(!/^\d{6}$/.test(code.value)){error.textContent='Введи 6 цифр из письма.';code.focus();return;}
    void run(()=>submit(code.value));
  };
  resend.onclick=()=>void run(async()=>sent(await send()));
  back.onclick=()=>{if(!busy)onCancel();};
  if(first){sent(first);refresh();code.focus();}else{status.textContent='Отправляем код на твою почту…';void run(async()=>sent(await send()));}
}

/** Thrown when the owner closes the confirmation: the action was not saved. */
export class ConfirmationCancelled extends Error{status=403;constructor(){super('Действие не подтверждено. Подтверди его, чтобы выполнить.');}}

type Api=(path:string,body?:unknown)=>Promise<any>;
type Purpose='enter'|'confirm';
type Letter=SentCode&{challenge:string};
const LIFETIME=10*60_000,stored=(purpose:Purpose)=>'royal-cabinet-letter-'+purpose;
/**
 * A code fits only the request that sent it. A phone may reload the page while its owner reads the letter, so the tab keeps the request
 * until the code is used or ends; the six digits themselves are never kept. Without the storage the page works as before.
 */
export function letterOf(api:Api,purpose:Purpose){
  const read=():{challenge:string;until:number;ends:number;money?:boolean}|undefined=>{
    try{const kept=JSON.parse(sessionStorage.getItem(stored(purpose))??'null');return kept&&kept.ends>Date.now()?kept:undefined;}catch{return undefined;}
  };
  let challenge=read()?.challenge;
  return{
    challenge:()=>challenge,
    earlier():SentCode|undefined{const kept=read();return kept&&{retryIn:Math.max(0,Math.ceil((kept.until-Date.now())/1000)),kept:false,money:kept.money,earlier:true};},
    async send():Promise<SentCode>{
      const before=read(),sent:Letter=await api('confirm/code',{challenge,purpose}),now=Date.now();challenge=sent.challenge;
      const ends=sent.kept&&before?before.ends:now+LIFETIME;
      try{sessionStorage.setItem(stored(purpose),JSON.stringify({challenge,until:now+sent.retryIn*1000,ends,money:sent.money}));}catch{/* Private mode. */}
      return sent;
    },
    used(){challenge=undefined;try{sessionStorage.removeItem(stored(purpose));}catch{/* Private mode. */}},
  };
}
let open:Promise<any>|undefined;
/** Asks for the code over whatever is on the screen and gives the answer of the server. Requests made together share one question. */
export function confirmByCode(api:Api):Promise<any>{
  return open??=new Promise<any>((resolve,reject)=>{
    const dialog=document.createElement('dialog');dialog.className='code-dialog';dialog.setAttribute('aria-labelledby','code-title');document.body.append(dialog);
    const letter=letterOf(api,'confirm');let confirmed:unknown;
    dialog.onclose=()=>{dialog.remove();open=undefined;if(confirmed)resolve(confirmed);else reject(new ConfirmationCancelled());};
    dialog.showModal();
    mountCodeForm(dialog,letter.earlier(),{title:'Подтверди действие',button:'Подтвердить',cancel:'Отмена',
      send:letter.send,submit:async code=>{confirmed=await api('confirm',{challenge:letter.challenge(),code});letter.used();dialog.close();},
      onCancel:()=>dialog.close()});
  });
}
