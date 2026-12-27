#!/usr/bin/env python3
"""Watchman of the cashier. It runs on another server than the cashier and writes to the owner when the cashier stops working.

The cashier writes to the owner by itself about everything it sees. When it is down, or the whole server is, nobody would write: this
program asks GET /healthz/cashier every two minutes and tells when several answers in a row are missing or too many of the last ones, once in
six hours while it lasts, and when all is well again. It only reads that one address and only ever calls sendMessage of the bot: the bot is shared with the rest of
the casino. The token stands in the request address, so no error or line printed here ever holds an address.
"""
import argparse, json, os, re, stat, sys, tempfile, time, urllib.error, urllib.request

SETTINGS = '/etc/royal-cashier-watch/settings.json'
STATE = '/var/lib/royal-cashier-watch/state.json'
# A restart of the cashier during a release takes about a minute and must not wake anybody.
FAILURES = 3
# A cashier that works only now and then: this many missing answers among the last LOOKS.
LOOKS, OFTEN = 15, 5
# All is well again after this many good answers in a row.
WELL = 3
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


BLANK = {'looks': '', 'since': 0, 'ended': 0, 'told': 0, 'kind': ''}


def load_state(path):
    """looks: the last answers, 1 is a missing one; since: when the trouble began; ended: the first good answer after it (0: none yet);
    told: when the owner was written to about it (0: not yet), kind: what was told, see look()."""
    try:
        with open(path, encoding='utf-8') as source:
            value = json.load(source)
        state = {key: value[key] for key in BLANK}
        if (re.fullmatch('[01]{0,%d}' % LOOKS, state['looks']) and state['kind'] in ('', 'mute', 'cashier', 'server')
                and all(type(state[key]) is int and state[key] >= 0 for key in ('since', 'ended', 'told'))):
            return state
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return dict(BLANK)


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
    """'ok'; 'mute': the cashier works, but its messages to the owner do not arrive; 'cashier': the game server answers and says the cashier
    does not work; 'server': no such answer came."""
    status, value = ask(settings['url'])
    if value is None or value.get('service') != 'royal-cashier':
        return 'server'
    if status == 200 and value.get('ok') is True:
        return 'ok'
    return 'mute' if value.get('state') == 'mute' else 'cashier'


def down(what, state, now):
    head = '🔴 Важно, сторож кассы' + (', повторно' if state['told'] else '') + '\n'
    if what == 'mute':
        return (head + 'Касса работает, но её сообщения сюда не доходят.\n'
                + f'Так с {moscow(state["since"])}, уже {lasted(now - state["since"])}. О новых заявках и тревогах она сейчас не напишет: '
                + 'смотри их в кабинете. Нужно проверить связь сервера с Телеграмом.')
    title = 'Сайт отвечает, но касса не работает.' if what == 'cashier' else 'Сервер казино не отвечает: сайт и касса недоступны.'
    if not state['looks'].endswith('1' * FAILURES):
        missed = state['looks'].count('1')
        title += f'\nЭто то проходит, то начинается снова: {missed} из последних {len(state["looks"])} проверок не удались.'
    return (head + title + f'\nНе работает с {moscow(state["since"])}, уже {lasted(now - state["since"])}. Пополнения и выводы стоят, сама касса об этом '
            + 'не напишет. Деньги в кошельке казино остаются на месте. Нужно проверить сервер.')


def well(state):
    what = 'Сообщения кассы снова доходят.' if state['kind'] == 'mute' else 'Касса снова работает.'
    return f'🟢 Сторож кассы\n{what} Перерыв был с {moscow(state["since"])}, {lasted(state["ended"] - state["since"])}.'


def step(settings, state, now, ask=request, send=None):
    """One look: the state to keep and whether every message that had to go was accepted."""
    send = send or (lambda text: tell(settings, text, ask))
    what = look(settings, ask)
    over = state['looks'].endswith('0' * WELL)
    if what == 'ok':
        state = {**state, 'looks': (state['looks'] + '0')[-LOOKS:], 'ended': state['ended'] or now}
        if state['told']:
            if not state['looks'].endswith('0' * WELL):
                return state, True
            # The end the owner could not be told yet is told with a later look, unless a new trouble begins before.
            return (dict(BLANK), True) if send(well(state)) else (state, False)
        return state if '1' in state['looks'] else dict(BLANK), True
    if over:
        # The last trouble was over, also when Telegram did not take the message about it: this is a new one.
        state = dict(BLANK, looks='' if state['told'] else state['looks'])
    state = {**state, 'looks': (state['looks'] + '1')[-LOOKS:], 'since': state['since'] or now, 'ended': 0}
    row = state['looks'].endswith('1' * FAILURES)
    # The cashier stopped after the owner heard only of its messages: that is news, whenever the last one went.
    worse = state['kind'] == 'mute' and what != 'mute' and row
    if state['told'] and not worse and now - state['told'] < REMIND or not state['told'] and not row and state['looks'].count('1') < OFTEN:
        return state, True
    if worse:
        state = {**state, 'told': 0}
    if not send(down(what, state, now)):
        return state, False
    return {**state, 'told': now, 'kind': what}, True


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
    if state['looks'].endswith('1'):
        print('cashier does not work: ' + state['looks'])
    if not told:
        raise SystemExit('Telegram did not accept the message; the next look tries again')


if __name__ == '__main__':
    main()
