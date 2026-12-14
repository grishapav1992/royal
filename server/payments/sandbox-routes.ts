import express, { type Application } from 'express';
import { accounts } from '../accounts';
import { CryptoError } from '../crypto/config';
import type { SandboxPaymentStore } from './sandbox';

export function installSandboxPayments(app: Application, store: SandboxPaymentStore = accounts.sandboxPayments) {
  const base = '/api/nowpayments-sandbox';
  const error = (reason: unknown, res: express.Response) => res.status(reason instanceof CryptoError ? reason.status : 503)
    .json({ error: reason instanceof CryptoError ? reason.message : 'Не удалось подтвердить тестовое пополнение.' });
  app.post(base + '/ipn', express.json({ limit: '32kb', inflate: false }), async (req, res) => {
    try { res.json(await store.receiveIpn(req.body, req.get('x-nowpayments-sig'))); } catch (e) { error(e, res); }
  });
  // Only previously issued Sandbox orders can finish via a verified IPN or the sweep.
  app.use(base, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(410).json({ code: 'PAYMENT_METHOD_RETIRED', error: 'Тестовое пополнение закрыто.' });
  });
  app.use(base, ((reason, _req, res, _next) => {
    res.status(reason?.type === 'entity.too.large' ? 413 : reason?.type === 'entity.parse.failed' ? 400 : 503).json({ error: 'Некорректный запрос тестового пополнения.' });
  }) as express.ErrorRequestHandler);
  const timer = store.config.enabled ? setInterval(() => { void store.sweep().catch(() => {}); }, 15000) : undefined;
  timer?.unref();
  return () => clearInterval(timer);
}
