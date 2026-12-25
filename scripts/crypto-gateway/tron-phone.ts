import { randomInt } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import qrcode from 'qrcode-generator';
import { checksumAddress } from '../../server/chain-gateway/address';
import { ownerSignatures } from '../../server/chain-gateway/safe-owner';

// The signature of a phone for an order to the casino wallet of TRON. There is no site of Safe for it, so the command itself shows a page for the few
// minutes it waits: from this computer into the home network, at an address nobody can guess, for the browser inside MetaMask. The page asks the
// wallet to sign (eth_signTypedData_v4) and hands the signature back; nothing is sent to the network by the phone. The signature is checked here
// against the digest the command computed itself, so a changed page can give the command nothing. It could still show the phone something else to
// sign: that is why the terminal prints what the window of MetaMask must show. The payment server has no part in this on purpose: whoever took it
// over could otherwise put orders before the owner.

export interface PhoneRequest {
  title: string; lines: readonly string[];
  typedData: { message: Record<string, string> } & Record<string, unknown>;
  /** The digest of the typed data. */
  hash: string;
  /** Whose signatures are wanted, and of how many different accounts among them. */
  who: readonly string[]; count: number;
}
/** The signatures by the address (lower case) of the account that gave them, 65 bytes each. */
export type Signatures = ReadonlyMap<string, string>;
export type Phone = (request: PhoneRequest) => Promise<Signatures>;

/** Who signed `hash`: one of `accounts`, by an ordinary key and with v 27 or 28 (some wallets write 0 or 1), the only kind the vault takes. Null for anything else. */
export function signedBy(signature: unknown, hash: string, accounts: readonly string[]): { account: string; signature: string } | null {
  if (typeof signature !== 'string' || !/^0x[0-9a-f]{128}(00|01|1b|1c)$/i.test(signature)) return null;
  const v = parseInt(signature.slice(130), 16), plain = signature.slice(0, 130).toLowerCase() + (v < 27 ? v + 27 : v).toString(16);
  const account = accounts.find(a => ownerSignatures([plain], [a], 1, hash));
  return account ? { account, signature: plain } : null;
}
/** How many signatures are there yet, in words; '' when none is missing. */
export const missing = ({ who, count }: PhoneRequest, given: Signatures) => {
  const n = who.filter(a => given.has(a)).length;
  return n < count ? `${n} из ${count}` : '';
};

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const secret = () => Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
/** The addresses of this computer in the home network; a VPN or a virtual machine has other interfaces. */
export function homeAddresses(all = networkInterfaces()) {
  return Object.entries(all).filter(([name]) => /^(en|eth|wl)/.test(name)).flatMap(([, list]) => list ?? [])
    .filter(a => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)).map(a => a.address);
}
const html = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
/** JSON that may stand inside a script element. */
const script = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

