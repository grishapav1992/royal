import { flagToteClient } from '../wallet/FlagToteClient';
import { expansionClient } from '../wallet/ExpansionClient';
import { demoWallet, coins } from '../wallet/WalletClient';
import { gameAudio } from '../game/GameAudio';
import * as i18n from '../i18n/index';
import * as reactions from '../ui/gameReactions';
import * as demoGames from '../game/demoGames';
import { minesClient } from '../wallet/MinesClient';
import { casinoClients } from '../wallet/CasinoClient';
import { nilePlay } from '../wallet/NilePlayClient';
import { usdtWallet } from '../wallet/UsdtClient';
import { cryptoWallet } from '../wallet/CryptoClient';
import { flightClient } from '../wallet/FlightClient';
import Phaser from 'phaser';
import { progression } from '../wallet/ProgressionClient';
import { refreshRiskLimits, riskStakeMaximum } from '../wallet/RiskLimitsClient';
import { watchGames } from '../wallet/GameMoney';
import { GAME_HOST_KEY, type GameHostV1 } from './GameHostContract';
import { API_CREDENTIALS, apiUrl } from '../network/apiBase';

const runtime: GameHostV1 = Object.freeze({ apiVersion: 1, manualStakes: 1, royalStakeLimit: 1, cosmicStakeLimit: 1, caramelStakeLimit: 1, riskStakeMaximum, apiUrl, API_CREDENTIALS, flagToteClient, expansionClient, demoWallet, progression,
 walletCoins: coins, gameAudio, i18n, reactions, demoGames, minesClient, casinoClients,
 nilePlay, usdtWallet, cryptoWallet, flightClient, Phaser });

// Here and not at sign-in: the clients of the games load with the first game, and some of them ask the server for as long as they live.
watchGames(demoWallet, [expansionClient, flightClient, minesClient, casinoClients.demo, flagToteClient]);

/** Modules receive the existing host services, including their pending-operation state. */
export function installGameHost(): GameHostV1 {
 const previous = Object.getOwnPropertyDescriptor(globalThis, GAME_HOST_KEY);
 if (previous && previous.value !== runtime) throw Error('A different game host is already installed');
 if (!previous) Object.defineProperty(globalThis, GAME_HOST_KEY, { value: runtime, writable: false, configurable: false });
 void refreshRiskLimits(true);
 return runtime;
}
