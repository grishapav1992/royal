import express, { type Application, type Request, type Response } from 'express';
import { accounts, allowedOrigin, AuthError, cookieToken, type AccountStore } from '../accounts';
import { adultConfirmations, type AdultConfirmationStore } from '../adultConfirmations';
import type { MailSubscription } from '../../src/shared/mailContract';
import { confirmationEmail } from './letters';
import { MailRejectedError } from './unione';
import { isMailToken, MailError, mailSubscriptions, type MailSubscriptionStore } from './subscriptions';
import { mailerFromEnv, mailSiteUrl, unsubscribePageUrl, type Mailer } from './transport';

/** Consent to club letters: the player's own switch, the confirmation from the letter and the one-click unsubscribe. */
export function installMailSubscriptions(app: Application, options: { store?: AccountStore; subscriptions?: MailSubscriptionStore;
  adults?: AdultConfirmationStore; mailer?: Mailer; siteUrl?: string } = {}) {
  const store = options.store ?? accounts;
  const adults = options.adults ?? adultConfirmations(store.schema, store.ready);
  const subscriptions = options.subscriptions ?? mailSubscriptions(store.schema, adults.ready);
  const mailer = options.mailer ?? mailerFromEnv(), site = options.siteUrl ?? mailSiteUrl();
  const available = mailer.kind !== 'disabled';

  const route = (action: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { const body = await action(req, res); if (!res.headersSent) res.json(body); }
    catch (error) {
      if (error instanceof MailError && error.retryIn) res.setHeader('Retry-After', error.retryIn);
      if (error instanceof MailError || error instanceof AuthError) { res.status(error.status).json({ error: error.message }); return; }
      console.error(JSON.stringify({ event: 'mail-subscription-failed', error: (error as Error)?.message }));
      res.status(503).json({ error: 'Подписка сейчас недоступна. Попробуй позже.' });
    }
  };
  const session = async (req: Request) => {
    const account = (await store.session(cookieToken(req.headers.cookie)))?.account;
    if (!account) throw new AuthError(401, 'Войди в аккаунт ещё раз.');
    return account;
  };
  const answer = async (account: { id: string; email: string }): Promise<MailSubscription> =>
    ({ available, state: await subscriptions.state(account.id), email: account.email });

  app.use('/api/mail', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!allowedOrigin(req.get('origin'))) { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
    next();
  }, express.json({ limit: '1kb', inflate: false }));

  app.get('/api/mail/subscription', route(async req => answer(await session(req))));
  app.post('/api/mail/subscription', route(async req => {
    const account = await session(req), subscribe = req.body?.subscribe;
    if (typeof subscribe !== 'boolean') throw new MailError(400, 'Выбери, присылать ли письма.');
    const source = req.body?.source === 'entry' ? 'entry' : 'settings';
    if (!subscribe) { await subscriptions.decline(account.id, account.email, source); return answer(account); }
    if (!available) throw new MailError(503, 'Подписка сейчас недоступна. Попробуй позже.');
    if (!await adults.confirmed(account.id)) throw new MailError(403, 'Письма клуба только для тех, кому исполнилось 18 лет.');
    const token = await subscriptions.request(account.id, account.email, source);
    if (token) {
      try { await mailer.send(confirmationEmail(account.email, site, token)); }
      catch (error) {
        await subscriptions.letterFailed(account.id, token);
        console.warn(JSON.stringify({ event: 'mail-confirmation-failed', error: (error as Error)?.message }));
        if (error instanceof MailRejectedError) throw new MailError(422, 'Почтовый сервис не принимает этот адрес, письма на него не дойдут.');
        throw new MailError(502, 'Не удалось отправить письмо. Попробуй ещё раз.');
      }
    }
    return answer(account);
  }));
  // The letter opens a page with a button. Mail scanners follow links, so a plain GET never confirms anything.
  app.post('/api/mail/confirm', route(async req => { await subscriptions.confirm(req.body?.token); return { ok: true }; }));
  app.post('/api/mail/unsubscribe', route(async req => {
    const oneClick = req.query.token !== undefined;
    await subscriptions.unsubscribe(oneClick ? req.query.token : req.body?.token, oneClick ? 'one-click' : 'letter');
    return { ok: true };
  }));
  // A mail program without one-click support opens the same address in a browser.
  app.get('/api/mail/unsubscribe', (req, res) => {
    res.redirect(302, isMailToken(req.query.token) ? unsubscribePageUrl(site, req.query.token) : site + '/');
  });
  app.use('/api/mail', (_req, res) => { res.status(404).json({ error: 'Операция не поддерживается.' }); });
  return { subscriptions, mailer };
}
