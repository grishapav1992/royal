#!/usr/bin/env python3
"""Watchman of the cashier. It runs on another server than the cashier and writes to the owner when the cashier stops working.

The cashier writes to the owner by itself about everything it sees. When it is down, or the whole server is, nobody would write: this
program asks GET /healthz/cashier every two minutes and tells when several answers in a row are missing, once in six hours while it lasts,
and when all is well again. It only reads that one address and only ever calls sendMessage of the bot: the bot is shared with the rest of
the casino. The token stands in the request address, so no error or line printed here ever holds an address.
"""
import argparse, json, os, re, stat, sys, tempfile, time, urllib.error, urllib.request

SETTINGS = '/etc/royal-cashier-watch/settings.json'
STATE = '/var/lib/royal-cashier-watch/state.json'
# A restart of the cashier during a release takes about a minute and must not wake anybody.
FAILURES = 3
REMIND = 6 * 3600
MAX_ANSWER = 64 * 1024
TOKEN = re.compile(r'[1-9]\d{4,19}:[A-Za-z0-9_-]{30,128}')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def request(url, body=None, timeout=15):
    """Status and parsed JSON of the answer; None in place of what did not come. Never raises for a network failure."""
    data = None if body is None else json.dumps(body).encode()
    headers = {'User-Agent': 'cashier-watch', **({'Content-Type': 'application/json'} if data else {})}
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(urllib.request.Request(url, data=data, headers=headers), timeout=timeout) as answer:
            status, raw = answer.status, answer.read(MAX_ANSWER)
    except urllib.error.HTTPError as error:
        try:
            status, raw = error.code, error.read(MAX_ANSWER)
        except Exception:
            status, raw = error.code, b''
    except Exception:
        return None, None
    try:
        value = json.loads(raw)
    except ValueError:
        value = None
    return status, value if isinstance(value, dict) else None


def private_file(path):
    """The text of a file that only its owner, the user of this program, can read."""
    info = os.stat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise SystemExit('Settings and token must be regular files of this user, closed to everybody else: ' + path)
    with open(path, encoding='utf-8') as source:
        return source.read()


def load_settings(path):
    value = json.loads(private_file(path))
    if not isinstance(value, dict) or set(value) != {'url', 'chatId', 'tokenFile'} or not all(isinstance(v, str) for v in value.values()):
        raise SystemExit('Settings hold exactly url, chatId and tokenFile')
    if not re.fullmatch(r'https://[a-z0-9.-]+/healthz/cashier', value['url']) or not re.fullmatch(r'[1-9]\d{4,19}', value['chatId']):
        raise SystemExit('Settings: url is https://<host>/healthz/cashier, chatId is the number of a private chat')
    token = private_file(value['tokenFile']).strip()
    if not TOKEN.fullmatch(token):
        raise SystemExit('The token file does not hold a bot token')
    return {'url': value['url'], 'chatId': value['chatId'], 'token': token}


def load_state(path):
    """failures in a row, since: the first of them, told: when the owner was written to about them (0: not yet)."""
    try:
        with open(path, encoding='utf-8') as source:
            value = json.load(source)
        state = {key: value[key] for key in ('failures', 'since', 'told')}
        if all(isinstance(v, int) and not isinstance(v, bool) and v >= 0 for v in state.values()):
            return state
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {'failures': 0, 'since': 0, 'told': 0}


def save_state(path, state):
    folder = os.path.dirname(path)
    handle, name = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(handle, 'w', encoding='utf-8') as target:
            json.dump(state, target)
        os.replace(name, path)
    except BaseException:
        os.unlink(name)
        raise


def moscow(at):
    return time.strftime('%d.%m %H:%M', time.gmtime(at + 3 * 3600)) + ' по Москве'


def lasted(seconds):
    minutes = max(1, round(seconds / 60))
    return f'{minutes} мин' if minutes < 60 else f'{minutes // 60} ч {minutes % 60} мин'


def look(settings, ask=request):
    """'ok', 'cashier': the game server answers and says the cashier does not work, or 'server': no such answer came."""
    status, value = ask(settings['url'])
    if value is not None and value.get('service') == 'royal-cashier':
        return 'ok' if status == 200 and value.get('ok') is True else 'cashier'
    return 'server'


def down(what, state, now):
    title = 'Сайт отвечает, но касса не работает.' if what == 'cashier' else 'Сервер казино не отвечает: сайт и касса недоступны.'
    return ('🔴 Важно, сторож кассы' + (', повторно' if state['told'] else '') + f'\n{title}\n'
            + f'Не работает с {moscow(state["since"])}, уже {lasted(now - state["since"])}. Пополнения и выводы стоят, сама касса об этом не напишет. '
            + 'Деньги в кошельке казино остаются на месте. Нужно проверить сервер.')


def step(settings, state, now, ask=request, send=None):
    """One look: the state to keep and whether every message that had to go was accepted."""
    send = send or (lambda text: tell(settings, text, ask))
    what = look(settings, ask)
    if what == 'ok':
        if state['told'] and not send(f'🟢 Сторож кассы\nКасса снова работает. Не работала с {moscow(state["since"])}, {lasted(now - state["since"])}.'):
            return state, False
        return {'failures': 0, 'since': 0, 'told': 0}, True
    state = {'failures': state['failures'] + 1, 'since': state['since'] or now, 'told': state['told']}
    if state['failures'] < FAILURES or state['told'] and now - state['told'] < REMIND:
        return state, True
    if not send(down(what, state, now)):
        return state, False
    return {**state, 'told': now}, True


def tell(settings, text, ask=request):
    status, value = ask('https://api.telegram.org/bot' + settings['token'] + '/sendMessage',
                        {'chat_id': settings['chatId'], 'text': text, 'link_preview_options': {'is_disabled': True}})
    return status == 200 and value is not None and value.get('ok') is True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--settings', default=SETTINGS)
    parser.add_argument('--state', default=STATE)
    parser.add_argument('--hello', action='store_true', help='look once and write to the owner that the watchman is on duty')
    options = parser.parse_args()
    settings = load_settings(options.settings)
    if options.hello:
        what = look(settings)
        if what != 'ok':
            raise SystemExit('The cashier does not answer the watchman: ' + what)
        if not tell(settings, '🟢 Сторож кассы\nСторож включён. Он стоит на другом сервере и напишет сюда, если касса перестанет работать.'):
            raise SystemExit('Telegram did not accept the message')
        print('hello sent')
        return
    state, told = step(settings, load_state(options.state), int(time.time()))
    save_state(options.state, state)
    if state['failures']:
        print(f'cashier does not answer: {state["failures"]} in a row')
    if not told:
        raise SystemExit('Telegram did not accept the message; the next look tries again')


if __name__ == '__main__':
    main()
