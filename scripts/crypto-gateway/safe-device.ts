// Device simulation: the owner's phone, the only owner of the local Safe. Generate a fresh key in this tab, never persist or upload it.
// Every change of the payout module (pause, limits, a new payout key) is a Safe transaction signed here; a payout needs only the owner's
// approval, the payout key of the payment service pays it within the module's limits.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { RLP } from '@ethereumjs/rlp';
import { APPLY, CANCEL, LOCAL_CHAIN, PAUSE, SCHEDULE, enableCall, pad, safeExecCall, setPayerCall } from './safe-abi';

const key = secp256k1.utils.randomSecretKey();
const owner = '0x' + bytesToHex(keccak_256(secp256k1.getPublicKey(key, false).slice(1))).slice(-40);
const sign = (message: Uint8Array) => {
  const sig = secp256k1.sign(message, key, { prehash: false, format: 'recovered', lowS: true });
  const number = (b: Uint8Array) => BigInt('0x' + bytesToHex(b));
  return { parity: BigInt(sig[0]), r: number(sig.slice(1, 33)), s: number(sig.slice(33)) };
};

type State = { safe: string; module: string; nonce: string; enabled: boolean; time: number; paused: string;
  treasury: string; balance: { reserved: string }; paid: string; limits: string[]; pending: string[]; applyAfter: string; resume: string;
  payer: string | null; key: string; spare: string; check: string | null; block: string | null;
  capacity: { maximum: string; playerLeft: string; casinoLeft: string; surplus: string; slots: string;
    freeSlots: number; personal: string; global: string };
  state?: string; order?: { id: string; player: string; recipient: string; amount: string } };
