// Static mockup of the card tables redesign. Real dealers, real payouts, fake rounds.
// Open /docs/game-layout/card-games-redesign/mockup.html?scene=<id>&state=start|result&phone=1
import { DEALER_PROFILES } from '../../../src/shared/cardTables';
import { drawDealer, DEALER_SIZE } from '../../../src/game/dealerArt';
import { blackjackTargetMultiplier, BLACKJACK_TARGET_COUNTS, pokerTargetMultiplier, POKER_TARGET_COUNTS } from '../../../src/shared/casinoBatchVariants';
import { duelMultiplier, duelWinChance, warMultiplier } from '../../../src/shared/casinoNextVariants';

const q = new URLSearchParams(location.search);
const scene = q.get('scene') ?? 'bj', result = q.get('state') === 'result', phone = q.get('phone') === '1';
if (phone) document.body.classList.add('phone');
const root = document.getElementById('root')!;

const RED = new Set(['♥', '♦']);
const card = (v?: string, cls = '') => {
  if (!v) return `<div class="card back ${cls}"></div>`;
  const s = v.slice(-1), r = v.slice(0, -1);
  return `<div class="card ${RED.has(s) ? 'red' : ''} ${cls}"><span class="ix">${r}<i>${s}</i></span><span class="pip">${s}</span><span class="ix b">${r}<i>${s}</i></span></div>`;
};
const x = (m: number) => '×' + Number(m).toLocaleString('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const pct = (p: number) => (p * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%';
const usdt = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: n % 1 ? 2 : 0 }) + ' USDT';
const C52_3 = 22100;

type Spot = { label: string; sub: string; mult: number; chance: number; on?: boolean; hit?: boolean };
const spots = (list: Spot[], stake: number) => `<div class="ct-spots ${list.length === 4 ? 'four' : ''}" style="--n:${list.length}">${list.map(s =>
  `<div class="spot ${s.on ? 'on' : ''} ${s.hit ? 'hit' : ''}">${s.on ? `<span class="chipstack ${stake >= 50 ? 'c50' : ''}">${stake}</span>` : ''}<strong>${s.label}</strong><b>${x(s.mult)}</b><small>${s.sub} · ${pct(s.chance)}</small></div>`).join('')}</div>`;

function dealerTable(id: keyof typeof DEALER_PROFILES, title: string, kind: string, body: string, stake: number, bubble: string, ribbon = '') {
  const p = DEALER_PROFILES[id];
  root.innerHTML = `<div class="win"><section class="ct" style="--felt:${p.tableColor}">
   <header class="ct-top"><div><small>Стол ${p.name} · этаж 3</small><h1>${title}</h1></div>
    <div class="ct-tools"><span class="ct-balance"><small>Баланс · демо</small><b>${usdt(1000)}</b></span><button class="ct-icon" title="Правила и выплаты">?</button><button class="ct-icon" title="Проверить партию">↻</button></div></header>
   <div class="ct-scene">
    <div class="ct-dealer"><canvas width="${DEALER_SIZE.width * 3}" height="${DEALER_SIZE.height * 3}"></canvas><div class="ct-bubble"><small>${p.name}</small>${bubble}</div></div>
    <div class="ct-felt"><div class="ct-print">Royal · ${kind}</div>${body}</div>
   </div>${ribbon}
   <footer class="ct-bar"><div class="ct-chips"><span>Ставка</span>${[10, 50, 100, 500].map(v => `<button class="chip v${v} ${v === stake ? 'on' : ''}">${v}</button>`).join('')}</div>
    <button class="ct-deal">${result ? 'Ещё раз' : 'Раздать'} · ${usdt(stake)}<small>${result ? 'те же условия' : 'выбери поле на столе'}</small></button></footer>
  </section></div>`;
  const canvas = root.querySelector('canvas')!, c = canvas.getContext('2d')!;
  c.scale(3, 3); drawDealer(c, p, result ? (ribbon.includes('lose') ? 'lose' : 'win') : 'idle', 3);
}
const win = (amount: number, label = 'Выигрыш') => `<div class="ct-result"><small>${label}</small><b>${usdt(amount)}</b><span>зачислено на баланс</span></div>`;
const lose = (text: string, label = 'Не в этот раз') => `<div class="ct-result lose"><small>${label}</small><b>${text}</b><span>один фронт взят</span></div>`;

