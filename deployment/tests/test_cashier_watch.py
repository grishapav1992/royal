import importlib.util
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / 'cashier-watch' / 'watch.py'
spec = importlib.util.spec_from_file_location('cashier_watch', SOURCE)
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)

URL, TOKEN, CHAT = 'https://casino.example/healthz/cashier', '1234567:' + 'a' * 35, '555000111'
SETTINGS = {'url': URL, 'chatId': CHAT, 'token': TOKEN}
OK, SICK, GONE = (200, {'ok': True, 'service': 'royal-cashier'}), (503, {'ok': False, 'service': 'royal-cashier'}), (None, None)
MUTE = (503, {'ok': False, 'state': 'mute', 'service': 'royal-cashier'})
START = 1_798_000_000


class Bench:
    def __init__(self):
        self.answer, self.telegram, self.sent, self.state, self.now = OK, (200, {'ok': True}), [], watch.load_state('/nonexistent'), START

    def ask(self, url, body=None):
        if url == URL:
            return self.answer
        assert url == f'https://api.telegram.org/bot{TOKEN}/sendMessage' and body['chat_id'] == CHAT
        if self.telegram[0] == 200:
            self.sent.append(body['text'])
        return self.telegram

    def step(self, answer, times=1):
        self.answer = answer
        for _ in range(times):
            self.state, told = watch.step(SETTINGS, self.state, self.now, self.ask)
            self.now += 120
        return told


