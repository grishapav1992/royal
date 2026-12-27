import {usesGameStakes,validGameStake} from './gameStakes';
import type {RoundPrecision} from './roundPrecision';
import {WILD_NUDGE_GAME,validWildNudgeSettings,type WildNudgeSettings,type WildNudgeView} from './wildNudgeStakes';
import { FLAG_GAME, validFlagSettings, type FlagSettings, type FlagView } from './flagBattle';
import { NEOPOLIS_GAME, validNeopolisSettings, type NeopolisSettings, type NeopolisView } from './neopolis';
import {validCascadeSettings,type TempleCascadeSettings,type TempleCascadeView} from './floodedTempleCascade';
import {TEMPLE_GAME,validTempleSettings,type TempleSettings,type TempleView} from './floodedTemple';
import {FOREST_HEART_GAME,validForestHeartSettings,validForestHeartMove,type ForestHeartSettings,type ForestHeartView} from './forestHeart';
import { CARIBBEAN_GAME, type CaribbeanView } from './caribbeanTreasures';
import { CARIBBEAN_MOVES, validCaribbeanTransportSettings, type CaribbeanTransportSettings } from './caribbeanTransport';
import {DRACONA_GAME,validDraconaSettings,type DraconaSettings,type DraconaView} from './dracona';
import { PENALTY_GAME, validPenaltyRisk, validPenaltySettings, type PenaltyRisk, type PenaltySettings, type PenaltyView } from './crLeo';
import { JACKIE_GAME, validJackieSettings, type JackieSettings, type JackieView } from './jackieChan';
import { t as translateText } from '../i18n/index';
import {validAfterLookChoice,type AfterLookChoice} from './afterglowWardrobe';
import {AFTER_GAME,AFTER_RULES,validAfterSettings,type AfterSettings,type AfterView} from './afterglow';
import {MEME_GAME,MEME_RULES,isNitroFamily} from './memeOverload';
import {NITRO_GAME,NITRO_RULES,validNitroSettings,type NitroSettings,type NitroView} from './nitroRun';
import {CONVOY_GAME,validConvoySettings,type ConvoySettings,type ConvoyView} from './lastConvoy';
import {CARAMEL_GAME,validCaramelSettings,type CaramelSettings,type CaramelView} from './caramelCarnival';
import {isLuelonSlotGame,validLuelonSlotSettings,type LuelonSlotSettings,type LuelonSlotView} from './luelonSlots';
import { VARIANT_GAMES, VARIANT_NAMES, VARIANT_RULES, isVariantGame, validVariantSettings, type VariantSettings, type VariantView } from './casinoVariants';
import { STUDIO_GAMES, STUDIO_INFO, STUDIO_RULES, isStudioGame, validStudioSettings, type StudioSettings, type StudioView } from './studioGames';
import {HEATWAVE_GAME,HEATWAVE_TITLE,HW_MAX_REVISION,HW_MOVE_CONTINUE,HW_MOVE_CREW,HW_MOVE_LEAVE,validHeatwaveSettings,validHeatwaveStake,type HeatwaveSettings} from './heatwaveRound';
import type {HeatwaveView} from './heatwaveTransport';
import {THUNDER_GAME,THUNDER_TITLE,validThunderSettings,validThunderStake,type ThunderSettings} from './thunderHallRound';
import {DEAD_OR_GOLD_GAME,DG_MAX_SHOTS,DG_SHOOT,validDeadOrGoldSettings,validDeadOrGoldStake,type DeadOrGoldSettings} from './deadOrGoldRound';
import type {DeadOrGoldView} from './deadOrGoldTransport';
import type {ThunderView} from './thunderHallTransport';
import {MIRA_BAR_GAME,MIRA_BAR_TITLE,validMiraBarSettings,validMiraBarStake,type MiraBarSettings} from './miraBarRound';
import type {MiraBarView} from './miraBarTransport';
import {DRAGON_PATH_CHOOSE_REWARD, DRAGON_PATH_FREE_SPIN, DRAGON_PATH_GAME, DRAGON_PATH_TITLE, validDragonPathReward, validDragonPathSettings, type DragonPathView} from './dragonPathProtocol';

