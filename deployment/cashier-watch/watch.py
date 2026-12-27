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
# All is well again after this many good answers in a row; after LOOKS of them when the trouble came back within AGAIN, so a cashier that
# stops and starts all day does not write all day.
WELL, AGAIN = 3, 3600
# Messages about the past that wait for Telegram.
UNSENT = 5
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


# One trouble. looks: the last answers, 1 is a bad one; since: when it began; run: when the bad answers in a row began; ended: the first good
# answer after it; told: when the owner was last written to about it; due: he should have been, but Telegram did not take the message;
# over: when the last trouble ended; again: this one began soon after it. 0 stands for no.
TIMES = ('since', 'run', 'ended', 'told', 'due', 'over', 'again')
CALM = {'looks': '', **dict.fromkeys(TIMES, 0)}


def blank():
    """down: the cashier or its server does not work; mute: it works, but its messages to the owner do not arrive. They are followed apart."""
    return {'down': dict(CALM), 'mute': dict(CALM), 'unsent': []}


def load_state(path):
    try:
        with open(path, encoding='utf-8') as source:
            value = json.load(source)
        state = {'unsent': value['unsent'], **{name: {key: value[name][key] for key in CALM} for name in ('down', 'mute')}}
        if (isinstance(state['unsent'], list) and len(state['unsent']) <= UNSENT and all(isinstance(text, str) and text for text in state['unsent'])
                and all(re.fullmatch('[01]{0,%d}' % LOOKS, state[name]['looks']) for name in ('down', 'mute'))
                and all(type(state[name][key]) is int and state[name][key] >= 0 for name in ('down', 'mute') for key in TIMES)):
            return state
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return blank()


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


def follow(trouble, bad, now):
    """The trouble after one more answer, and what the owner has to hear: 'alarm', 'over' or nothing."""
    looks = (trouble['looks'] + ('1' if bad else '0'))[-LOOKS:]
    row = looks.endswith('1' * FAILURES)
    if bad:
        trouble = {**trouble, 'looks': looks, 'ended': 0, 'run': trouble['run'] or now, 'since': trouble['since'] or now,
                   'again': trouble['again'] if trouble['since'] else int(0 < trouble['over'] and now - trouble['over'] < AGAIN)}
        if trouble['told']:
            return trouble, 'alarm' if now - trouble['told'] >= REMIND else None
        if row and not trouble['due']:
            # A single bad answer some time before is not its beginning.
            trouble['since'] = trouble['run']
        return trouble, 'alarm' if row or looks.count('1') >= OFTEN else None
    trouble = {**trouble, 'looks': looks, 'run': 0, 'ended': trouble['ended'] or (now if trouble['since'] else 0)}
    if trouble['told'] or trouble['due']:
        return trouble, 'over' if looks.endswith('0' * (LOOKS if trouble['again'] else WELL)) else None
    return trouble if '1' in looks else {**CALM, 'over': trouble['over']}, None


def alarm(what, trouble, now):
    head = '🔴 Важно, сторож кассы' + (', повторно' if trouble['told'] else '') + '\n'
    since = f'с {moscow(trouble["since"])}, уже {lasted(now - trouble["since"])}. '
    if what == 'mute':
        return (head + 'Касса работает, но её сообщения сюда не доходят.\nТак ' + since
                + 'О новых заявках и тревогах она сейчас не напишет: смотри их в кабинете. Нужно проверить связь сервера с Телеграмом.')
    title = 'Сайт отвечает, но касса не работает.' if what == 'cashier' else 'Сервер казино не отвечает: сайт и касса недоступны.'
    if not trouble['looks'].endswith('1' * FAILURES):
        title += f'\nЭто то проходит, то начинается снова: {trouble["looks"].count("1")} из последних {len(trouble["looks"])} проверок не удались.'
    return (head + title + '\nНе работает ' + since + 'Пополнения и выводы стоят, сама касса об этом не напишет. '
            + 'Деньги в кошельке казино остаются на месте. Нужно проверить сервер.')


def over(name, trouble):
    what = 'Касса снова работает.' if name == 'down' else 'Сообщения кассы снова доходят.'
    late = '' if trouble['told'] else ' Написать об этом сразу не вышло: Телеграм не принял сообщение.'
    return f'🟢 Сторож кассы\n{what} Перерыв был с {moscow(trouble["since"])}, {lasted(trouble["ended"] - trouble["since"])}.{late}'


def step(settings, state, now, ask=request, send=None):
    """One look: the state to keep and whether every message that had to go was accepted."""
    send = send or (lambda text: tell(settings, text, ask))
    what, state, accepted = look(settings, ask), {**state, 'unsent': list(state['unsent'])}, True
    # Whether the messages arrive is not known while the cashier itself does not work.
    for name, bad in (('down', what in ('cashier', 'server')), ('mute', what == 'mute'))[:1 if what in ('cashier', 'server') else 2]:
        trouble, news = follow(state[name], bad, now)
        if news == 'alarm':
            taken = send(alarm(what, trouble, now))
            accepted = accepted and taken
            trouble = {**trouble, 'told': now, 'due': 0} if taken else {**trouble, 'due': 1}
        elif news == 'over':
            # Kept apart from the trouble, so a new one is told whether or not Telegram takes this.
            state['unsent'] = (state['unsent'] + [over(name, trouble)])[-UNSENT:]
            trouble = {**CALM, 'over': trouble['ended']}
        state[name] = trouble
    while accepted and state['unsent']:
        accepted = send(state['unsent'][0])
        if accepted:
            state['unsent'].pop(0)
    return state, accepted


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
    for name in ('down', 'mute'):
        if state[name]['looks'].endswith('1'):
            print(name + ': ' + state[name]['looks'])
    if not told:
        raise SystemExit('Telegram did not accept the message; the next look tries again')


if __name__ == '__main__':
    main()