class CashierWatchTests(unittest.TestCase):
    def calm(self, b):
        """Nothing goes on and nothing waits; only the time of the last trouble may be kept."""
        return all({**b.state[name], 'over': 0} == watch.CALM for name in ('down', 'mute')) and not b.state['unsent']

    def test_a_short_restart_wakes_nobody_and_a_real_stop_is_told_once_and_its_end_too(self):
        b = Bench()
        b.step(OK), b.step(GONE, 2), b.step(OK), b.step(SICK, 2), b.step(OK, 15)
        self.assertEqual([b.sent, b.state], [[], watch.blank()])
        b.step(GONE), b.step(OK, 3)
        began = b.now
        b.step(SICK, 10)
        self.assertEqual(len(b.sent), 1)
        self.assertIn('Сайт отвечает, но касса не работает.', b.sent[0])
        self.assertIn(f'Не работает с {watch.moscow(began)}, уже 4 мин', b.sent[0], 'a single miss before is not its beginning')
        b.step(OK, 2)
        self.assertEqual(len(b.sent), 1)
        b.step(OK, 5)
        self.assertEqual([len(b.sent), self.calm(b)], [2, True])
        self.assertIn('Касса снова работает.', b.sent[1])
        self.assertIn('20 мин', b.sent[1])

    def test_a_server_without_an_answer_a_page_of_somebody_else_and_a_reminder(self):
        for answer in (GONE, (502, None), (200, None), (200, {'ok': True}), (404, {'ok': True, 'service': 'other'})):
            b = Bench()
            b.step(answer, 3)
            self.assertIn('Сервер казино не отвечает', b.sent[0], answer)
        b.step(GONE, 178)
        self.assertEqual(len(b.sent), 1)
        b.step(GONE, 5)
        self.assertEqual(len(b.sent), 2)
        self.assertIn('повторно', b.sent[1])

    def test_a_message_telegram_did_not_take_goes_with_a_later_look(self):
        b = Bench()
        b.telegram = GONE
        self.assertFalse(b.step(SICK, 5))
        b.telegram = (200, {'ok': True})
        self.assertTrue(b.step(SICK))
        self.assertEqual(len(b.sent), 1)
        # The end waits for Telegram, and a new stop is told in the meantime.
        b.telegram = (429, {'ok': False})
        self.assertFalse(b.step(OK, 4))
        self.assertEqual(len(b.state['unsent']), 1)
        again = b.now
        self.assertFalse(b.step(GONE, 3))
        b.telegram = (200, {'ok': True})
        self.assertTrue(b.step(GONE))
        self.assertEqual(len(b.sent), 3)
        self.assertIn('Не работает с ' + watch.moscow(again), b.sent[1])
        self.assertNotIn('повторно', b.sent[1])
        self.assertIn('Касса снова работает.', b.sent[2])
        self.assertEqual(b.state['unsent'], [])

    def test_a_stop_that_ended_before_telegram_took_anything_is_told_afterwards(self):
        b = Bench()
        b.telegram = GONE
        began = b.now
        b.step(SICK, 30), b.step(OK, 10)
        self.assertEqual(b.sent, [])
        b.telegram = (200, {'ok': True})
        b.step(OK)
        self.assertEqual([len(b.sent), self.calm(b)], [1, True])
        self.assertIn(f'Перерыв был с {watch.moscow(began)}, 1 ч 0 мин. Написать об этом сразу не вышло', b.sent[0])

    def test_a_cashier_that_works_now_and_then_does_not_write_all_day(self):
        b = Bench()
        for _ in range(12):
            b.step(SICK, 2), b.step(OK)
        self.assertEqual(len(b.sent), 1)
        self.assertIn('5 из последних 7 проверок не удались', b.sent[0])
        b.step(OK, 2)
        self.assertEqual(len(b.sent), 2)
        self.assertIn('Касса снова работает.', b.sent[1])
        # Two hours of stops of six minutes: the first and its end, the second, and its end once all is well for half an hour.
        b = Bench()
        for _ in range(10):
            b.step(SICK, 3), b.step(OK, 3)
        self.assertEqual(len(b.sent), 3)
        b.step(OK, 15)
        self.assertEqual([len(b.sent), self.calm(b)], [4, True])

    def test_a_cashier_that_only_cannot_write_is_told_as_that_and_a_stop_after_it_on_its_own(self):
        b = Bench()
        b.step(MUTE, 30)
        self.assertEqual(len(b.sent), 1)
        self.assertIn('Касса работает, но её сообщения сюда не доходят.', b.sent[0])
        self.assertNotIn('Пополнения и выводы стоят', b.sent[0])
        # A restart in the meantime wakes nobody.
        b.step(GONE, 2), b.step(MUTE, 15)
        self.assertEqual(len(b.sent), 1)
        began = b.now
        b.step(SICK, 3)
        self.assertEqual(len(b.sent), 2)
        self.assertIn(f'Не работает с {watch.moscow(began)}, уже 4 мин', b.sent[1])
        b.step(OK, 3)
        self.assertEqual([len(b.sent), self.calm(b)], [4, True])
        self.assertIn(f'Касса снова работает. Перерыв был с {watch.moscow(began)}, 6 мин.', b.sent[2])
        self.assertIn('Сообщения кассы снова доходят.', b.sent[3])

    def test_the_state_survives_between_looks_and_a_broken_file_starts_anew(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'state.json')
            state = {**watch.blank(), 'down': {**watch.CALM, 'looks': '0111', 'since': START, 'run': START, 'told': START + 360}, 'unsent': ['x']}
            watch.save_state(path, state)
            self.assertEqual([watch.load_state(path), os.listdir(folder)], [state, ['state.json']])
            spoiled = [{**state, 'down': {**state['down'], **change}} for change in ({'looks': '2'}, {'since': -1}, {'told': True}, {'looks': 5})]
            for broken in ('', '[]', '{}', *map(json.dumps, [*spoiled, {**state, 'mute': None}, {**state, 'unsent': [1]}, {**state, 'unsent': ['x'] * 6}])):
                Path(path).write_text(broken)
                self.assertEqual(watch.load_state(path), watch.blank(), broken)

    def test_settings_and_token_come_only_from_closed_files(self):
        with tempfile.TemporaryDirectory() as folder:
            settings, token = Path(folder, 'settings.json'), Path(folder, 'token')
            token.write_text(TOKEN + '\n')
            settings.write_text(json.dumps({'url': URL, 'chatId': CHAT, 'tokenFile': str(token)}))
            os.chmod(token, 0o600), os.chmod(settings, 0o600)
            self.assertEqual(watch.load_settings(str(settings)), SETTINGS)
            os.chmod(token, 0o644)
            with self.assertRaises(SystemExit) as open_file:
                watch.load_settings(str(settings))
            self.assertNotIn(TOKEN, str(open_file.exception))
            os.chmod(token, 0o600)
            for change in ({'url': 'http://casino.example/healthz/cashier'}, {'url': 'https://casino.example/other'}, {'chatId': '-100'}, {'extra': 'x'}):
                settings.write_text(json.dumps({'url': URL, 'chatId': CHAT, 'tokenFile': str(token), **change}))
                with self.assertRaises(SystemExit):
                    watch.load_settings(str(settings))

    def test_a_real_answer_is_read_a_redirect_is_not_followed_and_silence_is_no_error(self):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == '/moved':
                    self.send_response(308), self.send_header('Location', '/ok'), self.end_headers()
                    return
                sick = self.path == '/sick'
                self.send_response(503 if sick else 200), self.end_headers()
                self.wfile.write(json.dumps({'ok': not sick, 'service': 'royal-cashier'}).encode())

            def log_message(self, *_):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        try:
            self.assertEqual([watch.request(base + '/ok'), watch.request(base + '/sick')], [OK, SICK])
            self.assertEqual(watch.request(base + '/moved')[0], 308)
        finally:
            server.shutdown(), server.server_close()
        self.assertEqual(watch.request(base + '/ok', timeout=2), (None, None))


if __name__ == '__main__':
    unittest.main()