export const BASE_EXPANSION_GAMES = ['github-diamonds','github-crash','github-three-card','github-caribbean','github-let-it-ride','github-ultimate','github-war','github-red-dog','github-pai-gow','github-dragon-tiger','github-deuces','github-sic-bo','github-mississippi','github-four-card','github-crazy-four','github-flush','github-holdem-bonus','github-oasis','github-russian','github-caribbean-draw','github-spanish','github-exposure','github-switch','github-free-bet','github-rummy','github-andar-bahar'] as const;
export const EXPANSION_GAMES = [...BASE_EXPANSION_GAMES,...VARIANT_GAMES,...STUDIO_GAMES,PENALTY_GAME,TEMPLE_GAME,FOREST_HEART_GAME,CARIBBEAN_GAME,FLAG_GAME,JACKIE_GAME,WILD_NUDGE_GAME,DRAGON_PATH_GAME,HEATWAVE_GAME,MIRA_BAR_GAME,THUNDER_GAME,DEAD_OR_GOLD_GAME] as const;
export type ExpansionGameId = typeof EXPANSION_GAMES[number];
export const EXPANSION_NAMES: Record<ExpansionGameId,string> = {
  [DRAGON_PATH_GAME]:translateText(DRAGON_PATH_TITLE),
  [HEATWAVE_GAME]:HEATWAVE_TITLE,
  [MIRA_BAR_GAME]:MIRA_BAR_TITLE,
  [THUNDER_GAME]:THUNDER_TITLE,
  [DEAD_OR_GOLD_GAME]:'DEAD OR GOLD',
  [WILD_NUDGE_GAME]:translateText('Галактический реактор'),
  [JACKIE_GAME]:translateText('Гонконгский воин'),
  [FLAG_GAME]:translateText('Флажочки'),
  [FOREST_HEART_GAME]:translateText('Сердце леса'),
  [CARIBBEAN_GAME]:'Карибские сокровища',
  [TEMPLE_GAME]:translateText('Затопленный храм'),
  [PENALTY_GAME]:'CR vs. Leo',
  ...Object.fromEntries(STUDIO_GAMES.map(id=>[id,STUDIO_INFO[id].name])) as Record<typeof STUDIO_GAMES[number],string>,
  ...VARIANT_NAMES,
  'github-diamonds':'Diamonds','github-crash':'Crash','github-three-card':translateText('Трёхкарточный покер'),'github-caribbean':translateText('Карибский покер'),
  'github-let-it-ride':translateText('Три ставки'),'github-ultimate':translateText('Казино Холдем'),'github-war':translateText('Карточная война'),'github-red-dog':'Red Dog',
  'github-pai-gow':translateText('Пай Гоу'),'github-dragon-tiger':translateText('Дракон и тигр'),'github-deuces':'Deuces Wild','github-sic-bo':'Sic Bo',
  'github-mississippi':"Mississippi Stud",
  'github-four-card':"Four Card Poker",
  'github-crazy-four':"Crazy 4 Poker",
  'github-flush':"High Card Flush",
  'github-holdem-bonus':"Texas Hold’em Bonus",
  'github-oasis':"Oasis Poker",
  'github-russian':translateText("Русский покер"),
  'github-caribbean-draw':"Caribbean Draw",
  'github-spanish':"Spanish 21",
  'github-exposure':"Double Exposure",
  'github-switch':"Blackjack Switch",
  'github-free-bet':"Free Bet Blackjack",
  'github-rummy':"Three Card Rummy",
  'github-andar-bahar':"Andar Bahar",
};
// Casino variants share the same server-owned wallet sessions.
export const EXPANSION_RULES: Record<ExpansionGameId,string> = {
  [MIRA_BAR_GAME]:'Поле 5×3, 243 пути слева направо. Шейкеры открываются одним и тем же символом. Три колокольчика и больше запускают «Смену Миры»: 8, 10 или 12 бесплатных вращений, заказы гостей платят 0,9, 2,2 и 8,8 ставки, на 3, 6 и 8 заказах множитель призов ×2, ×3 и ×5. Покупки бонуса нет. Расчётный RTP 96%.',
  [DEAD_OR_GOLD_GAME]:'Совпадение портрета и плаката собирает полку. Пуля удваивает её добычу, динамит захватывает соседние полки. Три сейфа дают 6 выстрелов. Покупка стоит 100 ставок. Предел раунда 10 000 ставок.',
  [THUNDER_GAME]:'Поле 6×5, платят 8 и больше одинаковых символов в любом месте, выигрыш запускает каскад. Руны-множители до ×500 умножают выигрыш спина. 4 Иггдрасиля дают 15 бесплатных спинов с растущим множителем. Предел 5000 ставок.',
  [HEATWAVE_GAME]:'Поле 5×3, 20 линий. Три телефона с наводкой запускают ограбление: банда из двух на выбор, три объекта, мешки с добычей и розыск до пяти звёзд. После дела можно уйти или сделать честный заход на следующую ступень. Покупка наводки и банка по отдельной цене. RTP 96% в каждом режиме и для каждой банды.',
  [DRAGON_PATH_GAME]:'Поле 5×5, десять линий и вертикали. Три свитка открывают одно бесплатное вращение ×3. Выбор награды не влияет на выплату.',
  [WILD_NUDGE_GAME]:'5×3, 20 линий. Доводка WILD ×2/×3; три SCATTER запускают 8 бесплатных вращений с WILD ×3/×5. Прибавки WILD складываются. RTP 96,1372%.',
  [TEMPLE_GAME]:'20 комнат. Выплачиваются только доступные сундуки, каждый один раз. Рычаг открывает решётку. Доступная реликвия даёт экспедицию на шесть переходов с одной верёвкой. Продолжение бесплатно, награды сохраняются. Расчётный RTP 96% при оптимальном маршруте, от 90% до 96% с учётом решений игрока.',
  [JACKIE_GAME]:'Одна ставка на пять боёв. Один, два или три противника: шанс победы над всей группой 75%, 60% или 45%. После победы забери выплату или продолжи бесплатно. Пятая победа выплачивается автоматически. Поражение теряет ставку и незабранный выигрыш. Возврат 99% до округления. Костюмы открываются за сумму завершённых ставок и не меняют шансы.',
  [FOREST_HEART_GAME]:translateText('Поле 5×5, один источник и три цветка. Цветок оплачивается один раз за вращение. Руна разрешает один поворот корня или пропуск без новой ставки. Бонус содержит четыре бесплатных импульса с закреплением крайних корней. Одна начальная ставка и одно итоговое начисление.'),
    [FLAG_GAME]:translateText('12, 24 или 48 стран с равными шансами. Последний флаг побеждает. Выплаты 11,52×, 23,04× или 46,08× включают ставку. RTP 96%. Без дополнительных ставок и бонусов.'),
  [CARIBBEAN_GAME]:'6×4 · Гигантские символы · 1/5/10/20 линий · Две бесплатные серии',
  [PENALTY_GAME]:'Одна ставка на серию до пяти ударов. После гола можно забрать выплату или продолжить. Промах теряет всю незабранную выплату. Пятый гол оплачивается автоматически. Пенальти: 75% гола. Ближний штрафной: 60%. Дальний штрафной: 45%. Тип выбирается перед каждым ударом. CR и Leo имеют одинаковую математику. Расчётный возврат 99% до округления.',
  ...STUDIO_RULES,
  [MEME_GAME]:MEME_RULES,[AFTER_GAME]:AFTER_RULES,[NITRO_GAME]:NITRO_RULES,
  ...VARIANT_RULES,
  'studio-caramel-carnival':translateText('Поле 6×5. Восемь одинаковых конфет в любом месте дают выплату и каскад, до 20 каскадов. Волчки повышают энергию перед выплатой до ×50. Четыре билета на конечном поле открывают 10 бесплатных вращений; в фестивале три билета добавляют три, максимум 30. Покупка стоит 35 ставок, предел выплаты 5000 ставок. Одна ставка и одна итоговая выплата.'),
  'github-diamonds':translateText('Пять самоцветов. Три, четыре или пять одинаковых дают выплату до 30×. Исходная таблица Rush: возврат 77,62%.'),
  'github-crash':translateText('Множитель растёт после отсчёта. Забери выплату до остановки. Достижение 100× выплачивается автоматически. Время определяет сервер; закрытие окна сохраняет полёт.'),
  'github-three-card':translateText('Ante и необязательная Pair Plus. Играть стоит ещё одну Ante; пас теряет Ante, но выигрыш Pair Plus выплачивается. Дилеру нужна дама или выше.'),
  'github-caribbean':translateText('Пять карт игроку, одна карта дилера открыта. Играть стоит две Ante. Дилеру нужна пара или туз с королём. Дополнительный Jackpot выключен.'),
  'github-let-it-ride':translateText('Три равные ставки. На каждом из двух ходов верни одну ставку или оставь её. Выплата по итоговым пяти картам: пара десяток или выше, до 1001× за каждую оставшуюся ставку.'),
  'github-ultimate':translateText('Начало стоит Ante + Blind. До флопа можно поставить Play 3×/4× Ante, на флопе 2×, на ривере 1× или пас. Необязательная Trips оценивается отдельно.'),
  'github-war':translateText('Сравниваются карты, туз старший. При ничьей забери половину Ante или поставь ещё одну Ante на войну. Победа и повторная ничья на войне возвращают 3× Ante.'),
  'github-red-dog':translateText('После двух карт выбери повышение на одну Ante или продолжение. Третья карта должна попасть строго между ними. Разрыв 1/2/3/4+ даёт прибыль 5/4/2/1 ставок. Особые пары и соседние ранги рассчитываются сразу.'),
  'github-pai-gow':translateText('Из семи карт отложи две в младшую руку, пять остаются в старшей. Старшая должна быть сильнее. Победа обеих рук даёт выплату 1,95× с комиссией 5%; разделённый результат возвращает ставку.'),
  'github-dragon-tiger':translateText('Одна колода, туз младший. Ставка на старшую карту получает 2×, ничья возвращает половину ставки. Отдельная ставка на ничью выключена.'),
  'github-deuces':translateText('Все двойки заменяют любую карту. Выбери удерживаемые карты и замени остальные. Исходная Full Pay: около 100,76% при оптимальной стратегии; доступна только на демомонеты.'),
  'github-sic-bo':translateText('Три кости. Малое: сумма 4-10, большое: 11-17. Любой триплет проигрывает обе ставки. Выплата 2×, точный возврат 97,22%.'),
  'github-mississippi':translateText("Две карты игрока и три общие карты. На каждом из трёх этапов добавь 1-3 Ante или сбрось. Пара 6-10 возвращает ставки, валеты и выше дают выигрыш; роял-флеш платит 501× от всех оставленных ставок."),
  'github-four-card':translateText("Из пяти карт выбирается лучшая комбинация четырёх; дилер выбирает из шести. Одна карта дилера открыта. Play стоит 1-3 Ante. Бонус Ante за каре, стрит-флеш и тройку рассчитывается автоматически. Aces Up выключен."),
  'github-crazy-four':translateText("Начало: Ante + Super Bonus. Play стоит одну Ante; с парой тузов или выше доступно 2-3 Ante. Дилеру нужен король или выше. Выплата обязательной Super Bonus зависит от комбинации. Queens Up выключен."),
  'github-flush':translateText("Семь карт. Сравнивается самая длинная группа одной масти, затем старшинство карт. Raise 1× Ante, с пятью картами одной масти 2×, с шестью или семью 3×. Дополнительные ставки выключены."),
  'github-holdem-bonus':translateText("Две карты игроку и пять общих. Play до флопа стоит 2 Ante; после флопа и тёрна можно добавить одну Ante или сделать чек. Победа возвращает Play и повышения по 2×. Ante возвращается по 2× при выигравшем стрите или выше, при более слабой победе возвращается сама Ante. Ничья возвращает все ставки, поражение теряет их. Отдельная бонусная ставка выключена."),
  'github-oasis':translateText("Пять карт, одна карта дилера открыта. Выбери до пяти карт для обмена: каждая стоит одну Ante, либо оставь руку. Затем Play за 2 Ante или пас. Jackpot выключен."),
  'github-russian':translateText("Пять карт. Обмен стоит одну Ante за каждую карту; можно вместо обмена купить шестую за одну Ante и отбросить одну. Play стоит 2 Ante. Если дилер не квалифицировался, можно оплатить обмен его старшей карты за одну Ante. Исходная версия оценивает одну лучшую комбинацию."),
  'github-caribbean-draw':translateText("Карибский покер с обменом: до двух карт за одну общую Ante, либо без обмена. Затем Play стоит 2 Ante или пас. Jackpot выключен."),
  'github-spanish':translateText("Колода без десяток, картинки стоят 10. Игрок с 21 выигрывает, обычный блэкджек платит 3:2. Есть бонусы за 21 из нескольких карт, удвоение, разделение пар и страховка. Дополнительные ставки выключены."),
  'github-exposure':translateText("Обе карты дилера открыты. При обычной ничьей выигрывает дилер; блэкджек платит 1:1. Доступны добор, остановка, разрешённые удвоения и разделения. Страховка и дополнительные ставки выключены."),
  'github-switch':translateText("Две равные начальные ставки. Можно обменять вторые карты между руками; затем сыграть каждую руку отдельно. Блэкджек платит 1:1, 22 у дилера возвращает обычные ставки. Удвоение оплачивается отдельно."),
  'github-free-bet':translateText("Одна начальная ставка. Бесплатное удвоение на жёстких 9, 10 или 11; бесплатное разделение пар, кроме карт стоимостью 10. Блэкджек платит 3:2, 22 у дилера возвращает ставки. Бесплатные действия не списывают демомонеты."),
  'github-rummy':translateText("Три карты, меньше очков лучше. Туз даёт 1, картинки 10; остальные карты по номиналу. Тройка одного ранга или три последовательные карты одной масти дают 0, включая A-2-3 и Q-K-A; остальные руки считаются суммой, пары её не уменьшают. Дилеру нужен счёт не выше 20. Play стоит одну Ante: победа возвращает Ante и Play по 2×, ничья возвращает ставки; при отсутствии квалификации дилера Ante возвращается по 2×, Play возвращается. После Play добавляется бонус Ante: за 0 очков 9×, за 1-5 очков 3×; за 6 и более бонуса нет. Отдельный Low Bonus выключен."),
  'github-andar-bahar':translateText("После сохранения ставки открывается карта-ориентир. Выбери Andar или Bahar; карты раскладываются до совпадения ранга. Первая колонка получает 1,9× ставки, вторая 2×. Повторного списания при выборе стороны нет. Дополнительные ставки выключены."),
};
export const isExpansionGame = (value:unknown): value is ExpansionGameId => (EXPANSION_GAMES as readonly unknown[]).includes(value);
export const REVISED_CARD_GAMES = ['github-free-bet','github-crazy-four','github-pai-gow','github-holdem-bonus','github-rummy'] as const;
export const expansionRulesVersion = (game:ExpansionGameId):1|2|3|4 => game===CARIBBEAN_GAME||game===MIRA_BAR_GAME?2:game===NEOPOLIS_GAME?4:game===DRACONA_GAME?3:game===FLAG_GAME||game===AFTER_GAME||isNitroFamily(game)||game===CONVOY_GAME||game===CARAMEL_GAME||isLuelonSlotGame(game)||(REVISED_CARD_GAMES as readonly string[]).includes(game)?2:1;
export const validExpansionRulesVersion = (game:ExpansionGameId,version:unknown):version is 1|2|3|4 => version===1||version===2&&(game===WILD_NUDGE_GAME||game===TEMPLE_GAME||expansionRulesVersion(game)>=2)||version===3&&(game===NEOPOLIS_GAME||game===DRACONA_GAME)||version===4&&game===NEOPOLIS_GAME;
export const LEGACY_CARD_RULES:Partial<Record<ExpansionGameId,string>> = {
  'github-free-bet':translateText('Одна начальная ставка. Бесплатное удвоение на жёстких 9, 10 или 11; бесплатное разделение пар, кроме карт стоимостью 10. Блэкджек платит 3:2, 22 у дилера возвращает ставки. Бесплатные действия не списывают демомонеты.'),
  'github-crazy-four':translateText('Начало: Ante + Super Bonus. Play стоит одну Ante; с парой тузов или выше доступно 2-3 Ante. Дилеру нужен король или выше. Выплата обязательной Super Bonus зависит от комбинации. Queens Up выключен.'),
  'github-pai-gow':translateText('Из семи карт отложи две в младшую руку, пять остаются в старшей. Старшая должна быть сильнее. Победа обеих рук даёт выплату 1,95× с комиссией 5%; разделённый результат возвращает ставку.'),
  'github-holdem-bonus':translateText('Две карты игроку и пять общих. Play стоит 2 Ante, далее Raise по одной Ante или Check. Прежняя таблица добавляет Ante bonus за стрит и выше независимо от победы. Бонусная ставка на первые карты выключена.'),
  'github-rummy':translateText('Три карты. Три одинаковые карты или три последовательные одной масти дают 0 очков; остальные суммируются (туз 1, картинки 10). Пары не уменьшают сумму. Дилеру нужен счёт не выше 20. Play стоит одну Ante. Прежний Ante bonus: 0 очков +9 Ante, 1-5 +3, 6-10 +1. Low Bonus выключен.'),
};
export type ExpansionAction =
  | {id:string;gameId:ExpansionGameId;action:'start';stakeUnits:string;stakePolicyVersion?:1;appearance?:AfterLookChoice;settings:({side?:boolean;bet?:'dragon'|'tiger'|'small'|'big'} | WildNudgeSettings | CaribbeanTransportSettings | ForestHeartSettings | FlagSettings | JackieSettings | TempleSettings | TempleCascadeSettings | VariantSettings | StudioSettings | LuelonSlotSettings | CaramelSettings | ConvoySettings | NeopolisSettings | DraconaSettings | AfterSettings | NitroSettings | PenaltySettings | HeatwaveSettings | MiraBarSettings | ThunderSettings | DeadOrGoldSettings)}
  | {id:string;gameId:ExpansionGameId;action:'move';sessionId:string;move:string;picks?:number[];revision?:number;penaltyRisk?:PenaltyRisk};