function blackjack() {
  const stake = 10, m = blackjackTargetMultiplier('21');
  const body = `<div class="ct-play"><div class="ct-cards">${result ? card('7♥') + card('6♣') + card('8♦') : card() + card() + card()}</div>
    <div class="ct-score"><small>Счёт</small><b>${result ? 21 : '?'}</b><small>${result ? 'три карты' : 'туз 11 или 1'}</small></div></div>` +
    spots([
      { label: '17–18', sub: 'первый диапазон', mult: blackjackTargetMultiplier('17-18'), chance: BLACKJACK_TARGET_COUNTS['17-18'] / C52_3 },
      { label: '19–20', sub: 'второй диапазон', mult: blackjackTargetMultiplier('19-20'), chance: BLACKJACK_TARGET_COUNTS['19-20'] / C52_3 },
      { label: 'Ровно 21', sub: 'точная сумма', mult: m, chance: BLACKJACK_TARGET_COUNTS['21'] / C52_3, on: true, hit: result },
    ], stake);
  dealerTable('variant-blackjack-target', '21: тройной расклад', '21', body, stake, result ? 'Ровно двадцать одно!' : 'Выбирай поле, раздаю три карты', result ? win(stake * m) : '');
}
function poker() {
  const stake = 50, m = pokerTargetMultiplier('pair');
  const body = `<div class="ct-play"><div class="ct-cards fan">${result ? card('Д♠', 'hi') + card('Д♥', 'hi') + card('5♦') : card() + card() + card()}</div></div>` +
    spots([
      { label: 'Пара', sub: 'пара или тройка', mult: m, chance: POKER_TARGET_COUNTS.pair / C52_3, on: true, hit: result },
      { label: 'Флеш', sub: 'одна масть', mult: pokerTargetMultiplier('flush'), chance: POKER_TARGET_COUNTS.flush / C52_3 },
      { label: 'Стрит', sub: 'три подряд', mult: pokerTargetMultiplier('straight'), chance: POKER_TARGET_COUNTS.straight / C52_3 },
    ], stake);
  dealerTable('variant-triple-poker', 'Три карты: комбинация', 'Three card club', body, stake, result ? 'Пара дам, поздравляю!' : 'Три карты откроются вместе', result ? win(stake * m) : '');
}
function duel() {
  const stake = 10, gap = 3, bands = [['tie', 'Равные', 'разрыв 0'], ['near', 'Рядом', 'разрыв 1–3'], ['middle', 'Средний', 'разрыв 4–7'], ['far', 'Далеко', 'разрыв 8–12']] as const;
  const inBand = (g: number) => g >= 1 && g <= 3;
  const body = `<div class="ct-play"><div><div class="ct-label">Дракон</div>${card(result ? '7♥' : undefined)}</div>
    <div class="ct-gap"><small>Разрыв</small><b>${result ? gap : '?'}</b><small>туз младший</small></div>
    <div><div class="ct-label">Тигр</div>${card(result ? '4♠' : undefined)}</div></div>
    <div class="ct-ruler">${Array.from({ length: 13 }, (_, g) => `<span class="${result && g === gap ? 'hit' : inBand(g) ? 'in' : ''}">${g}</span>`).join('')}</div>` +
    spots(bands.map(([id, label, sub]) => ({ label, sub, mult: duelMultiplier(id), chance: duelWinChance(id), on: id === 'near', hit: result && id === 'near' })), stake);
  dealerTable('variant-duel', 'Дракон: точный разрыв', 'Дракон и тигр', body, stake, result ? 'Разрыв три, попадание!' : 'Угадай расстояние между картами', result ? win(stake * duelMultiplier('near')) : '');
}
function war() {
  const stake = 10, half = stake / 2, w = warMultiplier('shield', 'win');
  const front = (n: number, me?: string, dealer?: string, outcome = '') => `<div class="ct-front ${outcome === 'win' ? 'won' : ''}"><header>Фронт ${n} · <span>${usdt(half)}</span></header>
     <div class="pair">${card(me, outcome === 'win' ? 'hi' : outcome === 'loss' ? 'dim' : '')}<em class="vs">против</em>${card(dealer, outcome === 'loss' ? 'hi' : outcome === 'win' ? 'dim' : '')}</div>
     <div class="who"><span>Ты</span><span>Крупье</span></div><footer>${outcome === 'win' ? 'Взят · ' + usdt(half * w) : outcome === 'loss' ? 'Потерян' : 'Победа ' + x(w)}</footer></div>`;
  const body = `<div class="ct-play"><div class="ct-fronts">${result ? front(1, 'К♣', '9♥', 'win') + front(2, '5♦', 'В♠', 'loss') : front(1) + front(2)}</div></div>` +
    spots([
      { label: 'Щит', sub: `ничья ${x(warMultiplier('shield', 'tie'))}`, mult: w, chance: 0.4706, on: true },
      { label: 'Атака', sub: 'ничья проигрывает', mult: warMultiplier('attack', 'win'), chance: 0.4706 },
    ], stake);
  dealerTable('variant-war', 'Война: два фронта', 'Два фронта', body, stake, result ? 'Один фронт наш, один мой' : 'Каждый фронт получает половину ставки', result ? lose(`${usdt(half * w)} из ${stake}`, 'Возвращено') : '');
}

