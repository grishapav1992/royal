// Check of the owner's Telegram notices, run by hand:
//   CHAIN_GATEWAY_CONFIG_FILE=<network settings> CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE=<bot token file> node --import tsx scripts/crypto-gateway/telegram-check.ts
// Reads the telegram block of the network settings and the token file with the same code as the payment service and sends one test message
// to that chat. It calls sendMessage only: the bot's webhook and updates belong to another program. Prints ok or what to fix, never the
// token or the chat.
import { readFileSync } from 'node:fs';
import { CHAIN_TELEGRAM_FAULT_TEXT } from '../../src/shared/chainGatewayAdmin';
import { telegramSettings } from '../../server/chain-gateway/config';
import { loadTelegramToken, TelegramFault, TelegramMessenger } from '../../server/chain-gateway/telegram';

const TEXT = 'Шлюз Royal: проверка уведомлений.\n\nСвязь работает. Сюда будут приходить сообщения о событиях платёжного шлюза: выводы на одобрение, остановки, '
  + 'нехватка денег на комиссии. Отвечать на них не нужно, решения принимаются в кабинете, вкладка «Шлюз».';

async function check(env: NodeJS.ProcessEnv): Promise<void> {
  if (env.CHAIN_GATEWAY_TELEGRAM_TOKEN !== undefined) throw new Error('Use CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE.');
  if (!env.CHAIN_GATEWAY_CONFIG_FILE || !env.CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE) throw new Error('Set CHAIN_GATEWAY_CONFIG_FILE and CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE.');
  let file: { telegram?: unknown };
  try { file = JSON.parse(readFileSync(env.CHAIN_GATEWAY_CONFIG_FILE, 'utf8')); } catch { throw new Error('CHAIN_GATEWAY_CONFIG_FILE cannot be read as JSON.'); }
  if (file?.telegram === undefined) throw new Error('The network settings have no telegram block.');
  await new TelegramMessenger(loadTelegramToken(env.CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE), telegramSettings(file.telegram).chatId).send(TEXT);
}

try {
  await check(process.env);
  console.log('Telegram message sent: ok');
} catch (error) {
  // Every text here is fixed: the messenger and the file readers name neither the token nor the path.
  console.error(error instanceof TelegramFault ? `Telegram: ${error.fault}, ${CHAIN_TELEGRAM_FAULT_TEXT[error.fault]}` : (error as Error).message);
  process.exitCode = 1;
}