export type ExpansionView = {miraBar?:MiraBarView;thunderHall?:ThunderView;deadOrGold?:DeadOrGoldView;heatwave?:HeatwaveView;dragonPath?:DragonPathView;wildNudge?:WildNudgeView;jackie?:JackieView;flags?:FlagView;forestHeart?:ForestHeartView;templeCascade?:TempleCascadeView;temple?:TempleView;caribbean?:CaribbeanView;neopolis?:NeopolisView;dracona?:DraconaView;penalty?:PenaltyView;afterglow?:AfterView;nitro?:NitroView;convoy?:ConvoyView;caramel?:CaramelView;luelon?:LuelonSlotView;studio?:StudioView;variant?:VariantView;player:string[];dealer:string[];community:string[];actions:{move:string;label:string;cost:number;perPick?:number;minPicks?:number;maxPicks?:number}[];hands?:{cards:string[];score:number;label:string;active:boolean}[];phase:number;ended:boolean;message:string;hint?:number[]};
export type ExpansionSession = {id:string;gameId:ExpansionGameId;rulesVersion:1|2|3|4;state:'active'|'settled';stakeUnits:string;spentUnits:string;returnedUnits:string;view:ExpansionView;precision?:RoundPrecision;startedAt?:number;serverNow?:number;multiplier?:number;crashAt?:number;dice?:number[];gems?:string[]};
const uuid=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
export function validExpansionAction(value:unknown):value is ExpansionAction {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const r=value as ExpansionAction;if(r.action==='start'&&r.stakePolicyVersion!==undefined){if(r.stakePolicyVersion!==1||!usesGameStakes(r.gameId))return false;const {stakePolicyVersion,...legacy}=r;return validExpansionAction(legacy);}
  if(!uuid(r.id)||!isExpansionGame(r.gameId))return false;
  if(r.action==='start'){
    if(Object.keys(r).sort().join(',')!==(r.gameId===AFTER_GAME&&r.appearance!==undefined?'action,appearance,gameId,id,settings,stakeUnits':'action,gameId,id,settings,stakeUnits')||typeof r.stakeUnits!=='string'||!/^[1-9][0-9]{0,10}$/.test(r.stakeUnits)||!r.settings||typeof r.settings!=='object'||Array.isArray(r.settings))return false;
    if(r.gameId===MIRA_BAR_GAME)return validMiraBarSettings(r.settings)&&validMiraBarStake(r.stakeUnits);
    if(r.gameId===DEAD_OR_GOLD_GAME)return validDeadOrGoldSettings(r.settings)&&validDeadOrGoldStake(r.stakeUnits);
    if(r.gameId===THUNDER_GAME)return validThunderSettings(r.settings)&&validThunderStake(r.stakeUnits);
    if(r.gameId===HEATWAVE_GAME)return validHeatwaveSettings(r.settings)&&validHeatwaveStake(r.stakeUnits);
    if(r.gameId===DRAGON_PATH_GAME)return validDragonPathSettings(r.settings)&&validGameStake(r.stakeUnits);
    if(r.gameId===WILD_NUDGE_GAME)return validWildNudgeSettings(r.settings);
    if(r.gameId===FLAG_GAME)return validFlagSettings(r.settings);
    if(r.gameId===TEMPLE_GAME)return validTempleSettings(r.settings)||validCascadeSettings(r.settings);
    if(r.gameId===FOREST_HEART_GAME)return validForestHeartSettings(r.settings);
    if(r.gameId===CARIBBEAN_GAME)return validCaribbeanTransportSettings(r.settings);
    if(r.gameId===JACKIE_GAME)return validJackieSettings(r.settings);
    if(r.gameId===PENALTY_GAME)return validPenaltySettings(r.settings);
    if(r.gameId===NEOPOLIS_GAME)return validNeopolisSettings(r.settings);
    if(r.gameId===DRACONA_GAME)return validDraconaSettings(r.settings);
    if(r.gameId===AFTER_GAME)return validAfterSettings(r.settings)&&(r.appearance===undefined||validAfterLookChoice(r.appearance));
    if(isNitroFamily(r.gameId))return validNitroSettings(r.settings);
    if(r.gameId===CONVOY_GAME)return validConvoySettings(r.settings);
    if(r.gameId===CARAMEL_GAME&&validCaramelSettings(r.settings))return true;
    if(isLuelonSlotGame(r.gameId)&&validLuelonSlotSettings(r.gameId,r.settings))return true;
    if(isStudioGame(r.gameId))return validStudioSettings(r.gameId,r.settings);
    if(isVariantGame(r.gameId))return validVariantSettings(r.gameId,r.settings);
    const keys=Object.keys(r.settings).join(',');
    const options=r.settings as {side?:boolean;bet?:string};
    if(['github-three-card','github-ultimate'].includes(r.gameId))return keys===''||keys==='side'&&typeof options.side==='boolean';
    if(r.gameId==='github-dragon-tiger')return keys==='bet'&&['dragon','tiger'].includes(options.bet??'');
    if(r.gameId==='github-sic-bo')return keys==='bet'&&['small','big'].includes(options.bet??'');
    return keys==='';
  }
  // «Бар Миры» settles the whole round in its start: it has no moves.
  if(r.gameId===MIRA_BAR_GAME)return false;
  // The whole Thunder Hall round settles at its start: no move exists.
  if(r.gameId===THUNDER_GAME)return false;
  if(r.gameId===DEAD_OR_GOLD_GAME){
    return r.action==='move'&&uuid(r.sessionId)&&r.move===DG_SHOOT&&Number.isSafeInteger(r.revision)
      &&Number(r.revision)>=1&&Number(r.revision)<=DG_MAX_SHOTS&&Object.keys(r).sort().join(',')==='action,gameId,id,move,picks,revision,sessionId'
      &&Array.isArray(r.picks)&&r.picks.length===1&&Number.isSafeInteger(r.picks[0])&&r.picks[0]>=0&&r.picks[0]<12;
  }
  if(r.gameId===HEATWAVE_GAME){
    if(r.action!=='move'||!uuid(r.sessionId)||!Number.isSafeInteger(r.revision)||Number(r.revision)<1||Number(r.revision)>HW_MAX_REVISION)return false;
    const keys=Object.keys(r).sort().join(',');
    if(r.move===HW_MOVE_CREW)return keys==='action,gameId,id,move,picks,revision,sessionId'&&Array.isArray(r.picks)&&r.picks.length===1&&Number.isSafeInteger(r.picks[0])&&r.picks[0]>=0&&r.picks[0]<=5;
    return (r.move===HW_MOVE_LEAVE||r.move===HW_MOVE_CONTINUE)&&keys==='action,gameId,id,move,revision,sessionId';
  }
  if(r.gameId===DRAGON_PATH_GAME){
    if(r.action!=='move'||!uuid(r.sessionId))return false;
    const keys=Object.keys(r).sort().join(',');
    return r.move===DRAGON_PATH_FREE_SPIN
      ? r.revision===1&&keys==='action,gameId,id,move,revision,sessionId'
      : r.move===DRAGON_PATH_CHOOSE_REWARD&&r.revision===2&&keys==='action,gameId,id,move,picks,revision,sessionId'
        &&Array.isArray(r.picks)&&r.picks.length===1&&validDragonPathReward(r.picks[0]);
  }
  if(r.gameId===WILD_NUDGE_GAME)return r.action==='move'&&uuid(r.sessionId)&&r.move==='wild-nudge-spin'&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=8&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===FLAG_GAME)return false;
  if(r.gameId===FOREST_HEART_GAME)return r.action==='move'&&uuid(r.sessionId)&&validForestHeartMove(r.move)&&
    Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=5&&
    Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===CARIBBEAN_GAME)return r.action==='move'&&uuid(r.sessionId)
    &&(CARIBBEAN_MOVES as readonly string[]).includes(r.move)&&Number.isSafeInteger(r.revision)
    &&Number(r.revision)>=1&&Number(r.revision)<=15
    &&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.action!=='move'||!uuid(r.sessionId)||typeof r.move!=='string'||!['jackie-fight','temple-cascade','temple-step','temple-rope','temple-finish','neopolis-spin','dracona-spin','penalty-kick','afterglow-spin','nitro-spin','convoy-spin','caramel-spin','luelon-spin','studio-spin','studio-advance','roll','red','black','unlock','reveal','play','fold','pull','ride','play1','play2','play3','play4','check','war','surrender','raise','stay','set','auto','hold','cashout','exchange','draw','discard','buy-sixth','force','decline','hit','stand','double','split','insurance','no-insurance','switch','keep','free-double','free-split','andar','bahar'].includes(r.move))return false;
  if(r.gameId===TEMPLE_GAME){
    if(r.move==='temple-cascade')return Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
    if(!Number.isSafeInteger(r.revision)||Number(r.revision)<1||Number(r.revision)>6)return false;
    return r.move==='temple-finish'?r.picks===undefined&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId':
      ['temple-step','temple-rope'].includes(r.move)&&Array.isArray(r.picks)&&r.picks.length===1&&Number.isInteger(r.picks[0])&&r.picks[0]>=0&&r.picks[0]<20&&Object.keys(r).sort().join(',')==='action,gameId,id,move,picks,revision,sessionId';
  }
  if(r.gameId===JACKIE_GAME)return ['jackie-fight','cashout'].includes(r.move)&&Number.isInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=4&&(r.penaltyRisk===undefined||r.move==='jackie-fight'&&validPenaltyRisk(r.penaltyRisk))&&Object.keys(r).sort().join(',')===(r.penaltyRisk===undefined?'action,gameId,id,move,revision,sessionId':'action,gameId,id,move,penaltyRisk,revision,sessionId');
  if(r.gameId===PENALTY_GAME)return ['penalty-kick','cashout'].includes(r.move)&&Number.isInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=4&&(r.penaltyRisk===undefined||r.move==='penalty-kick'&&validPenaltyRisk(r.penaltyRisk))&&Object.keys(r).sort().join(',')===(r.penaltyRisk===undefined?'action,gameId,id,move,revision,sessionId':'action,gameId,id,move,penaltyRisk,revision,sessionId');
  if(r.penaltyRisk!==undefined)return false;
  if(r.gameId===NEOPOLIS_GAME)return r.move==='neopolis-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=45&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===DRACONA_GAME)return r.move==='dracona-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=21&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===AFTER_GAME)return r.move==='afterglow-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=21&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(isNitroFamily(r.gameId))return r.move==='nitro-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=21&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===CONVOY_GAME)return r.move==='convoy-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&Number(r.revision)>=1&&Number(r.revision)<=21&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(r.gameId===CARAMEL_GAME&&r.revision!==undefined)return r.move==='caramel-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&r.revision>=0&&r.revision<=31&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(isLuelonSlotGame(r.gameId)&&r.revision!==undefined)return r.move==='luelon-spin'&&r.picks===undefined&&Number.isSafeInteger(r.revision)&&r.revision>=0&&r.revision<=257&&Object.keys(r).sort().join(',')==='action,gameId,id,move,revision,sessionId';
  if(isStudioGame(r.gameId)){
    const kind=STUDIO_INFO[r.gameId].kind;
    if(kind==='slot'){if(r.move!=='studio-spin'||r.picks!==undefined)return false;}
    else if(kind==='crash'||kind==='flight'){if(!['studio-advance','cashout'].includes(r.move)||r.picks!==undefined)return false;}
    else if(kind==='mines'){if(!['reveal','cashout'].includes(r.move)||r.move==='reveal'&&(!Array.isArray(r.picks)||r.picks.length!==1||!Number.isInteger(r.picks[0])||r.picks[0]<0||r.picks[0]>15)||r.move==='cashout'&&r.picks!==undefined)return false;}
    else return false;
    return Object.keys(r).sort().join(',')===(r.picks===undefined?'action,gameId,id,move,sessionId':'action,gameId,id,move,picks,sessionId');
  }
  if(isVariantGame(r.gameId)){
    if(r.gameId==='variant-mines'){
      if(!['reveal','cashout'].includes(r.move))return false;
      if(r.move==='reveal'&&(!Array.isArray(r.picks)||r.picks.length!==1||!Number.isInteger(r.picks[0])||r.picks[0]<0||r.picks[0]>15))return false;
      if(r.move==='cashout'&&r.picks!==undefined)return false;
    }else if(r.gameId==='variant-color'){
      if(!['red','black','cashout'].includes(r.move)||r.picks!==undefined)return false;
    }else if(r.gameId==='variant-keys'){
      if(!['unlock','cashout'].includes(r.move))return false;
      if(r.move==='unlock'&&(!Array.isArray(r.picks)||r.picks.length!==2||new Set(r.picks).size!==2||r.picks.some(n=>!Number.isInteger(n)||n<0||n>3)))return false;
      if(r.move==='cashout'&&r.picks!==undefined)return false;
    }else if(r.gameId==='variant-double-mines'){
      if(!['reveal','cashout'].includes(r.move))return false;
      if(r.move==='reveal'&&(!Array.isArray(r.picks)||r.picks.length!==2||new Set(r.picks).size!==2||r.picks.some(n=>!Number.isInteger(n)||n<0||n>15)))return false;
      if(r.move==='cashout'&&r.picks!==undefined)return false;
    }else if(r.gameId==='variant-dice-streak'){
      if(!['roll','cashout'].includes(r.move))return false;
      if(r.move==='roll'&&(!Array.isArray(r.picks)||r.picks.length!==1||![2,3,4].includes(r.picks[0])))return false;
      if(r.move==='cashout'&&r.picks!==undefined)return false;
    }else return false;
    return Object.keys(r).sort().join(',')===(r.picks===undefined?'action,gameId,id,move,sessionId':'action,gameId,id,move,picks,sessionId');
  }
  if(['temple-cascade','temple-step','temple-rope','temple-finish','neopolis-spin','dracona-spin','penalty-kick','afterglow-spin','nitro-spin','convoy-spin','caramel-spin','luelon-spin','studio-spin','studio-advance','roll','reveal','red','black','unlock'].includes(r.move))return false;
  if(r.picks!==undefined&&(!Array.isArray(r.picks)||r.picks.length>5||new Set(r.picks).size!==r.picks.length||r.picks.some(n=>!Number.isInteger(n)||n<0||n>6)))return false;
  return Object.keys(r).sort().join(',')===(r.picks===undefined?'action,gameId,id,move,sessionId':'action,gameId,id,move,picks,sessionId')&&(['set','hold','exchange','draw','discard'].includes(r.move)||r.picks===undefined);
}
