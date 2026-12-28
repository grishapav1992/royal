import {temporaryDatabase} from './database-test';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer as createVite} from 'vite';

// Isolated development stand: all accounts, tokens and PostgreSQL data are disposable.
const database=await temporaryDatabase();Object.assign(process.env,database.env,{AUTH_DB_PATH:'pvp_local_accounts'});
const {accounts}=await import('../server/accounts');
const a=await accounts.login('pvp-local-a@example.test','Test-password-42!'),b=await accounts.login('pvp-local-b@example.test','Test-password-42!');
await accounts.select(a.account.id,0,'Anna');await accounts.select(b.account.id,1,'Boris');
// Four more players for checks that need busy tables.
const more=await Promise.all(['c','d','e','f'].map(async(name,i)=>{const {account}=await accounts.login(`pvp-local-${name}@example.test`,'Test-password-42!');await accounts.select(account.id,i,['Vera','Gleb','Dasha','Egor'][i]!);return account.id;}));
for(const id of[a.account.id,b.account.id,...more])await accounts.wallet.operate(id,{id:randomUUID(),kind:'deposit',amount:200});
// The same players with the money of the cashier: scripts/cash-club-seed.ts.
const cash=process.env.PVP_CASH==='1'?await (await import('./cash-club-seed')).seedCash(accounts,[a.account.id,b.account.id,more[0]!]):undefined;
Object.assign(process.env,cash?.env);
// The seed process must release its sweep timer and connections before the real server owns this schema.
await accounts.close();
const dev=process.env.PVP_DEV_CLIENT==='1',webPort=Number(process.env.PVP_WEB_PORT||5191),port=dev?Number(process.env.PVP_API_PORT||2569):webPort;
process.env.ROYAL_DEV_API_URL='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:process.cwd(),stdio:['ignore','inherit','inherit'],env:{...process.env,NILE_PLAY_SOCKET_FILE:'',PORT:String(port)},windowsHide:true});
const vite=dev?await createVite({root:process.cwd(),server:{host:'127.0.0.1',port:webPort,strictPort:true}}):undefined;await vite?.listen();
for(let attempt=0;attempt<100;attempt++){if(await fetch('http://127.0.0.1:'+port+'/healthz').then(r=>r.ok).catch(()=>false))break;await new Promise(resolve=>setTimeout(resolve,100));}
console.log('PvP local stand: http://127.0.0.1:'+webPort+' (synthetic accounts only)');
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;if(server.exitCode===null)await new Promise<void>(resolve=>{server.once('exit',()=>resolve());server.kill();});cash?.stop();await vite?.close();await database.cleanup();process.exit(0);};
process.once('SIGINT',()=>{void stop();});process.once('SIGTERM',()=>{void stop();});
process.stdin.setEncoding('utf8');process.stdin.on('data',value=>{if(String(value).trim()==='stop')void stop();});