export function phoneHtml(request: PhoneRequest, nonce: string) {
  const { message } = request.typedData;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${html(request.title)}</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;padding:24px 18px 40px;background:#101418;color:#eef2f5;font:17px/1.45 -apple-system,system-ui,sans-serif}main{max-width:520px;margin:0 auto}
h1{font-size:25px;line-height:1.2;margin:0 0 14px}p{margin:0 0 10px;overflow-wrap:anywhere}dl{margin:22px 0;padding:14px 16px;border-radius:14px;background:#1a2027}dt{color:#94a3b0;font-size:14px}
dd{margin:0 0 12px;font:15px/1.4 ui-monospace,monospace;overflow-wrap:anywhere}dd:last-child{margin:0}button{width:100%;min-height:56px;border:0;border-radius:14px;background:#f2b84b;color:#1b1406;font-family:inherit;font-size:18px;font-weight:600}
button:disabled{opacity:.5}input{width:100%;min-height:50px;margin:0 0 12px;padding:0 12px;border:1px solid #3a4550;border-radius:12px;background:#0c1013;color:#eef2f5;font:16px ui-monospace,monospace}
#say{min-height:3em;margin-top:16px}[hidden]{display:none}</style></head><body><main>
<h1>${html(request.title)}</h1>${request.lines.map(line => `<p>${html(line)}</p>`).join('')}
<dl>${Object.entries({ target: 'Кому (target)', value: 'Монет сети (value)', data: 'Данные (data)', number: 'Номер (number)', deadline: 'Срок (deadline)' }).map(([key, name]) => `<dt>${name}</dt><dd>${html(message[key] ?? '')}</dd>`).join('')}</dl>
<div id="away" hidden><p>В этом браузере нет кошелька. Скопируй адрес и открой его в браузере MetaMask.</p><input id="link" readonly aria-label="Адрес страницы"><button id="copy" type="button">Скопировать адрес</button></div>
<button id="sign" type="button">Подписать</button><p id="say" role="status">Сверь эти строки с экраном компьютера. Комиссии на телефоне быть не должно.</p></main>
<script nonce="${nonce}">
const R=${script({ typedData: request.typedData })},$=id=>document.getElementById(id),say=text=>{$('say').textContent=text};let other=false;
const look=()=>{const none=!window.ethereum;$('away').hidden=!none;$('sign').hidden=none};
$('link').value=location.href;look();window.addEventListener('ethereum#initialized',look);setTimeout(look,1500);setTimeout(look,4000);
$('copy').onclick=()=>{$('link').select();$('link').setSelectionRange(0,999);say(document.execCommand('copy')?'Адрес скопирован. Вставь его в браузере MetaMask.':'Скопируй адрес вручную.')};
$('sign').onclick=async()=>{const w=window.ethereum;$('sign').disabled=true;let done=false;try{
if(other)await w.request({method:'wallet_requestPermissions',params:[{eth_accounts:{}}]});
const[account]=await w.request({method:'eth_requestAccounts'});say('Жду подпись в MetaMask');
const signature=await w.request({method:'eth_signTypedData_v4',params:[account,JSON.stringify(R.typedData)]});
const answer=await(await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({signature,account})})).json();
say(answer.text);done=answer.done===true;other=!done}catch(e){say(e&&e.code===4001?'Кошелёк не подписал. Ничего не отправлено.':'Не получилось: '+(e&&e.message||'нет ответа от компьютера'))}
$('sign').disabled=done};
</script></body></html>`;
}

async function body(request: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) { size += (part as Buffer).length; if (size > 4096) throw new Error('too large'); parts.push(part as Buffer); }
  const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!value || typeof value !== 'object') throw new Error('not an object');
  return value as { signature?: unknown; account?: unknown };
}
const listen = (server: Server, port: number, host: string) => new Promise<number>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, () => { server.off('error', reject); resolve((server.address() as { port: number }).port); });
});

export interface PageOptions {
  log: (line: string) => void; minutes?: number;
  /** The browser of MetaMask opens pages of the home network on the ordinary port only (its isDisallowedExplicitPort, 25.12.2026). */
  port?: number; addresses?: () => string[];
}
/** A phone that signs on the page of this computer. Answers with the signatures once every group is complete; fails when nobody signs in time. */
export function phonePage(o: PageOptions): Phone {
  return async request => {
    const { log } = o, minutes = o.minutes ?? 30, path = '/' + secret(), given = new Map<string, string>(), accounts = request.who;
    let finish: (signatures: Signatures) => void = () => {};
    const finished = new Promise<Signatures>(resolve => { finish = resolve; });
    const server = createServer(async (incoming, answer) => {
      const nonce = secret(), type = (value: string, status: number, text: string) => {
        answer.writeHead(status, { 'Content-Type': value + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
          'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }).end(text);
      };
      if (incoming.url !== path) return type('text/plain', 404, 'Нет такой страницы');
      if (incoming.method === 'GET') return type('text/html', 200, phoneHtml(request, nonce));
      if (incoming.method !== 'POST') return type('text/plain', 405, 'Нет');
      let sent: Awaited<ReturnType<typeof body>>;
      try { sent = await body(incoming); } catch { return type('application/json', 400, JSON.stringify({ text: 'Запрос не понят. Обнови страницу.' })); }
      const signed = signedBy(sent.signature, request.hash, accounts);
      if (!signed) {
        const who = typeof sent.account === 'string' && /^0x[0-9a-f]{40}$/i.test(sent.account) ? ' ' + checksumAddress(sent.account.toLowerCase()) : '';
        log(`Пришла подпись не того счёта${who}. Она не принята.`);
        return type('application/json', 200, JSON.stringify({ text: `Подписал счёт${who}, а нужен ${accounts.map(checksumAddress).join(' или ')}. Нажми «Подписать» ещё раз и выбери его.` }));
      }
      given.set(signed.account, signed.signature);
      const left = missing(request, given);
      log(`Подпись принята: ${checksumAddress(signed.account)}.` + (left ? ` Подписей ${left}.` : ''));
      // Also when the phone has gone away meanwhile: the signature is here.
      answer.once('close', () => { if (!left) finish(given); });
      type('application/json', 200, JSON.stringify(left ? { text: `Подпись принята. Подписей ${left}. Переключи счёт в MetaMask или открой страницу на другом телефоне.` }
        : { done: true, text: 'Подпись принята. Страницу можно закрыть, дальше смотри на экран компьютера.' }));
    });
    // Only the ordinary port of all interfaces may be opened without rights on a Mac; when it is taken, the page is for this computer alone.
    let port: number, home = (o.addresses ?? homeAddresses)();
    try { port = await listen(server, o.port ?? 80, '0.0.0.0'); } catch { home = []; port = await listen(server, 0, '127.0.0.1'); }
    const suffix = (port === 80 ? '' : ':' + port) + path;
    log('');
    log('Подпись с телефона. Телефон только подписывает: комиссии там нет, в сеть он ничего не отправляет.');
    if (home.length) {
      log('  1. Телефон и этот компьютер должны быть в одной домашней сети Wi-Fi. Если Mac спросит про входящие подключения для node, разреши.');
      log(`  2. В MetaMask открой браузер и набери адрес: ${home.map(a => 'http://' + a + suffix).join(' или ')}`);
      log('     Чтобы не набирать: наведи на код камеру телефона, на открывшейся странице нажми «Скопировать адрес» и вставь его в браузере MetaMask.');
      const code = qrcode(0, 'L');
      code.addData('http://' + home[0] + suffix, 'Byte');
      code.make();
      code.createASCII(1, 2).split('\n').forEach(line => log('     ' + line));
    } else log('  Для телефона страницу открыть нельзя: занят порт 80 или нет домашней сети. Чтобы подписать с телефона, прерви команду (Ctrl+C), освободи порт и запусти снова. Или подпиши на этом компьютере.');
    log(`  ${home.length ? '3' : '1'}. Можно и на этом компьютере, если в браузере есть MetaMask с нужным счётом: http://localhost${suffix}`);
    log('  Нажми «Подписать». Окно MetaMask должно показать ровно это, иначе откажись:');
    for (const [key, value] of Object.entries(request.typedData.message)) log(`     ${key}: ${value}`);
    log(accounts.length > 1 ? `  Подписать должны, подписей ${request.count} из ${accounts.length}: ${accounts.map(checksumAddress).join(', ')}.` : `  Подписать должен ${checksumAddress(accounts[0])}.`);
    log(`Жду подпись, не больше ${minutes} минут. Прервать: Ctrl+C.`);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`За ${minutes} минут подписи нет. Ничего не отправлено. Запусти эту же команду снова.`)), minutes * 60_000); });
    try { return await Promise.race([finished, late]); } finally {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
  };
}
