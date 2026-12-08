import { miraText, type MiraLanguage } from './miraLanguages';
import { DRINKS } from '../src/shared/world';
import type { MiraTurn } from './miraMemory';

type ProviderName = 'venice' | 'codex-sale' | 'a6api';
type Provider = { name: ProviderName; key: string; model: string; url: string; timeoutMs: number; maxTokens: number };

export const A6API_DEFAULT_BASE_URL = 'https://api.a6api.com/v1';
export const A6API_DEFAULT_NPC_MODEL = 'kimi-k3.1-pro-uncensored';

/** The a6api address must be the HTTPS provider or the local SSH gateway; anything else could receive the key. */
function a6apiBaseUrl(value: string | undefined) {
  const text = value?.trim() || A6API_DEFAULT_BASE_URL;
  let url: URL;
  try { url = new URL(text); } catch { return; }
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash) return;
  return url.href.replace(/\/+$/, '');
}

/** The bar uses MIRA_PROVIDER; the «Бар Миры» slot may name its own provider with the same keys. */
export function miraProvider(name = process.env.MIRA_PROVIDER?.trim() || 'codex-sale'): Provider | undefined {
  if (name === 'a6api') {
    const key = process.env.A6API_KEY?.trim(), base = a6apiBaseUrl(process.env.A6API_BASE_URL);
    if (!key || !base) return;
    // Uncensored reasoning models answer in 11-25 s, so they get a longer wait and room for reasoning tokens.
    return { name, key, model: process.env.A6API_NPC_MODEL?.trim() || A6API_DEFAULT_NPC_MODEL, url: base + '/chat/completions', timeoutMs: 45000, maxTokens: 2000 };
  }
  if (name !== 'venice' && name !== 'codex-sale') return;
  const key = (name === 'venice' ? process.env.VENICE_API_KEY : process.env.CODEX_SALE_API_KEY)?.trim();
  if (!key) return;
  const model = name === 'venice'
    ? process.env.VENICE_NPC_MODEL?.trim() || 'venice-uncensored-role-play'
    : process.env.CODEX_SALE_NPC_MODEL?.trim() || 'gpt-6-luna';
  const url = name === 'venice' ? 'https://api.venice.ai/api/v1/chat/completions' : 'https://codex.sale/v1/responses';
  return { name, key, model, url, timeoutMs: 20000, maxTokens: 1000 };
}

const replySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    reply: { type: 'string', minLength: 1, maxLength: 1000, description: 'Прямая речь Миры, обычно одна фраза до 20 слов, без имени и ремарок.' },
    facts: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 160 } },
    impression: { type: 'string', maxLength: 240 },
    tone: { type: 'string', enum: ['neutral', 'interest', 'rude', 'apology', 'confiding'] },
    choices: { type: 'array', maxItems: 3, description: 'Возможные следующие реплики ПОСЕТИТЕЛЯ, обращённые к Мире. Не ответы Миры. Если нет подходящих, верни пустой массив.', items: { type: 'string', maxLength: 70 } },
    endConversation: { type: 'boolean' },
    drinkOffer: { enum: [null, ...DRINKS.map(drink => drink.id)] },
    emotion: { type: 'string', enum: ['neutral', 'smile', 'tease', 'concern'] },
  },
  required: ['reply', 'facts', 'impression', 'tone', 'choices', 'endConversation', 'drinkOffer', 'emotion'],
};

export async function requestMiraReply(request: typeof fetch, provider: Provider, instructions: string, input: MiraTurn[], language: MiraLanguage = 'ru', appearance?: { description: string } | null): Promise<string> {
  const chat = provider.name !== 'codex-sale';
  const current = input.at(-1);
  const observedInput = appearance !== undefined && current ? [...input.slice(0, -1), { ...current,
    content: JSON.stringify({ serverObservation: { currentAppearance: appearance }, playerMessage: current.content }) }] : input;
  const schema = { ...replySchema, properties: { ...replySchema.properties, reply: { ...replySchema.properties.reply, description: miraText[language].replyDescription }, choices: { ...replySchema.properties.choices, description: miraText[language].choicesDescription } } };
  const response = await request(provider.url, {
    method: 'POST', headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(chat ? {
      model: provider.model, messages: [{ role: 'system', content: instructions }, ...observedInput],
      max_tokens: provider.maxTokens, temperature: 0.65, stream: false,
      response_format: { type: 'json_schema', json_schema: { name: 'mira_reply', strict: true, schema } },
      ...(provider.name === 'venice' ? { store: false, venice_parameters: { include_venice_system_prompt: false, enable_web_search: 'off' } } : {}),
    } : { model: provider.model, instructions, input: observedInput, max_output_tokens: provider.maxTokens, stream: false, store: false }),
    signal: AbortSignal.timeout(provider.timeoutMs),
  });
  if (!response.ok) throw new Error('Mira provider failed');
  if (chat) {
    const data = await response.json() as { choices?: { finish_reason?: string; message?: { role?: string; content?: unknown } }[] };
    const choice = data.choices?.[0];
    if (choice?.finish_reason !== 'stop' || choice.message?.role !== 'assistant' || typeof choice.message.content !== 'string') {
      throw new Error('Incomplete Mira reply');
    }
    return choice.message.content.trim();
  }
  const data = await response.json() as { output?: { type?: string; role?: string; content?: { type?: string; text?: string }[] }[] };
  return data.output?.filter(item => item.type === 'message' && item.role === 'assistant').flatMap(item => item.content ?? [])
    .filter(item => item.type === 'output_text').map(item => item.text ?? '').join('').trim() ?? '';
}