const el = (id: string) => document.getElementById(id)!;
const fields = ['min', 'max', 'player', 'casino', 'reserve', 'withdrawals', 'oneRate', 'playerRate', 'casinoRate'].map(id => el(id) as HTMLInputElement);
const buttons = [...document.querySelectorAll('button')];
let current: State, busy = false, finishAt = 0, refreshing = false;
function notice(message: string, error = false) {
  el('notice').textContent = message;
  el('notice').className = error ? 'bad' : '';
}
const precision = (index: number) => index < 5 ? 6 : index === 5 ? 0 : 2;
const formatField = (text: string, index: number) => {
  const digits = precision(index), scale = 10n ** BigInt(digits), units = BigInt(text);
  const fraction = (units % scale).toString().padStart(digits, '0').replace(/0+$/, '');
  return String(units / scale) + (fraction ? ',' + fraction : '');
};
const money = (text: string) => formatField(text, 0) + ' USDC';
async function call(action: string, body: object = {}) {
  const res = await fetch('/local', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
  if (!res.ok) throw Error('Rejected');
  current = await res.json();
}
function render() {
  const s = current, paused = s.paused === '1', pending = s.applyAfter !== '0', review = s.state === 'approval';
  el('badge').textContent = paused ? 'Выплаты на паузе' : 'Выплаты открыты';
  el('badge').className = paused ? 'off' : 'on';
  el('treasury').textContent = money(s.treasury);
  const q = s.capacity, noSlots = q.slots === '0';
  el('floor').textContent = money(s.limits[4]);
  el('singleCap').textContent = money(q.maximum);
  el('personal').textContent = money(q.personal);
  el('global').textContent = money(q.global);
  el('slots').textContent = q.freeSlots + ' из ' + s.limits[5];
  el('day').hidden = paused || pending || review || s.paid === '0';
  el('reserved').textContent = money(s.balance.reserved);
  el('paid').textContent = money(s.paid);
  el('pause').hidden = paused;
  el('key').replaceChildren(s.key.slice(0, 22), document.createElement('wbr'), s.key.slice(22));
  // A new payout key is named while payouts are paused: the old key loses the right to pay at once, payouts resume through the Safe.
  el('rotate').hidden = !paused || s.payer === s.spare;
  el('request').hidden = review;
  el('order').hidden = !review;
  const recipient = s.order?.recipient ?? '';
  el('recipient').replaceChildren(recipient.slice(0, 22), document.createElement('wbr'), recipient.slice(22));
  const restricted = noSlots || !review && BigInt(q.personal) < 10_000_000n || BigInt(s.limits[0]) > 10_000_000n ||
    [q.maximum, q.playerLeft, q.casinoLeft, q.surplus].some(value => BigInt(value) < 10_000_000n);
  el('restricted').hidden = paused || !restricted;
  el('restricted').textContent = noSlots ? 'Достигнуто максимальное количество выводов за 24 часа.'
    : BigInt(q.surplus) < 10_000_000n ? 'Выплата 10 USDC уменьшит баланс ниже защищённого остатка.'
    : review ? '10 USDC вне лимитов кошелька. Отмени заявку, чтобы вернуть резерв игроку.'
    : '10 USDC вне лимитов кошелька. Проверь лимиты для теста.';
  el('resolved').hidden = s.state !== 'paid';
  el('resolved').textContent = 'Заявка исполнена. Игрок получил 10 USDC.';
  for (const button of buttons) button.disabled = busy || !s.enabled;
  for (const id of ['approve', 'request']) (el(id) as HTMLButtonElement).disabled = busy || paused || restricted || !s.enabled;
  fields.forEach((field, i) => { field.value = formatField(s.limits[i], i); field.disabled = pending || busy; });
  el('future').hidden = !pending;
  el('schedule').hidden = pending;
  el('schedule').textContent = paused ? 'Запланировать возобновление' : 'Запланировать изменения';
  if (pending) {
    el('title').textContent = s.resume === '1' ? 'Возобновление выплат' : 'Новые лимиты';
    const [min, max, player, casino, reserve, count, oneRate, playerRate, casinoRate] = s.pending.map(formatField);
    el('proposal').textContent = [
      `Защищённый остаток ${reserve} USDC`, `Выводов за 24 часа на игрока до ${count}`,
      `За вывод от ${min} до ${max} USDC, до ${oneRate}%`,
      `На игрока ${player} USDC, до ${playerRate}%`, `На всех ${casino} USDC, до ${casinoRate}%`,
    ].join('\n');
    finishAt = Date.now() + (Number(s.applyAfter) - s.time) * 1000;
    countdown();
  }
}
function countdown() {
  if (!current || current.applyAfter === '0') return;
  const seconds = Math.max(0, Math.ceil((finishAt - Date.now()) / 1000));
  const ready = Number(current.applyAfter) <= current.time;
  (el('apply') as HTMLButtonElement).disabled = !ready || busy;
  el('apply').textContent = ready ? 'Подтвердить изменения' : 'Подтвердить через ' + seconds + ' с';
  el('advance').hidden = ready;
  if (!seconds && !ready && !refreshing && !busy) {
    refreshing = true;
    void run(async () => { await call('status'); return 'Подтверди или отмени изменения.'; }).finally(() => { refreshing = false; });
  }
}
/** A transaction of the device to the Safe: `data` is the Safe's execTransaction (or its enableModule) signed by this owner. */
async function send(data: string) {
  const fields = [LOCAL_CHAIN, BigInt(current.nonce), 1_000_000n, 100_000_000n, 700_000n, hexToBytes(current.safe.slice(2)), 0n, hexToBytes(data.slice(2)), []];
  const { parity, r, s } = sign(keccak_256(Uint8Array.of(2, ...RLP.encode(fields))));
  const raw = '0x02' + bytesToHex(RLP.encode([...fields, parity, r, s]));
  await call('control', { raw });
}
/** A Safe transaction calling the payout module with `data`. */
const control = (data: string) => send(safeExecCall(current.module, data, [owner]));
async function run(action: () => Promise<string>) {
  if (busy) return;
  busy = true;
  for (const button of buttons) button.disabled = true;
  try { notice(await action()); }
  catch {
    if (current) await call('status').catch(() => undefined);
    notice('Действие не подтверждено. Проверь состояние кошелька и лимиты.', true);
  } finally { busy = false; if (current) render(); }
}
el('request').onclick = () => run(async () => { await call('request'); return '10 USDC в резерве. Проверь адрес и сумму.'; });
el('refund').onclick = () => run(async () => { await call('refund'); return 'Заявка отменена. Сумма снова доступна игроку.'; });
el('approve').onclick = () => run(async () => {
  const previous = current;
  await call('status');
  const { module, order } = current;
  if (!order || order.amount !== '10000000' || previous.module !== module ||
    previous.order?.id !== order.id || previous.order.player !== order.player || previous.order.recipient !== order.recipient) {
    throw Error('Unexpected order');
  }
  await call('approve');
  return String(current.state) === 'paid' ? 'Перевод подтверждён в локальной сети.' : 'Проверь результат заявки.';
});
el('pause').onclick = () => run(async () => {
  await control(PAUSE);
  return 'Выплаты остановлены. Отправленный, но не исполненный вывод откатится, деньги вернутся игроку. Возобновить выплаты может только Safe.';
});
el('rotate').onclick = () => run(async () => {
  await control(setPayerCall(current.spare));
  if (current.payer !== current.spare || current.key !== current.spare) throw Error('Payout key not replaced');
  return 'Ключ выводов заменён: прежний ключ больше не может платить. Запланируй возобновление выплат.';
});
el('cancel').onclick = () => run(async () => { await control(CANCEL); return 'Изменения отменены.'; });
el('apply').onclick = () => run(async () => { await control(APPLY); return 'Изменения подтверждены.'; });
el('advance').onclick = () => run(async () => { await call('advance'); return 'Прошла тестовая минута. Подтверди или отмени изменения.'; });
el('day').onclick = () => run(async () => { await call('day'); return 'Прошли тестовые сутки. Лимиты пересчитаны.'; });
el('schedule').onclick = () => {
  const next = fields.map((field, i) => {
    const parts = /^(\d{1,9})(?:[,.](\d{1,6}))?$/.exec(field.value.trim()), digits = precision(i);
    if (!parts || (parts[2]?.length ?? 0) > digits) return 0n;
    return BigInt(parts[1] + (parts[2] ?? '').padEnd(digits, '0'));
  });
  const invalid = next.findIndex((value, i) => {
    if (i < 5) return value < 10_000n || i > 0 && i < 4 && value < next[i - 1];
    if (i === 5) return value < 1n || value > 65535n;
    return value < 1n || value > 10_000n || i > 6 && value < next[i - 1];
  });
  if (invalid >= 0) {
    notice(invalid >= 6 ? 'Проценты вводятся по возрастанию от 0,01 до 100 с точностью до двух знаков.'
      : invalid === 5 ? 'Количество выводов должно быть целым числом от 1 до 65 535.'
      : invalid === 4 ? 'Защищённый остаток должен быть не меньше 0,01 USDC.'
      : 'Лимиты вводятся по возрастанию, минимум 0,01 USDC.', true);
    fields[invalid].focus();
    return;
  }
  void run(async () => {
    await control(SCHEDULE + next.map(pad).join('') + pad(BigInt(current.paused)));
    return 'Действуют прежние ограничения. Новые можно подтвердить через минуту.';
  });
};
setInterval(countdown, 500);
void run(async () => {
  await call('start', { owner });
  await send(enableCall(current.safe, current.module, owner));
  if (!current.enabled) throw Error('Module not enabled');
  return 'Кошелёк готов. Каждую выплату одобряет владелец, ключ выводов платит в пределах лимитов модуля.';
});
