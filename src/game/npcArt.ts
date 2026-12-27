import type Phaser from 'phaser';
import type { Facing } from '../shared/movement';
import SHEETS from './npcFrames.json';
import { restCanvas } from './phoneTextures';

/**
 * Painted staff and street residents. Each has one sheet of 192 by 192 cells (the mascot 192 by 256),
 * packed by docs/game-layout/npc-redesign from a6api frames. As with the pianist, the middle 128 by 192
 * of a cell has the geometry of a 32 by 48 character frame, so a painted figure stands as tall as the
 * code-drawn one it replaces. Poses painted facing right get a mirrored copy for the left.
 * The code-drawn figure stays until the sheet has loaded.
 */
export type NpcId = keyof typeof SHEETS;
type Sheet = { cell: number[]; columns: number; frames: string[]; mirrored: string[]; chipWidth?: number };
const sheet = (id: NpcId) => SHEETS[id] as Sheet;
export const NPC_IDS = Object.keys(SHEETS) as NpcId[];
/** Sprite scale that gives a painted body the width of a 32-point character frame at the floors' 1.8. */
export const NPC_SCALE = 32 * 1.8 / 128;
/** The code-drawn mascot's chip is 76 points across; the painted one keeps that size. */
export const MASCOT_SCALE = 76 / ((SHEETS.mascot as Sheet).chipWidth ?? 152);
export const npcScale = (id: NpcId) => id === 'mascot' ? MASCOT_SCALE : NPC_SCALE;
export const npcTexture = (id: NpcId) => `npc-painted-${id}-v1`;
const url = (id: NpcId) => `/assets/floor-life/npc/${id}-v1.png`;

type Clip = { frames: (facing: Facing) => string[]; rate: number };
const stride = (a: string, b: string, still: string) => [a, still, b, still];
const plain: Record<string, Clip> = {
  walk: { frames: f => stride(`${f}-stepA`, `${f}-stepB`, `${f}-stand`), rate: 6 },
  idle: { frames: f => [`${f}-stand`], rate: 1 },
  sit: { frames: f => [`${f}-sit`], rate: 1 },
};
/**
 * Carrying staff: the item stays in the hand in every direction of the walk, two steps a stride.
 * Where the item is hidden from behind (the tourist's camera on his chest), the back view keeps the plain steps.
 */
const carry = (who: string, side: [string, string] | null, back = true): Clip => ({
  frames: f => {
    const [a, b] = f === 'left' || f === 'right'
      ? side ? side.map(n => `${who}-${n}`) : [`${who}-carry-right-A`, `${who}-carry-right-B`]
      : f === 'up' && !back ? ['up-stepA', 'up-stepB'] : [`${who}-carry-${f}-A`, `${who}-carry-${f}-B`];
    return [a!, b!];
  },
  rate: 3.4,
});
/** A clip of painted poses; names are the frame ids without the character prefix. */
const poses = (who: string, names: string[], rate = 1): Clip => ({ frames: () => names.map(n => `${who}-${n}`), rate });