function pvp(kind: 'durak' | 'transfer' | 'eights' | 'eights-suit') {
  const title = { durak: 'Подкидной дурак', transfer: 'Переводной дурак', eights: 'Восьмёрки', 'eights-suit': 'Восьмёрки' }[kind];
  const isEights = kind.startsWith('eights');
  const opp = `<div class="seat"><div class="ava">В</div><div class="nm"><b>Влад</b><small>5 карт</small></div><span class="turn">${isEights ? 'Ждёт' : 'Атакует'}</span></div>
    <div class="opp-hand">${Array.from({ length: 5 }, () => card()).join('')}</div>`;
  let mid: string, hand: string, actions: string, msg: string, overlay = '';
  if (isEights) {
    mid = `<div class="deck"><div class="card back stock"></div><span class="count">Колода 22</span></div>
      <div class="eights-pile">${card('9♥')}<div class="suitnow">Масть<b style="color:#e46a72">♥</b>или ранг 9</div></div><div></div>`;
    const cards: [string, string][] = [['9♠', 'ok'], ['В♥', 'ok'], ['8♦', kind === 'eights-suit' ? 'pick' : 'ok'], ['К♣', 'dim'], ['3♠', 'dim'], ['Т♦', 'dim']];
    hand = cards.map(([v, c]) => card(v, c)).join('');
    actions = `<button>Взять из колоды</button>`;
    msg = 'Твой ход: <span>положи масть ♥ или девятку</span>';
    if (kind === 'eights-suit') overlay = `<div class="suitpick"><h2>Восьмёрка меняет масть</h2><p>Какую масть заказать сопернику?</p><div>
      <button>♠<small>Пики</small></button><button class="r">♥<small>Червы</small></button><button class="r">♦<small>Бубны</small></button><button>♣<small>Трефы</small></button></div></div>`;
  } else {
    const transfer = kind === 'transfer';
    mid = `<div class="deck"><span class="trumpbadge">Козырь ♣</span>${card('10♣', 'trump')}<div class="card back stock"></div><span class="count">Колода 14</span></div>
      <div class="bouts">${transfer ? '' : `<div class="bout">${card('8♥')}${card('10♥', 'def')}</div>`}<div class="bout target">${card('8♦')}<div class="slot">Покрой</div></div></div>
      <div class="bito">${card()}${card()}<span class="count">Бито 4</span></div>`;
    const cards: [string, string][] = transfer
      ? [['6♠', 'dim'], ['9♥', 'dim'], ['8♣', 'pick'], ['Д♦', 'ok'], ['Т♣', 'ok'], ['7♣', 'ok']]
      : [['6♠', 'dim'], ['9♥', 'dim'], ['В♥', 'dim'], ['Д♦', 'ok'], ['Т♣', 'ok'], ['7♣', 'ok']];
    hand = cards.map(([v, c]) => c === 'pick'
      ? card(v, 'pick')
      : card(v, c)).join('');
    actions = `<button>Взять карты</button>`;
    msg = transfer ? '<span>8♣</span><button>Покрыть козырем</button><button class="t">Перевести →</button>' : 'Покрой <span>8♦</span>: старшей бубной или козырем';
  }
  root.innerHTML = `<div class="win"><section class="pv">
    ${opp}
    <div class="pv-mid">${mid}</div>
    <p class="pv-msg">${msg}</p>
    <div class="hand">${hand}</div>
    <div class="seat active"><div class="ava">Т</div><div class="nm"><b>Ты · ${title}</b><small>6 карт · ставка 10 USDT</small></div><span class="turn">Твой ход</span></div>
    <div class="pv-actions"><button class="ct-icon" title="Правила стола">?</button>${actions}</div>${overlay}
  </section></div>`;
}

({ bj: blackjack, poker, duel, war, durak: () => pvp('durak'), transfer: () => pvp('transfer'), eights: () => pvp('eights'), 'eights-suit': () => pvp('eights-suit') } as Record<string, () => void>)[scene]!();
document.body.dataset.ready = '1';
