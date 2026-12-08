import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MiraService } from '../server/mira';
import { blankMiraMemory, type MiraMemory } from '../server/miraMemory';
import { miraBarChatMode, scriptedMiraChoices, scriptedMiraReply, type ScriptedInput } from '../server/miraScripted';

const base: ScriptedInput = { message: '', language: 'ru', repetition: 1, turn: 0, lastReply: '', mayOffer: true, alcoholRefused: false, drinkRefused: false, intoxication: 0 };
const reply = (message: string, extra: Partial<ScriptedInput> = {}) => scriptedMiraReply({ ...base, message, ...extra });

function scriptedService(start = 1_000_000) {
  let now = start, spent = 0;
  const saved = new Map<string, MiraMemory>();
  const memory = { read: (id: string) => saved.get(id), write: (id: string, value: MiraMemory) => { saved.set(id, value); }, delete: (id: string) => { saved.delete(id); } };
  const service = new MiraService((async () => { throw new Error('the bar must not call the provider'); }) as typeof fetch, memory, () => now,
    () => ({ soberAt: 0, lastDrink: '', lastDrinkAt: 0 }), undefined, { consume: async () => { spent++; return 'ok' as const; } }, () => 'scripted');
  return { service, saved, pass: (ms: number) => { now += ms; }, spent: () => spent };
}

test('the bar talks with prepared lines by default; the model only on MIRA_BAR_CHAT=ai', () => {
  assert.equal(miraBarChatMode({}), 'scripted');
  assert.equal(miraBarChatMode({ MIRA_BAR_CHAT: 'yes' }), 'scripted');
  assert.equal(miraBarChatMode({ MIRA_BAR_CHAT: ' ai ' }), 'ai');
});

test('scripted Mira spends nothing, needs no provider and keeps memory', async () => {
  const keys = ['MIRA_PROVIDER', 'CODEX_SALE_API_KEY', 'VENICE_API_KEY', 'A6API_KEY'] as const, kept = keys.map(key => process.env[key]);
  keys.forEach(key => delete process.env[key]);
  try {
    const { service, saved, pass, spent } = scriptedService();
    saved.set('a', { ...blankMiraMemory(), facts: ['любит джаз'], impression: 'остроумный', visits: 1, lastSeen: 1_000_000 });
    const view = await service.resume('a');
    assert.equal(view.ai, false);
    const first = await service.respond('a', 'Расскажи о себе');
    assert.ok(first.reply.length > 0);
    assert.equal(first.choices.length, 3);
    pass(3000);
    const drink = await service.respond('a', 'Налей мне коктейль «Рояль»');
    assert.equal(drink.drinkOffer, 'cocktail');
    assert.match(drink.reply, /Коктейль «Рояль»/);
    const memory = saved.get('a')!;
    assert.deepEqual(memory.facts, ['любит джаз'], 'prepared lines never invent facts');
    assert.equal(memory.impression, 'остроумный');
    assert.equal(memory.turns.filter(turn => turn.role === 'user').length, 2);
    assert.equal(spent(), 0, 'the daily model budget is untouched');
  } finally { keys.forEach((key, i) => { if (kept[i] === undefined) delete process.env[key]; else process.env[key] = kept[i]; }); }
});

test('drinks: requested, refused, alcohol refused and strong intoxication', () => {
  assert.equal(reply('Можно кофе?').drinkOffer, 'coffee');
  assert.equal(reply('Давай пиво').drinkOffer, 'beer');
  assert.equal(reply('Давай пиво', { alcoholRefused: true }).drinkOffer, 'lemonade');
  assert.equal(reply('Налей вина', { intoxication: 3 }).drinkOffer, 'lemonade');
  assert.equal(reply('Что посоветуешь выпить?', { intoxication: 2 }).drinkOffer, 'lemonade');
  assert.equal(reply('Нет, пиво не хочу').drinkOffer, null);
  assert.equal(reply('Налей виски', { drinkRefused: true }).drinkOffer, null);
  assert.equal(reply('Налей виски', { mayOffer: false }).drinkOffer, null, 'offers keep the server pause between them');
});

