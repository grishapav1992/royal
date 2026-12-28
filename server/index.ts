import { listenHost } from './listenHost';
import { installFlagToteRoutes } from './flagToteRoutes';
import { installDemoWallet } from './demoWalletRoutes';
import { installClubFineRoutes } from './clubFineRoutes';
import { installProgression } from './progressionRoutes';
import {installCaribbeanCrew} from './caribbeanCrewRoutes';
import {installStarSpinCollection} from './starSpinCollectionRoutes';
import {installCosmicCrew} from './cosmicCrewRoutes';
import {CosmicCrewStore} from './cosmicCrew';
import {installCaribbeanVoyage} from './caribbeanVoyageRoutes';
import {CaribbeanVoyageStore} from './caribbeanVoyage';
import { installDragonPathProgress } from './dragonPathProgressRoutes';
import { installGameModuleAssets } from './gameModuleAssets';
import { installCasinoApiPro } from './casinoApiProRoutes';
import { installCryptoWallet } from './cryptoWalletRoutes';
import { PayoutConfirmation } from './payoutConfirmation';
import { installPaymentCredits } from './payments/credits';
import { installPaymentMethods } from './payments/methods';
import { installSandboxPayments } from './payments/sandbox-routes';
import { installMira } from './miraRoutes';
import { installSkinStudio } from './skinStudioRoutes';
import { defineServer, defineRoom } from '@colyseus/core';
import { GuardedWebSocketTransport } from './socketGuard';
import express from 'express';
import { resolve } from 'node:path';
import { LobbyRoom } from './LobbyRoom';
import { AuthCodes } from './mail/authCodes';
import { emailApiFromEnv } from './mail/emailApi';
import { authMailFromEnv } from './mail/authApi';
import { installAuth } from './authRoutes';
import { accounts } from './accounts';
import { installFinanceAdmin } from './admin/routes';
import { AdminConfirmation } from './admin/confirmation';
import { AdminAccess } from './admin/access';
import { installSessionRefresh } from './sessionCookies';
import { installClientRedirect } from './clientRedirect';
import { installRiskLimits } from './risk/routes';
import { cashFine, cashGames, cashGifts, cashProgress, duels, startCashWorker } from './cash';
import { startAutoWriteOff } from './cash/autoWriteOff';
import { cashierWithGames, installCashWallet, installPlayOnly } from './cash/routes';
import { SkinOrders } from './cash/skins';
import { paySkinsWithCash } from './skinPayments';
import { installPromoCodes } from './promo/routes';
import { SupportFacts } from './support/facts';
import { supportLetters } from './support/letter';
import { installSupport } from './support/routes';
import { installMailSubscriptions } from './mail/routes';
import { readRuntimeConfig, servesClient } from './runtimeConfig';
import { installCors } from './cors';
import { installSecurityHeaders } from './securityHeaders';

