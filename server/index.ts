import { listenHost } from './listenHost';
import { installFlagToteRoutes } from './flagToteRoutes';
import { installDemoWallet } from './demoWalletRoutes';
import { installClubFineRoutes } from './clubFineRoutes';
import { installProgression } from './progressionRoutes';
import {installCaribbeanCrew} from './caribbeanCrewRoutes';
import {installStarSpinCollection} from './starSpinCollectionRoutes';
import {installCosmicCrew} from './cosmicCrewRoutes';
import {installCaribbeanVoyage} from './caribbeanVoyageRoutes';
import { installDragonPathProgress } from './dragonPathProgressRoutes';
import { installGameModuleAssets } from './gameModuleAssets';
import { installCasinoApiPro } from './casinoApiProRoutes';
import { installCryptoWallet } from './cryptoWalletRoutes';
import { installPaymentCredits } from './payments/credits';
import { installPaymentMethods } from './payments/methods';
import { installSandboxPayments } from './payments/sandbox-routes';
import { installMira } from './miraRoutes';
import { installSkinStudio } from './skinStudioRoutes';
import { defineServer, defineRoom } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import express from 'express';
import { resolve } from 'node:path';
import { appendFile } from 'node:fs/promises';
import { LobbyRoom } from './LobbyRoom';
import { AuthLinks } from './mail/authLinks';
import { emailApiFromEnv } from './mail/emailApi';
import { authMailFromEnv } from './mail/authApi';
import { installAuth } from './authRoutes';
import { accounts } from './accounts';
import { installFinanceAdmin } from './admin/routes';
import { installRiskLimits } from './risk/routes';
import { assertPlayMoney, cashGames, startCashWorker } from './cash';
import { startAutoWriteOff } from './cash/autoWriteOff';
import { cashierWithGames, installCashWallet, installPlayOnly } from './cash/routes';
import { installPromoCodes } from './promo/routes';
import { installMailSubscriptions } from './mail/routes';
import { readRuntimeConfig, servesClient } from './runtimeConfig';
import { installCors } from './cors';
import { installClientRedirect } from './clientRedirect';
import { installSecurityHeaders } from './securityHeaders';

const port = Number(process.env.PORT || 2567);
const runtime = readRuntimeConfig();
const sendAuthLetter = process.env.NODE_ENV === 'test' ? undefined : authMailFromEnv();
const links = sendAuthLetter ? new AuthLinks(accounts.schema, accounts.ready, sendAuthLetter) : undefined;
const recoveryMailbox = process.env.NODE_ENV === 'test' ? process.env.ROYAL_PASSWORD_RECOVERY_MAILBOX : undefined;
let stopTote: (() => void) | undefined;
let stopCrypto: (() => void) | undefined;
let stopSandbox: (() => void) | undefined;
let stopSkinStudio: (() => Promise<void>) | undefined;
let stopPromo: (() => void) | undefined;
let stopCash: (() => Promise<void>) | undefined;
let stopAutoWriteOff: (() => Promise<void>) | undefined;
const server = defineServer({
  transport: new WebSocketTransport({ maxPayload: 8192, pingInterval: 5000, pingMaxRetries: 3 }),
  beforeListen: async () => { await accounts.ready; await cashGames?.ready; await links?.ready; },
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
    if (links) installClientRedirect(app, emailApiFromEnv()?.site, runtime.publicOrigin);
    installCors(app, { allowed: runtime.allowedOrigins, crossOrigin: runtime.crossOrigin });
    installPaymentMethods(app);
    // The balance of the games is chosen before anything that reads, limits or fills it: the promo codes below too.
    installCashWallet(app, accounts, cashGames);
    installPlayOnly(app, accounts, cashGames);
    const mail = installMailSubscriptions(app);
    const promos = installPromoCodes(app, { mailer: mail.mailer, mailReady: mail.subscriptions.ready,
      inviteApi: links ? emailApiFromEnv() : undefined,
      leftLetters: token => mail.subscriptions.unsubscribe(token, 'mail-service') });
    stopPromo = promos.stop;
    installAuth(app, {
      links,
      // The spins of an invitation belong to the test balance, like every other promo code.
      promo: { redeemInvitation: async (accountId, token) => { await assertPlayMoney(accountId); return promos.promo.redeemInvitation(accountId, token); } },
      sendRecoveryCode: recoveryMailbox ? async (email, code) => {
        await appendFile(recoveryMailbox, JSON.stringify({ email, code, sentAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
      } : undefined,
    });
    installCaribbeanCrew(app);
    installStarSpinCollection(app);
    installCosmicCrew(app);
    installCaribbeanVoyage(app);
    installDragonPathProgress(app);
    stopCash = startCashWorker();
    // Lost deposits with nothing to choose are written off without the owner (docs/crypto-gateway.md, «Автоматическое списание»).
    if (accounts.cryptoWallet.config.url) stopAutoWriteOff = startAutoWriteOff(accounts.cryptoWallet, cashGames, accounts.financeAdmin);
    // Risk limits check new stakes before the shared wallet and add their own cabinet section before the finance catch-all.
    installRiskLimits(app, { cash: cashGames });
    installFinanceAdmin(app, undefined, undefined, { serveAdminHtml: servesClient(runtime), cash: cashGames });
    installDemoWallet(app);
    installClubFineRoutes(app);
    stopTote = installFlagToteRoutes(app, accounts.wallet.tote);
    installProgression(app);
    stopSandbox = installSandboxPayments(app);
    installCasinoApiPro(app);
    stopCrypto = installCryptoWallet(app, cashierWithGames(accounts.cryptoWallet, cashGames));
      installPaymentCredits(app, accounts.paymentCredits, accounts.paymentEventSecret);
    await installMira(app);
    stopSkinStudio = await installSkinStudio(app);
    app.get('/healthz', async (_req, res) => {
      try { await accounts.health(); res.json({ ok: true, service: 'royal-arcade' }); }
      catch { res.status(503).json({ ok: false, service: 'royal-arcade' }); }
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
server.onShutdown(async () => { stopPromo?.(); stopTote?.(); stopCrypto?.(); stopSandbox?.(); await stopCash?.(); await stopAutoWriteOff?.(); await links?.close(); await accounts.close(); });
await server.listen(port, listenHost());
console.log(`Royal server listening on port ${port}`);