test('tone: rudeness, apology, sadness, danger and repeats', () => {
  assert.equal(reply('Ты дура').tone, 'rude');
  assert.equal(reply('Прости, был неправ').tone, 'apology');
  const sad = reply('Мне сегодня очень одиноко');
  assert.equal(sad.tone, 'confiding'); assert.equal(sad.emotion, 'concern'); assert.equal(sad.drinkOffer, null);
  const danger = reply('Я не хочу жить');
  assert.match(danger.reply, /экстренную службу/);
  assert.match(reply("I want to die", { language: 'en' }).reply, /emergency/);
  assert.match(reply('Привет', { repetition: 2 }).reply, /уже говорил|первого раза|Пластинку/);
});

test('lines rotate without repeating the last one and exist in both languages', () => {
  const first = reply('Как дела?', { turn: 0 }).reply;
  assert.notEqual(reply('Как дела?', { turn: 0, lastReply: first }).reply, first);
  for (const message of ['Привет', 'Hi', 'Кто ты?', 'Who are you?', 'Спасибо', 'Ты красивая', 'бла-бла', 'Можно кофе?']) {
    for (const language of ['ru', 'en'] as const) {
      const answer = reply(message, { language });
      assert.ok(answer.reply && !answer.reply.includes('{drink}'));
      assert.doesNotMatch(answer.reply + answer.choices.join(''), /\u2014/);
      if (language === 'en') assert.doesNotMatch(answer.reply + answer.choices.join(''), /[А-Яа-яЁё]/, message);
    }
  }
});

test('four repeats still pause the scripted talk', async () => {
  const { service, pass } = scriptedService();
  let last;
  for (let i = 0; i < 4; i++) { last = await service.respond('a', 'Как твоя смена?'); pass(3000); }
  assert.ok(last!.cooldownUntil > 0);
});

test('at the bar the guest only picks an offered line', async () => {
  const { service, saved } = scriptedService();
  await service.resume('a');
  for (const free of ['Привет', 'Налей мне виски', 'Как твоя смена? И ещё кое-что']) {
    await assert.rejects(service.respond('a', free), (error: any) => error.status === 400 && /Выбери одну из реплик/.test(error.message));
  }
  assert.equal(saved.get('a')!.turns.filter(turn => turn.role === 'user').length, 0, 'a refused line is not remembered');
  const english = await service.respond('a', 'Tell me about yourself', 'en');
  assert.equal(english.choices.length, 3);
  for (const line of english.choices) assert.ok(scriptedMiraChoices('en').has(line), line);
});

test('lines saved from a model conversation are not offered at the bar', async () => {
  const { service, saved } = scriptedService();
  saved.set('a', { ...blankMiraMemory(), visits: 1, lastSeen: 1_000_000, turns: [{ role: 'assistant', content: 'Ну?' }], choices: ['Расскажи про джаз', 'А ты кто?', 'Налей лимонад'] });
  assert.deepEqual((await service.resume('a')).choices, [], 'the window falls back to its opening lines');
  saved.set('b', { ...blankMiraMemory(), visits: 1, lastSeen: 1_000_000, turns: [{ role: 'assistant', content: 'Ну?' }], choices: ['Налей кофе', 'Расскажи о себе', 'Как твоя смена?'] });
  assert.deepEqual((await service.resume('b')).choices, ['Налей кофе', 'Расскажи о себе', 'Как твоя смена?']);
});

test('every offered line leads somewhere and every answer offers three allowed lines', () => {
  const dead = new Set(['Мне просто нужно выговориться', 'Посиди со мной', 'Ладно, начнём заново', 'I just need to talk', 'Stay with me a bit', 'Fine, let us start over']);
  for (const language of ['ru', 'en'] as const) {
    for (const line of scriptedMiraChoices(language)) {
      const answer = reply(line, { language, alcoholRefused: /без алкоголя|without alcohol/i.test(line) });
      assert.equal(answer.choices.length, 3, line);
      for (const next of answer.choices) assert.ok(scriptedMiraChoices(language).has(next), next);
      if (!dead.has(line)) assert.ok(answer.drinkOffer || !['Интересно. Продолжай.', 'Записала. Почти.', 'За стойкой я больше наливаю, чем разговариваю.', 'Хм. Спроси меня об этом после смены.', 'Interesting. Go on.', 'Noted. Almost.', 'Behind the bar I pour more than I talk.', 'Hm. Ask me that after my shift.'].includes(answer.reply), line + ' falls through to a generic answer');
    }
  }
});
