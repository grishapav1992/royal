// Local stand only: answers the slot's talk requests with the real server rules and provider,
// without sign-in, for one fixed preview player. Listens on 127.0.0.1 only.
// By default it uses the project's a6api SSH gateway (`npm run a6api -- serve`) and its local placeholder,
// so no provider key is read on this computer. Every answer is a paid request; nothing is retried.
import express from 'express';
import { MiraBarTalk } from '../../server/miraBarTalk';
import { MiraError } from '../../server/mira';
import { miraLanguage } from '../../server/miraLanguages';
import { MIRA_BAR_TALK_PATH } from '../../src/shared/miraBarTalk';

process.env.MIRA_PROVIDER ??= 'a6api';
process.env.A6API_BASE_URL ??= 'http://127.0.0.1:8766/v1';
if (process.env.MIRA_PROVIDER === 'a6api' && process.env.A6API_BASE_URL.startsWith('http://127.0.0.1')) process.env.A6API_KEY ??= 'royal-local';

const port = Number(process.env.PORT ?? 5495);
// Logs what the provider returned (status, finish reason, the start of the answer) to diagnose refused answers.
const request: typeof fetch = async (url, init) => {
  const response = await fetch(url, init);
  const copy = await response.clone().text();
  let note = copy.slice(0, 300);
  try { const data = JSON.parse(copy); note = `${data.choices?.[0]?.finish_reason} ${String(data.choices?.[0]?.message?.content ?? '').slice(0, 300)}`; } catch { /* raw text */ }
  console.log(`provider ${response.status}: ${note.replace(/\s+/g, ' ')}`);
  return response;
};
const talk = new MiraBarTalk({ available: () => true, request });
const app = express();
app.post(MIRA_BAR_TALK_PATH, express.json({ limit: '4kb' }), async (req, res) => {
  const language = miraLanguage(req.get('Accept-Language'));
  const started = Date.now();
  try {
    const answer = await talk.respond('local-preview', req.body, language);
    console.log(`talk ${Date.now() - started} ms`);
    res.json(answer);
  } catch (error) {
    console.log(`talk failed ${error instanceof MiraError ? error.status : 500} after ${Date.now() - started} ms`);
    res.status(error instanceof MiraError ? error.status : 500).json({ error: error instanceof Error ? error.message : 'failed' });
  }
});
app.listen(port, '127.0.0.1', () => console.log(`mira-bar talk on http://127.0.0.1:${port}, model ${process.env.MIRA_BAR_MODEL || process.env.A6API_NPC_MODEL || 'default'}`));
