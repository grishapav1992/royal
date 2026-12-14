import { closedStart, acceptedOperation } from '../catalogAccess';
import { createServer } from 'node:http';
import { NilePlayLedger, NilePlayError } from './nile-play-ledger';
import { gameAccountId } from '../../src/shared/nileWallet';
import { requireFinanceAdmin } from '../admin/validation';
import { CryptoError } from '../crypto/config';
import { PvpStore } from '../pvp/store';
import {NileGameRuntime} from './nile-game-runtime';
import {WalletError} from '../demoWallet';
import {NileCombatEscrow} from './combat-escrow';
export function createNilePlayServer(ledger: NilePlayLedger) {
    const pvp = new PvpStore(ledger);
    pvp.ready.catch(() => {});
    const games=new NileGameRuntime(ledger);games.ready.catch(()=>{});
    const combat=new NileCombatEscrow(ledger);combat.ready.catch(()=>{});
    let sweeping = false;
    const sweep = setInterval(() => { if (!sweeping) { sweeping = true; void Promise.allSettled([pvp.sweep(),combat.recoverExpired()]).finally(() => { sweeping = false; }); } }, 1000);
    sweep.unref();
    const attempts = new Map<string, {
        at: number;
        n: number;
    }>();
    const server = createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        const respond = (status: number, value: unknown) => { res.writeHead(status); res.end(JSON.stringify(value)); };
        try {
            if (req.method !== 'POST' || req.url !== '/command')
                throw new NilePlayError('invalid_play_endpoint', 405);
            let size = 0;
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 16384)
                    throw new NilePlayError('invalid_play_request', 413);
                chunks.push(chunk);
            }
            let body: any;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            }
            catch {
                throw new NilePlayError('invalid_play_request', 400);
            }
            if (!body || Object.keys(body).sort().join(',') !== 'accountId,action,value' || !gameAccountId(body.accountId))
                throw new NilePlayError('invalid_play_request', 400);
            if (size > 2048 && body.action !== 'pvp-sync'&&body.action!=='native-game'&&!['finance-report','finance-adjust'].includes(body.action)) throw new NilePlayError('invalid_play_request', 413);
            if(body.action==='finance-report'||body.action==='finance-adjust'){
                requireFinanceAdmin(body.accountId);
                if(body.action==='finance-report'){await games.ready;await pvp.ready;respond(200,await ledger.adminReport(body.value));}
                else{
                    if(body.value?.actorId!==body.accountId)throw new CryptoError(403,'Неверный автор действия.');
                    respond(200,await ledger.adminAdjust(body.value));
                }
            }
            else if (body.action === 'wallet') {
                if (body.value !== null)
                    throw new NilePlayError('invalid_play_request', 400);
                respond(200, await ledger.wallet(body.accountId));
            }
            else if (body.action === 'deposit') {
                if (body.value !== null)
                    throw new NilePlayError('invalid_play_request', 400);
                respond(200, await ledger.provision(body.accountId));
            }
            else if (body.action === 'spin')
                respond(200, await ledger.spin(body.accountId, body.value));
            else if (body.action === 'claim') {
                const now = Date.now();
                for (const [id, row] of attempts)
                    if (now - row.at > 60000)
                        attempts.delete(id);
                const previous = attempts.get(body.accountId), record = previous && now - previous.at < 60000 ? previous : { at: now, n: 0 };
                if (++record.n > 5 || (!attempts.has(body.accountId) && attempts.size >= 10000))
                    throw new NilePlayError('play_rate_limit', 429);
                attempts.set(body.accountId, record);
                respond(200, await ledger.claim(body.accountId, body.value));
            }
            else if(body.action==='skin-purchase')respond(200,await games.skinPurchase(body.accountId,body.value));
            else if (body.action === 'native-game') {
                const command = body.value as {method?: string; path?: string; body?: {id?: unknown}} | null;
                if (command?.method === 'POST' && command.path && closedStart(command.path, command.body)) {
                    await games.ready;
                    if (!await acceptedOperation(ledger.db, body.accountId, command.path, command.body?.id))
                        throw new WalletError(409, 'Игра закрыта. Ставка не списана.');
                }
                respond(200, await games.run(body.accountId, body.value));
            }
            // Private Unix socket only. Public player routes never forward these commands.
            else if(body.action==='combat-fund')respond(200,await combat.fund(body.accountId,body.value));
            else if(body.action==='combat-settle')respond(200,await combat.settle(body.accountId,body.value));
            else if(body.action==='combat-cancel')respond(200,await combat.cancel(body.accountId,body.value));
            else if (body.action === 'pvp-command') {
                const v = body.value;
                if (!v || Object.keys(v).sort().join(',') !== 'name,request,roomId') throw new NilePlayError('invalid_pvp_request',400);
                respond(200, await pvp.command({accountId:body.accountId,name:v.name,roomId:v.roomId},v.request));
            }
            else if (body.action === 'pvp-sync') {
                const v = body.value;
                if (!v || Object.keys(v).sort().join(',') !== 'people,roomId') throw new NilePlayError('invalid_pvp_request',400);
                const snapshots = await pvp.syncRoom(v.roomId,v.people);
                respond(200,{snapshots,matches:await pvp.roomMatches(v.roomId)});
            }
            else if (body.action === 'pvp-result') {
                const v=body.value;
                if(!v||Object.keys(v).sort().join(',')!=='matchId,reason,roomId,winnerId'||!['win','draw','server'].includes(v.reason))throw new NilePlayError('invalid_pvp_request',400);
                await pvp.adjudicate(v.roomId,v.matchId,v.winnerId,v.reason);respond(200,{ok:true});
            }
            else
                throw new NilePlayError('invalid_play_request', 400);
        }
        catch (e) {
            respond(e instanceof NilePlayError||e instanceof WalletError||e instanceof CryptoError ? e.status : 503, e instanceof CryptoError ? {error:e.message} : { code: e instanceof NilePlayError ? e.code : e instanceof WalletError?e.message:'play_unavailable' });
        }
    });
    server.requestTimeout = 10000;
    server.headersTimeout = 10000;
    server.once('close',()=>clearInterval(sweep));
    return server;
}