const CLIPS: Record<NpcId, Record<string, Clip>> = {
  waiter: {
    walk: carry('waiter', ['tray', 'tray-2']),
    hold: poses('waiter', ['tray']), place: poses('waiter', ['place']), bow: poses('waiter', ['bow']), polish: poses('waiter', ['polish']), yawn: poses('waiter', ['yawn']),
    wipe: poses('waiter', ['wipe-1', 'wipe-2'], 2.4),
  },
  cleaner: {
    walk: carry('cleaner', null),
    mop: poses('cleaner', ['mop', 'mop-2'], 1.8), wring: poses('cleaner', ['wring']), sweat: poses('cleaner', ['sweat']), scold: poses('cleaner', ['scold']),
  },
  janitor: {
    walk: carry('janitor', null),
    shovel: poses('janitor', ['shovel', 'shovel-2'], 1.5), throw: poses('janitor', ['shovel-2', 'throw'], 1.4),
    lean: poses('janitor', ['lean']), warm: poses('janitor', ['warm']),
  },
  gardener: {
    walk: carry('gardener', null),
    water: poses('gardener', ['water', 'water-2'], 1.3), trim: poses('gardener', ['trim-1', 'trim-2'], 2.2),
    wipe: poses('gardener', ['wipe']), parrot: poses('gardener', ['parrot']),
  },
  hostess: {
    greet: poses('hostess', ['greet', 'greet-2'], .8), write: poses('hostess', ['write']), point: poses('hostess', ['point']), phone: poses('hostess', ['phone']),
  },
  sommelier: {
    walk: carry('sommelier', ['tray', 'tray-2']),
    hold: poses('sommelier', ['tray']), pour: poses('sommelier', ['pour']), swirl: poses('sommelier', ['swirl']), nod: poses('sommelier', ['nod']),
  },
  'hall-doorman': {
    greet: poses('hall-doorman', ['greet']), open: poses('hall-doorman', ['open']), watch: poses('hall-doorman', ['watch']), yawn: poses('hall-doorman', ['yawn']),
  },
  dancer: {
    dance: poses('dancer', ['waltz', 'waltz-2'], 1.5), bow: poses('dancer', ['bow']), clap: poses('dancer', ['clap'], 1),
  },
  'dancer-lady': {
    dance: poses('dancer-lady', ['waltz', 'waltz-2'], 1.5), twirl: poses('dancer-lady', ['twirl']), dip: poses('dancer-lady', ['dip']), bow: poses('dancer-lady', ['curtsy']),
  },
  arkady: {
    greet: poses('arkady', ['greet', 'greet-2'], 1.2), brush: poses('arkady', ['brush']), stomp: poses('arkady', ['stomp', 'rub'], .9), rub: poses('arkady', ['rub']),
  },
  gosha: {
    coffee: poses('gosha', ['coffee', 'coffee-2', 'coffee'], .6), smoke: poses('gosha', ['smoke', 'smoke-2'], .4), watch: poses('gosha', ['watch']),
    lean: poses('gosha', ['lean']), phone: poses('gosha', ['phone']), stretch: poses('gosha', ['stretch']),
  },
  lyonya: {
    walk: carry('lyonya', null, false),
    frame: poses('lyonya', ['photo']), shoot: poses('lyonya', ['flash']), review: poses('lyonya', ['review']), laugh: poses('lyonya', ['review', 'laugh'], 1.5),
    selfie: poses('lyonya', ['selfie']), map: poses('lyonya', ['map']),
  },
  judge: {
    whistle: poses('judge', ['whistle']), winner: poses('judge', ['winner']), watch: poses('judge', ['watch']), clock: poses('judge', ['clock']), stop: poses('judge', ['stop']),
  },
  mascot: {
    walk: { frames: () => ['walkA', 'stand', 'walkB', 'stand'], rate: 6 }, idle: { frames: () => ['stand'], rate: 1 },
    wave: { frames: () => ['wave-1', 'wave-2'], rate: 3 }, pose: { frames: () => ['pose'], rate: 1 }, greet: { frames: () => ['greet'], rate: 1 },
    rest: { frames: () => ['rest'], rate: 1 }, dance: { frames: () => ['dance-1', 'dance-2'], rate: 3 }, highfive: { frames: () => ['highfive'], rate: 1 },
  },
};

export const npcHasMode = (id: NpcId, mode: string) => !!(CLIPS[id][mode] ?? plain[mode]);

/** The frame to show: clips run on the given clock, so everyone opening the floor sees the same beat. */
export function npcFrame(id: NpcId, mode: string, facing: Facing, time: number) {
  const clip = CLIPS[id][mode] ?? plain[mode] ?? CLIPS[id].idle ?? plain.idle!;
  const names = clip.frames(facing), picked = names[Math.floor(Math.max(0, time) / 1000 * clip.rate) % names.length]!;
  // A frame missing from the sheet would show the whole atlas; stand instead.
  const name = sheet(id).frames.includes(picked) ? picked : id === 'mascot' ? 'stand' : `${facing}-stand`;
  return facing === 'left' && sheet(id).mirrored.includes(name) ? `${name}~left` : name;
}

