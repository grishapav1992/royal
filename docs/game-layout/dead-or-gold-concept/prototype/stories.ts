import { validFreePicks, type SlotServicesV1, type SlotFreeAction, type SlotRound } from '../../../../templates/slot-primitive/src/index.ts';

// Storyboard data only. The view never searches for matches or evaluates the grid.
export const symbols = [
  'Рыжий Джек', 'Мисс Вайолет', 'Старик Дасти', 'Призрак',
  'Монеты', 'Мешок', 'Слитки', 'Рубин', 'Звезда шерифа', 'Динамит',
  'Золотая пуля', 'Сейф', 'Подковы', 'Алмаз', 'Тузы', 'Открытый сейф'
];
export const stories = {
  idle: { title:'Охота за головами', note:'Совпадут портрет и плакат?', rows:[], extra:[], award:0,
    grid:[[0,5,13,4,8,2],[1,14,9,6,7,3],[3,8,4,10,5,1],[2,7,12,13,11,0]] },
  win: { title:'Меткий выстрел', note:'Мисс Вайолет · Золотая пуля ×2', rows:[1], extra:[], award:6,
    grid:[[3,5,13,4,8,2],[1,6,5,10,4,1],[0,8,4,14,5,3],[2,7,12,13,11,0]] },
  miss: { title:'Погоня', note:'Совпадений нет', rows:[], extra:[], award:0,
    grid:[[1,8,11,14,7,3],[2,5,12,9,8,0],[3,7,6,13,10,1],[0,14,4,12,5,2]] },
  big: { title:'Большой куш', note:'Рыжий Джек · Динамит на три ряда', rows:[2], extra:[1,3], award:80,
    grid:[[1,4,12,8,7,2],[3,5,6,4,5,1],[0,7,9,13,10,0],[2,4,8,6,7,3]] },
  vault: { title:'Последний патрон', note:'Откройте сейф', rows:[], extra:[], award:0,
    grid:[[1,4,11,12,7,0],[2,13,8,4,5,3],[3,11,14,6,7,1],[0,4,8,11,7,2]] }
};
export type Scene = keyof typeof stories;
export const presets = ['10','20','50','100','200','500','1000','2000','5000'];
export const tour: Scene[] = ['win', 'miss', 'big', 'vault'];
// Prearranged frames. Amounts are illustrative labels in units of the displayed stake.
export const frames = [
  {shots:6, total:0, label:''}, {shots:5, total:10, label:'10×'},
  {shots:4, total:25, label:'15×'}, {shots:4, total:25, label:'+1 патрон'},
  {shots:3, total:50, label:'×2'}, {shots:2, total:60, label:'10×'},
  {shots:1, total:80, label:'20×'}, {shots:0, total:160, label:'×2'}
];
export type View = { scene: Scene, opened: number[], purchase: boolean };
export function parse(text: string) {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return;
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2,'0'));
  if (cents >= 10 && cents <= 10000) return String(cents);
}

export function createStoryboard() {
  let round: SlotRound<View> | null = null;
  let next: Scene = 'win', purchase = false, number = 0;
  const changes = new Set<() => void>();
  const notify = () => changes.forEach(update => update());
  function options(): SlotFreeAction[] {
    if (!round || round.state !== 'active') return [];
    const opened = round.view.opened;
    const choices = Array.from({length:12}, (_,value) => ({value, label:'Сейф ' + (value + 1)}))
      .filter(c => !opened.includes(c.value));
    return [{id:'open', label:'Открыть', minPicks:1, maxPicks:1, choices}];
  }
  const state: SlotServicesV1<View> = {
    apiVersion:1,
    stakes:{defaultCents:'10', presetsCents:presets, parse},
    read:() => ({round, status:round?.state === 'active' ? 'continue':'spin', freeActions:options(),
      balanceLabel:'$128.40', error:null}),
    subscribe(update) { changes.add(update); return () => changes.delete(update); },
    async spin(draft) {
      const stakeCents = parse(draft);
      if (!stakeCents || round?.state === 'active') return null;
      round = {id:'sample-' + (++number), revision:1, rulesVersion:1, stakeCents,
        spentCents: String(Number(stakeCents) * (purchase ? 100 : 1)),
        returnedCents: String(Number(stakeCents) * stories[next].award),
        state:next === 'vault' ? 'active':'settled', view:{scene:next, opened:[], purchase}};
      notify();
      return round;
    },
    async playFree(ref, id, picks = []) {
      const action = options()[0];
      if (!round || !action || round.id !== ref.id || ref.revision !== round.revision ||
          id !== action.id || !validFreePicks(action, picks)) return null;
      const opened = round.view.opened.concat(picks);
      const frame = frames[opened.length];
      round = {...round, revision:round.revision + 1,
        state:frame.shots ? 'active':'settled',
        returnedCents:String(frame.total * Number(round.stakeCents)), view:{...round.view, opened}};
      notify();
      return round;
    },
    async recover() { notify(); },
    async refresh() { notify(); }
  };
  return {state, cue(scene:Scene, buy = false) {next = scene; purchase = buy;},
    reset() { round = null; notify(); }};
}
