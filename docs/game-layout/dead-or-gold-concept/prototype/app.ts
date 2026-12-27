import { installGallery, sprite } from './targets.ts';
import { createSlotActions } from '../../../../templates/slot-primitive/src/actions.ts';
import { formatCents } from '../../../../templates/slot-primitive/src/index.ts';
import { createStoryboard, stories, symbols, tour, frames, presets, parse, type Scene } from './stories.ts';
declare const ART: Record<string,string>;
const get = <T extends HTMLElement = HTMLElement>(id:string) => document.getElementById(id) as T;
const button = (id:string) => get<HTMLButtonElement>(id);
const click = (id:string, action:() => void) => button(id).onclick = action;
const modal = get<HTMLDialogElement>('modal');
const board = get('board');
const demo = createStoryboard();
const {state} = demo;
const commands = createSlotActions(state,{bigWinMultiplier:50});
const minimal = matchMedia('(prefers-reduced-motion: reduce)');
const money = (cents:number|string) => '$' + formatCents(String(cents));
let draft = '0.10', at = 0, left = 0, rolling = false, autoTimer = 0;
const mult = (amount:number) => money(Number(parse(draft)) * amount);

const image = (id:number) => '<div class="icon">'+sprite(id)+'</div>';
const primary = (label:string) => '<button class="gold" id="ok">'+label+'</button>';
const note = '<p class="caption">Макет · Все суммы условные. Списаний нет.</p>';
const wait = (ms:number) => new Promise(resolve => setTimeout(resolve, minimal.matches ? 0 : ms));
const active = () => state.read().status === 'continue';
function show(heading:string, content:string, dismiss = true) {
  get('inside').innerHTML = (dismiss ? '<button id="x" aria-label="Закрыть">×</button>' : '') +
    '<h2 id="heading">'+heading+'</h2>'+content;
  if (dismiss) click('x', () => modal.close());
  modal.showModal();
  modal.scrollTop = 0;
}
function drawGrid(scene:Scene, highlight:boolean) {
  const view: { rows:number[], extra:number[], grid:number[][] } = stories[scene];
  board.className = highlight && view.rows.length ? 'resolved fire' : '';
  board.innerHTML = view.grid.map((ids,r) => {
    const hit = highlight && view.rows.includes(r);
    const extra = highlight && view.extra.includes(r);
    return '<div class="row '+(hit?'hit':extra?'extra':'')+'">'+ ids.map((id,n) =>
      '<div class="cell" style="--n:'+n+'" role="img" aria-label="'+
        (n===5?'Разыскивается. ':'')+symbols[id]+'">'+
        '<div class="target">'+sprite(n===5 ? id+16 : id)+'</div><i class="spring"></i><i class="lamp"></i></div>'
      ).join('')+(hit?'<i class="trace"></i>':'')+'</div>';
  }).join('');
}
function drawVault(opened:number[]) {
  const frame = frames[opened.length];
  get('shots').textContent = 'Патроны · '+frame.shots+' из 6';
  get('ammo').innerHTML = Array.from({length:6},(_,i) => '<i class="'+(i<frame.shots?'':'used')+'"></i>').join('');
  get('loot').textContent = 'Добыча ' + mult(frame.total);
  const safes = get('safes');
  const focus = safes.contains(document.activeElement);
  safes.replaceChildren();
  for (let n=0;n<12;n++) {
    const index = opened.indexOf(n);
    const b = document.createElement('button');
    b.disabled = index >= 0 || !frame.shots;
    const label = index<0 ? '' : frames[index+1].label;
    b.setAttribute('aria-label','Сейф '+(n+1)+' '+label);
    b.innerHTML = sprite(index<0 ? 11 : 15) + (label?'<b>'+label+'</b>':'');
    b.onclick = () => {
      const current = state.read();
      if (current.round && current.freeActions[0]) void commands.playFree(current.round,current.freeActions[0].id,[n]);
    };
    safes.append(b);
  }
  if (focus) safes.querySelector<HTMLButtonElement>('button:enabled')?.focus();
  get('status').textContent = opened.length ? 'Сейф '+(opened.at(-1)!+1)+' · '+frame.label : 'Выберите сейф для выстрела';
}
function controls() {
  get('game').querySelector('.balance strong')!.textContent = state.read().balanceLabel;
  const isLocked = rolling || active() || left>0;
  for (const id of ['less','more','buy','auto','change']) button(id).disabled = isLocked;
  button('less').disabled ||= Number(parse(draft))===10;
  button('more').disabled ||= Number(parse(draft))===10000;
  button('go').disabled = (active() || rolling) && !left;
  button('go').classList.toggle('busy',rolling);
  button('go').setAttribute('aria-label',left?'Стоп':'Крутить');
  button('go').querySelector('svg')!.style.display = left?'none':'';
  get('stop').hidden = !left;
  get('stop').textContent = 'Стоп '+left;
  button('scenes').disabled = rolling;
  button('help').disabled = rolling;
  button('lever').disabled = button('go').disabled || left>0;
  get('machine').classList.toggle('cranked',rolling);
  get('current').textContent = mult(1);
  get('cost').textContent = mult(100).replace(/\.00$/,'');
  setCounter('digits',mult(1));
}
function setCounter(id:string,label:string) {
  const box=get(id);
  const number=label.slice(1);
  box.textContent=number;
  box.style.setProperty('--size',String(Math.min(1,4.4/number.length)));
}
function displayWin(label:string) {
  get('gain').textContent=label;
  setCounter('total',label);
}
function render() {
  if (rolling) return;
  const round = state.read().round;
  const scene = round?.view.scene || 'idle';
  const vault = scene === 'vault';
  displayWin(money(round?.returnedCents ?? 0));
  board.hidden = vault;
  get('vault').hidden = !vault;
  if (vault) drawVault(round!.view.opened);
  else {
    drawGrid(scene,true);
    get('status').innerHTML = stories[scene].note +
      (round ? '<b>'+money(round.returnedCents)+'</b>' : '');
  }
  controls();
}
function halt() {
  left = 0;
  clearTimeout(autoTimer);
  controls();
}
function resume() {
  clearTimeout(autoTimer);
  if (!left || rolling || active() || modal.open || document.hidden) return;
  autoTimer = window.setTimeout(() => { if (!document.hidden && !modal.open && left) void next(); },950);
}
modal.addEventListener('close',resume);
document.addEventListener('visibilitychange',resume);
function award(title:string, cents:string, detail:string, vault=false) {
  show(title,image(vault?15:6)+'<strong class="value">'+money(cents)+'</strong><p>'+detail+'</p>'+primary('Продолжить'),false);
  const finish = () => {
    if (vault) {
      demo.reset();
      displayWin(money(cents));
      get('status').textContent = 'Последний патрон · Добыча '+ money(cents);
    }
    modal.close();
  };
  click('ok',finish);
  modal.oncancel = e => {e.preventDefault();finish();};
}
modal.addEventListener('close',() => {if (!modal.open) modal.oncancel = null;});
state.subscribe(render);
commands.subscribeFeedback(event => {
  if (event.type === 'free' && event.round.state === 'settled') {
    award('Сейфы открыты',event.round.returnedCents,'Шесть патронов и один дополнительный выстрел',true);
  }
});
async function play(scene:Scene, purchase=false, direct=false) {
  if (rolling || active()) return;
  rolling = true;
  controls();
  demo.cue(scene,purchase);
  await commands.bet(draft);
  if (left) left--;
  if (!purchase && !direct) {
    get('status').textContent = 'Сверяем приметы…';
    displayWin('$0.00');
    board.className = 'tipping';
    await wait(170);
    drawGrid(scene,false);
    board.classList.add('rolling');
    await wait(780);
    if (scene==='vault') {
      get('status').textContent='Три сейфа · Последний патрон';
      await wait(820);
    }
  }
  rolling=false;
  render();
  if (scene==='big') {
    rolling=true;controls();
    if (!direct) await wait(1230);
    rolling=false;controls();
    award('Большой куш',state.read().round!.returnedCents,'Динамит захватил ещё два ряда');
  }
  resume();
}
function next() { return play(tour[at++ % tour.length]); }
function reset() {halt(); at=0;demo.reset();}
function rules() {
  show('Как играть', '<ul><li>Сравните лицо слева и плакат WANTED справа в одном ряду.</li>'+
    '<li>Совпали? Охотница забирает четыре награды между ними. Золотая пуля удваивает добычу, динамит захватывает соседние ряды.</li>'+
    '<li>Три сейфа открывают «Последний патрон». На шесть выстрелов даются двенадцать сейфов. Внутри могут быть награды, множители или ещё один патрон.</li></ul>'+
    '<p class="caption">Сцены идут по сценарию. Выбор сейфа меняет место выстрела. Демо-баланс фиксирован.</p>'+note+primary('Понятно'));
  click('ok',()=>modal.close());
}
function buy() {
  show('Последний патрон',image(11)+'<p>6 патронов · 12 сейфов</p><p>Цена бонуса при ставке '+mult(1)+'<br>100 ставок за весь раунд</p>'+
    '<strong class="value">'+mult(100)+'</strong>'+note+primary('Купить за '+mult(100))+'<button class="minor" id="cancel">Отмена</button>');
  click('cancel',()=>modal.close());
  click('ok',()=>{modal.close(); void play('vault',true);});
}
function autoplay() {
  let count = 10;
  show('Автоигра','<p>Количество платных вращений</p><div class="options">'+
    [10,25,50,100].map(n => '<button data-n="'+n+'" class="'+(n===count?'active':'')+'">'+n+'</button>').join('')+'</div>'+
    '<p class="caption">В бонусе серия встанет на паузу.</p>'+primary('Старт'));
  modal.querySelectorAll<HTMLButtonElement>('[data-n]').forEach(b=>b.onclick=()=>{
    modal.querySelector('.active')?.classList.remove('active'); b.classList.add('active');count=Number(b.dataset.n);
  });
  click('ok',()=>{modal.close();left=count;void next();});
}
function setStake(cents:string) {
  draft = formatCents(cents);
  demo.reset();
  controls();
}
function stake() {
  show('Ставка за раунд','<div class="options stakes">'+presets.map(n=>'<button data-cents="'+n+'">'+money(n)+'</button>').join('')+
    '</div><input id="draft" aria-label="Своя ставка" inputmode="decimal" value="'+draft+'"><p id="valid">От $0.10 до $100.00</p>'+primary('Применить'));
  const input=get<HTMLInputElement>('draft');
  function validate() {
    button('ok').disabled = !parse(input.value);
    get('valid').textContent = (button('ok').disabled?'Введите сумму от':'От')+' $0.10 до $100.00';
  }
  input.oninput=validate;
  input.onkeydown=e=>{if(e.key==='Enter') button('ok').click();};
  modal.querySelectorAll<HTMLButtonElement>('[data-cents]').forEach(b=>b.onclick=()=>{input.value=formatCents(b.dataset.cents!);validate();});
  click('ok',()=>{const value=parse(input.value);if(value){setStake(value);modal.close();}});
}
function scenes() {
  halt();
  const labels = ['Начало','Выигрыш','Без пары','Большой куш','Сейфы','Цена бонуса','Автоигра','Загрузка'];
  show('Кадры макета','<div class="options scenes">'+labels.map((v,i)=>'<button data-to="'+i+'">'+v+'</button>').join('')+'</div>'+
    '<p class="caption">Выбор другого кадра сбрасывает текущую сцену. Вращения показывают примеры в заданном порядке.</p>'+note);
  modal.querySelectorAll<HTMLButtonElement>('[data-to]').forEach(b=>b.onclick=()=>{
    modal.close();
    reset();
    const id=Number(b.dataset.to);
    if(id===5) buy();
    else if(id===6) autoplay();
    else if(id===7) void loadArt(true);
    else if(id) {at=id;void play(tour[id-1],false,true);}
  });
}
function chat(open:boolean) {
  get('lobby').hidden = !open;
  if (open) get('messages').scrollTop = get('messages').scrollHeight;
  button('toggle').setAttribute('aria-expanded',String(open));
}
get<HTMLFormElement>('say').onsubmit=e=>{
  e.preventDefault();
  const field=get<HTMLInputElement>('message');
  if(!field.value.trim()) return;
  const row=document.createElement('p'),name=document.createElement('b');
  name.textContent='Вы · макет';row.append(name,document.createTextNode(field.value));
  get('messages').append(row);field.value='';row.scrollIntoView({block:'nearest'});
};
click('toggle',()=>chat(get('lobby').hidden));click('closeChat',()=>chat(false));
click('buy',buy);click('help',rules);click('scenes',scenes);click('change',stake);
click('less',()=>setStake([...presets].reverse().find(p=>Number(p)<Number(parse(draft)))||'10'));
click('more',()=>setStake(presets.find(p=>Number(p)>Number(parse(draft)))||'10000'));
click('auto',autoplay);click('go',()=>{if(left) halt();else void next();});
click('lever',()=>void next());
const images:HTMLImageElement[]=[];
let attempt=0;
async function loadArt(preview=false) {
  const current=++attempt;
  const loading=get('loading');
  const progress=loading.querySelector('progress')!;
  const counter=get('counter');
  const en=navigator.language.startsWith('en');
  const text=(n:number)=>en?'Cabinet: '+n+' of 1':'Загрузка тира · '+n+' из 1';
  loading.hidden=false;
  get('game').inert=true;
  button('retry').hidden=true;
  for (const img of images) URL.revokeObjectURL(img.src);
  images.length=0;
  counter.textContent=text(0);progress.value=0;
  try {
    for(const [key,url] of Object.entries(ART)) {
      let timer=0;
      const img=new Image();
      images.push(img);
      // Keep the large embedded image data out of inherited CSS properties.
      const bytes=atob(url.slice(url.indexOf(',')+1));
      const data=new Uint8Array(bytes.length);
      for(let i=0;i<bytes.length;i++) data[i]=bytes.charCodeAt(i);
      img.src=URL.createObjectURL(new Blob([data],{type:'image/webp'}));
      try {
        await Promise.race([img.decode(),new Promise((_,reject)=>{timer=window.setTimeout(reject,30000);})]);
      } finally {clearTimeout(timer);}
      if(current!==attempt)return;
      get('stage').style.setProperty('--'+key,'url("'+img.src+'")');
      installGallery(img.src);
      progress.value++;
      counter.textContent=text(progress.value);
      if(preview) await new Promise(resolve=>setTimeout(resolve,1400));
    }
    if(current!==attempt)return;
    loading.hidden=true;
    get('game').inert=false;
    render();
  } catch {
    if(current!==attempt)return;
    counter.textContent=en?'Image unavailable. No charge.':'Картинка не загрузилась. Ставка не списана.';
    button('retry').hidden=false;
    button('retry').textContent=en?'Retry':'Повторить';
    if(document.activeElement!==get('message'))button('retry').focus();
  }
}
click('retry',()=>void loadArt());
void loadArt();