/** Every frame name each clip can reach, for checks. */
export function npcClipFrames(id: NpcId) {
  const out = new Map<string, string[]>();
  for (const [mode, clip] of Object.entries({ ...(id === 'mascot' ? {} : plain), ...CLIPS[id] })) for (const f of ['down', 'left', 'right', 'up'] as Facing[]) out.set(`${mode}/${f}`, clip.frames(f));
  return out;
}
export const npcSheetFrames = (id: NpcId) => sheet(id).frames;

export function createNpcTexture(scene: Phaser.Scene, id: NpcId, image: HTMLImageElement | HTMLCanvasElement) {
  const key = npcTexture(id);
  if (scene.textures.exists(key)) return key;
  const { cell: [w, h], columns, frames, mirrored } = sheet(id), rows = Math.ceil(frames.length / columns), extra = Math.ceil(mirrored.length / columns);
  const texture = scene.textures.createCanvas(key, columns * w!, (rows + extra) * h!)!, c = texture.context;
  c.drawImage(image, 0, 0);
  frames.forEach((name, i) => texture.add(name, 0, (i % columns) * w!, Math.floor(i / columns) * h!, w!, h!));
  mirrored.forEach((name, i) => {
    const source = frames.indexOf(name), x = (i % columns) * w!, y = (rows + Math.floor(i / columns)) * h!;
    c.save(); c.translate(x + w!, y); c.scale(-1, 1);
    c.drawImage(image, (source % columns) * w!, Math.floor(source / columns) * h!, w!, h!, 0, 0, w!, h!);
    c.restore();
    texture.add(`${name}~left`, 0, x, y, w!, h!);
  });
  texture.refresh();
  restCanvas(texture);
  return key;
}

const pending = new Map<string, HTMLImageElement>();
/** Loads a sheet without holding the scene back; `ready` runs once the painted atlas exists. */
export function loadNpcTexture(scene: Phaser.Scene, id: NpcId, ready: (key: string) => void) {
  if (scene.textures.exists(npcTexture(id))) { ready(npcTexture(id)); return; }
  let image = pending.get(id);
  if (!image) { image = new Image(); image.decoding = 'async'; image.src = url(id); pending.set(id, image); }
  // A paused or sleeping scene still takes the sheet; only a destroyed one does not.
  const done = () => { if (scene.sys && scene.textures) ready(createNpcTexture(scene, id, image!)); };
  if (image.complete && image.naturalWidth) done(); else image.addEventListener('load', done, { once: true });
}

/** Street residents and the painted figure that replaces each of them. */
export const STREET_NPC = { doorman: 'arkady', janitor: 'janitor', 'taxi-driver': 'gosha', tourist: 'lyonya', mascot: 'mascot' } as const satisfies Record<string, NpcId>;
const STREET_CLIPS: Record<keyof typeof STREET_NPC, Record<string, string>> = {
  doorman: { greet: 'greet', brush: 'brush', stomp: 'stomp', rub: 'rub' },
  // The shovel never leaves his hands: standing still he leans on it.
  janitor: { 'clear-snow': 'shovel', 'tap-shovel': 'throw', rest: 'lean', 'look-around': 'lean', warm: 'warm', idle: 'lean' },
  'taxi-driver': { coffee: 'coffee', smoke: 'smoke', 'check-watch': 'watch', idle: 'lean', phone: 'phone', stretch: 'stretch' },
  tourist: { 'frame-photo': 'frame', 'review-photo': 'review', 'look-around': 'map', selfie: 'selfie' },
  mascot: { wave: 'wave', pose: 'pose', dance: 'dance', rest: 'rest', highfive: 'highfive', greet: 'greet' },
};
/** The painted clip for a street action; the shutter and the laugh fall where the code-drawn camera has them. */
export function streetClip(id: keyof typeof STREET_NPC, action: string, progress: number) {
  if (action === 'walk') return 'walk';
  if (id === 'tourist' && action === 'take-photo') return progress > .42 && progress < .56 ? 'shoot' : 'frame';
  if (id === 'tourist' && action === 'review-photo' && progress > .55) return 'laugh';
  return STREET_CLIPS[id][action] ?? 'idle';
}