const port = Number(process.env.PORT || 2567);
const runtime = readRuntimeConfig();
const sendAuthCode = process.env.NODE_ENV === 'test' ? undefined : authMailFromEnv();
const codes = sendAuthCode ? new AuthCodes(accounts.schema, accounts.ready, sendAuthCode) : undefined;
let stopTote: (() => void) | undefined;
let stopCrypto: (() => void) | undefined;
let stopSandbox: (() => void) | undefined;
let stopSkinStudio: (() => Promise<void>) | undefined;
let stopPromo: (() => void) | undefined;
let stopCash: (() => Promise<void>) | undefined;
let stopSupport: (() => Promise<void>) | undefined;
let stopAutoWriteOff: (() => Promise<void>) | undefined;
const server = defineServer({
  transport: new GuardedWebSocketTransport({ maxPayload: 8192, pingInterval: 5000, pingMaxRetries: 3 }),
  beforeListen: async () => { await accounts.ready; await cashGames?.ready; await duels.started; await cashGifts?.spins.ready; await cashProgress?.ready; await codes?.ready; },
  // New players join the fullest room below ROOM_CAPACITY; when every room is full they overflow into the fullest one up to ROOM_OVERFLOW_CAPACITY.
  rooms: { lobby: defineRoom(LobbyRoom).sortBy({ open: -1, clients: -1 }) },
  express: async app => {
    app.disable('x-powered-by');
    installSecurityHeaders(app);
    app.set('trust proxy', runtime.trustProxyHops);
    app.use((req, res, next) => {
      if (runtime.requireHttpsRedirect && process.env.NODE_ENV === 'production' && runtime.publicOrigin && !req.secure && req.path !== '/healthz' && req.path !== '/internal/payments/events') {
        res.redirect(308, runtime.publicOrigin + req.originalUrl); return;
      }
      next();
    });
    // Before the origin check: a page visit carries the session cookie and no Origin, which the check refuses.
    if (codes) installClientRedirect(app, emailApiFromEnv()?.site, runtime.publicOrigin);
    installCors(app, { allowed: runtime.allowedOrigins, crossOrigin: runtime.crossOrigin });
    installSessionRefresh(app);
    installPaymentMethods(app);
    const confirmation = new AdminConfirmation(accounts, codes, undefined, new AdminAccess(accounts));
    // The balance of the games is chosen before anything that reads, limits or fills it: the promo codes below too.
    installCashWallet(app, accounts, cashGames, id => { void cashProgress?.catchUp(id); });
    installPlayOnly(app, accounts, cashGames);
    const mail = installMailSubscriptions(app);
    const promos = installPromoCodes(app, { mailer: mail.mailer, mailReady: mail.subscriptions.ready, cashSchema: cashGames?.db.schema, cash: cashGifts,
      inviteApi: codes ? emailApiFromEnv() : undefined, confirmation,
      leftLetters: token => mail.subscriptions.unsubscribe(token, 'mail-service') });
    stopPromo = promos.stop;
    installAuth(app, {
      codes,
      promo: { redeemInvitation: async (accountId, token) => { await accounts.financeAdmin.assertAllowed(accountId); return promos.promo.redeemInvitation(accountId, token); } },
    });
    installCaribbeanCrew(app);
    installStarSpinCollection(app);
    installCosmicCrew(app, new CosmicCrewStore(accounts.progression.db, accounts.ready, Date.now, cashProgress));
    installCaribbeanVoyage(app, new CaribbeanVoyageStore(accounts.progression.db, accounts.ready, Date.now, cashProgress));
    installDragonPathProgress(app, cashProgress);
    stopCash = startCashWorker();
    // Lost deposits with nothing to choose are written off without the owner (docs/crypto-gateway.md, «Автоматическое списание»).
    if (accounts.cryptoWallet.config.url) stopAutoWriteOff = startAutoWriteOff(accounts.cryptoWallet, cashGames, accounts.financeAdmin);
    // Risk limits check new stakes before the shared wallet and add their own cabinet section before the finance catch-all.
    installRiskLimits(app, { cash: cashGames, confirmation });
    // The support adds its own cabinet section too, and an operator without the rights of the owner answers there.
    const support = installSupport(app, { confirmation, facts: new SupportFacts(accounts, cashierWithGames(accounts.cryptoWallet, cashGames), promos.promo, cashGames),
      letters: supportLetters(codes ? emailApiFromEnv() : undefined) }); stopSupport = support.stop;
    installFinanceAdmin(app, undefined, undefined, { serveAdminHtml: servesClient(runtime), cash: cashGames, confirmation, operator: support.operator });
    installDemoWallet(app);
    installClubFineRoutes(app, cashFine);
    stopTote = installFlagToteRoutes(app, accounts.wallet.tote);
    installProgression(app, cashGifts && { ...cashGifts, catchUp: id => cashProgress!.catchUp(id) });
    stopSandbox = installSandboxPayments(app);
    installCasinoApiPro(app);
    stopCrypto = installCryptoWallet(app, cashierWithGames(accounts.cryptoWallet, cashGames), undefined, new PayoutConfirmation(accounts.cryptoWallet, codes));
      installPaymentCredits(app, accounts.paymentCredits, accounts.paymentEventSecret);
    await installMira(app);
    // Also with the cash games switched off: an order accepted on that money must not be paid or returned on the test balance.
    const skinOrders = new SkinOrders(accounts.progression.db, accounts.ready, cashGames);
    paySkinsWithCash(skinOrders.payments);
    stopSkinStudio = await installSkinStudio(app, undefined, undefined, undefined, skinOrders.choose);
    app.get('/healthz', async (_req, res) => {
      try { await accounts.health(); res.json({ ok: true, service: 'royal-arcade' }); }
      catch { res.status(503).json({ ok: false, service: 'royal-arcade' }); }
    });
    // Only whether the cashier works, nothing about it.
    app.get('/healthz/cashier', async (_req, res) => {
      const state = await accounts.cryptoWallet.works();
      res.setHeader('Cache-Control', 'no-store'); res.status(state === 'ok' ? 200 : 503).json({ ok: state === 'ok', state, service: 'royal-cashier' });
    });
    installGameModuleAssets(app);
    // The frontend host serves the client bundle in the split topology.
    if (servesClient(runtime)) {
      app.use(express.static(resolve('dist'), { maxAge: '1h', setHeaders: (res, path) => { if (path.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); } }));
      app.get('/', (_req, res) => res.sendFile(resolve('dist/index.html')));
    }
  },
});
server.onBeforeShutdown(async () => { console.info(JSON.stringify({ event: 'lobby-server-shutdown', uptimeSeconds: Math.floor(process.uptime()) })); await stopSkinStudio?.(); });
server.onShutdown(async () => { stopPromo?.(); stopTote?.(); stopCrypto?.(); stopSandbox?.(); await stopCash?.(); await stopAutoWriteOff?.(); await stopSupport?.(); await codes?.close(); await accounts.close(); });
await server.listen(port, listenHost());
console.log(`Royal server listening on port ${port}`);
