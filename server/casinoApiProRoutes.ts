import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { type Application } from 'express';
import { accounts, type AccountStore } from './accounts';
import { casinoApiProConfig, walletBinding, type CasinoApiProConfig } from './casinoApiPro';
import { ProviderWalletError, type ProviderOperation } from './casinoApiProWallet';

export function verifyWalletSignature(secret: string, timestamp: unknown, signature: unknown, raw: Buffer, now = Date.now()) {
  if (typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300 || typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256',secret).update(timestamp).update('.').update(raw).digest();
  return timingSafeEqual(expected,Buffer.from(signature,'hex'));
}

export function installCasinoApiPro(app: Application, config = casinoApiProConfig(), store: AccountStore = accounts) {
  const binding = config ? walletBinding(config) : '';
  app.use('/api/casinoapipro/wallet', express.raw({type:'application/json',limit:'16kb',inflate:false}), (req,res,next) => {
    res.setHeader('Cache-Control','no-store');
    if (!config) { res.status(503).json({error_code:'NOT_CONFIGURED'}); return; }
    if (!Buffer.isBuffer(req.body) || !verifyWalletSignature(config.walletSecret,req.get('x-timestamp'),req.get('x-signature'),req.body)) { res.status(401).json({error_code:'INVALID_REQUEST'}); return; }
    try { res.locals.callback = JSON.parse(req.body.toString('utf8')); next(); }
    catch { res.status(400).json({error_code:'INVALID_REQUEST'}); }
  });
  for (const operation of ['balance','debit','credit','refund','rollback'] as ProviderOperation[]) {
    app.post(`/api/casinoapipro/wallet/${operation}`, async (_req,res) => {
      try { res.json(await store.casinoApiProWallet.callback(operation,res.locals.callback,config!.currency,binding)); }
      catch (error) {
        if (error instanceof ProviderWalletError) res.status(error.status).json({error_code:error.code});
        else res.status(500).json({error_code:'WALLET_UNAVAILABLE'});
      }
    });
  }
}
