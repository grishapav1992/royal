// Night Fight arena: the club rooftop, both fighters drawn from joints, the phone camera and hit effects.
// Everything is drawn in server world units (720 x 400, floor at y 362). Only presentation lives here.

type Point = [number, number];
const JOINTS = ['hip', 'chest', 'head', 'shB', 'elB', 'fiB', 'shF', 'elF', 'fiF', 'hipB', 'knB', 'ftB', 'hipF', 'knF', 'ftF'] as const;
type Joint = typeof JOINTS[number];
type Pose = Record<Joint, Point>;
export type PoseName = 'stance' | 'walk' | 'jump' | 'punch' | 'kick' | 'hurt' | 'block' | 'win' | 'ko';

const POSES: Record<Exclude<PoseName, 'walk'>, Pose> = {
 stance: {hip:[0,-98],chest:[4,-166],head:[8,-188],shB:[-8,-160],elB:[12,-134],fiB:[30,-152],shF:[16,-160],elF:[38,-138],fiF:[54,-160],hipB:[-6,-98],knB:[-26,-52],ftB:[-42,-4],hipF:[8,-98],knF:[28,-54],ftF:[36,-4]},
 jump: {hip:[0,-112],chest:[6,-178],head:[10,-200],shB:[-6,-172],elB:[14,-152],fiB:[30,-168],shF:[18,-172],elF:[40,-154],fiF:[56,-172],hipB:[-6,-112],knB:[12,-82],ftB:[-16,-54],hipF:[8,-112],knF:[36,-94],ftF:[22,-62]},
 punch: {hip:[4,-98],chest:[16,-164],head:[24,-186],shB:[4,-158],elB:[20,-132],fiB:[36,-150],shF:[28,-158],elF:[60,-162],fiF:[94,-164],hipB:[-2,-98],knB:[-30,-54],ftB:[-52,-4],hipF:[10,-98],knF:[34,-52],ftF:[46,-4]},
 kick: {hip:[-4,-102],chest:[-16,-168],head:[-20,-190],shB:[-24,-164],elB:[-40,-140],fiB:[-32,-120],shF:[-6,-164],elF:[14,-144],fiF:[28,-162],hipB:[-8,-100],knB:[-10,-52],ftB:[-14,-4],hipF:[4,-104],knF:[46,-124],ftF:[98,-140]},
 hurt: {hip:[-6,-96],chest:[-24,-160],head:[-34,-181],shB:[-32,-156],elB:[-52,-134],fiB:[-62,-152],shF:[-16,-156],elF:[2,-130],fiF:[10,-110],hipB:[-10,-96],knB:[-36,-54],ftB:[-54,-4],hipF:[-2,-96],knF:[18,-52],ftF:[26,-4]},
 block: {hip:[-2,-94],chest:[0,-162],head:[3,-184],shB:[-10,-158],elB:[16,-148],fiB:[20,-184],shF:[14,-158],elF:[36,-150],fiF:[34,-186],hipB:[-8,-94],knB:[-30,-50],ftB:[-46,-4],hipF:[6,-94],knF:[28,-50],ftF:[36,-4]},
 win: {hip:[0,-98],chest:[2,-168],head:[4,-190],shB:[-10,-162],elB:[-26,-136],fiB:[-12,-112],shF:[14,-162],elF:[26,-198],fiF:[30,-236],hipB:[-6,-98],knB:[-16,-50],ftB:[-24,-4],hipF:[8,-98],knF:[22,-50],ftF:[30,-4]},
 ko: {hip:[-30,-16],chest:[-98,-22],head:[-124,-20],shB:[-92,-24],elB:[-112,-10],fiB:[-134,-6],shF:[-88,-22],elF:[-70,-44],fiF:[-52,-30],hipB:[-34,-14],knB:[4,-34],ftB:[40,-8],hipF:[-26,-16],knF:[12,-12],ftF:[52,-6]},
};

type Kit = {
 top:string; topDark:string; upper:string; upperB:string; trim:string; pants:string; pantsDark:string; skin:string; skinDark:string;
 fist:string; fistB:string; wrap:string; hair:string; band:string|null; pony:string|null; beard:string|null; armband:string|null;
 collar:'v'|'trim'; hip:number; sh:number; arm:number; armU:number; leg:number; legF:number; sleeve:boolean; scale:number; glow:string; glowSoft:string;
};
const KITS: [Kit, Kit] = [
 {top:'#2ea3b6',topDark:'#1b6a79',upper:'#2ea3b6',upperB:'#1b6a79',trim:'#ecd08e',pants:'#1f5a68',pantsDark:'#153f49',skin:'#e4b78f',skinDark:'#bf8c66',fist:'#e4b78f',fistB:'#bf8c66',wrap:'#8fe3f1',hair:'#1c1512',band:'#8fe3f1',pony:null,beard:null,armband:null,collar:'v',hip:14,sh:19,arm:11,armU:15,leg:19,legF:20,sleeve:true,scale:1,glow:'#8fe3f1',glowSoft:'#58d3ea88'},
 {top:'#c9545b',topDark:'#8e2f3b',upper:'#c98f6b',upperB:'#a26c4c',trim:'#f3c46b',pants:'#4a3640',pantsDark:'#2f2128',skin:'#c98f6b',skinDark:'#a26c4c',fist:'#efe6d6',fistB:'#cfc3ae',wrap:'#b9ab94',hair:'#2a1a14',band:null,pony:'#2a1a14',beard:'#2a1a14',armband:'#f3c46b',collar:'trim',hip:16,sh:24,arm:13,armU:14,leg:21,legF:22,sleeve:false,scale:1.06,glow:'#f3a596',glowSoft:'#f08a7c88'},
];

export type FighterInput = {x:number; y:number; action:string; health:number};
type Spark = {x:number; y:number; at:number; block:boolean};
type Float = {x:number; y:number; at:number; text:string; block:boolean};
type Ember = {x:number; y:number; at:number; drift:number};

const GROUND = 362;
// Offscreen fighters never need more pixels than this per world unit; it bounds the blur work on large screens.
const MAX_DENSITY = 2.5;
const FLAMES = [new Path2D('M-22,292 Q-26,268 -10,252 Q-12,266 -2,270 Q-4,248 10,232 Q8,256 18,262 Q22,248 20,240 Q34,262 22,292 Z'), new Path2D('M-12,292 Q-14,276 -4,266 Q-2,276 4,278 Q6,262 14,254 Q14,272 16,292 Z')] as const;
const clamp = (v:number, a:number, b:number) => Math.max(a, Math.min(b, v));
const ease = (rate:number, dt:number) => 1 - Math.exp(-rate * dt);

class Rig {
 joints:Pose = clonePose(POSES.stance);
 x:number; y = 0; pose:PoseName = 'stance'; flash = 0; ready = false;
 constructor(readonly side:0|1) { this.x = side ? 570 : 150; }
}
function clonePose(p:Pose):Pose { const out = {} as Pose; for (const j of JOINTS) out[j] = [p[j][0], p[j][1]]; return out; }

function seeded(seed:number) { let s = seed; return () => { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }
function skyline(r:()=>number, minH:number, maxH:number, minW:number, maxW:number, windowChance:number) {
 const body = new Path2D(), lights = new Path2D();
 body.moveTo(-520, 262);
 for (let x = -520; x < 1240;) {
  const w = minW + r() * (maxW - minW), h = Math.round(minH + r() * (maxH - minH)), x1 = x + w;
  body.lineTo(x, h); body.lineTo(x1, h);
  for (let y = h + 7; y < 254; y += 9) for (let wx = x + 4; wx < x1 - 6; wx += 7) if (r() < windowChance) lights.rect(Math.round(wx), y, 3, 4);
  x = x1;
 }
 body.lineTo(1240, 262); body.closePath();
 return {body, lights};
}

export class Arena {
 private ctx:CanvasRenderingContext2D;
 private rigs:[Rig, Rig] = [new Rig(0), new Rig(1)];
 private offscreen:[HTMLCanvasElement, HTMLCanvasElement] = [document.createElement('canvas'), document.createElement('canvas')];
 private cssW = 720; private cssH = 400; private dpr = 1;
 private view = {x:0, y:0, w:720, h:400}; private viewReady = false;
 private sparks:Spark[] = []; private floats:Float[] = []; private embers:Ember[] = [];
 private shakeUntil = 0; private lastTime = 0; private emberAt = 0;
 private observer:ResizeObserver;
 private far = skyline(seeded(11), 150, 225, 24, 52, .12);
 private near = skyline(seeded(29), 212, 246, 30, 70, .2);
 private floorLines = new Path2D(); private floorRows = new Path2D(); private pillars = new Path2D();
 reduceMotion = false;

 constructor(private canvas:HTMLCanvasElement) {
  this.ctx = canvas.getContext('2d')!;
  for (let b = -1400; b <= 2120; b += 80) { this.floorLines.moveTo(360 + (b - 360) * .51, 302); this.floorLines.lineTo(b, 400); }
  for (const y of [310, 322, 338, 360, 388]) { this.floorRows.moveTo(-520, y); this.floorRows.lineTo(1240, y); }
  for (let x = -460; x < 1240; x += 120) this.pillars.rect(x, 254, 18, 50);
  this.observer = new ResizeObserver(() => this.resize());
  this.observer.observe(canvas);
  this.resize();
 }

 destroy() { this.observer.disconnect(); }

 private resize() {
  const box = this.canvas.getBoundingClientRect();
  this.cssW = Math.max(1, box.width); this.cssH = Math.max(1, box.height);
  this.dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(this.cssW * this.dpr), h = Math.round(this.cssH * this.dpr);
  if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  this.viewReady = false;
 }

 /** A confirmed server hit. Damage of two or less is a blocked attack. */
 hit(target:0|1, damage:number, attackerKick:boolean, now:number) {
  const rig = this.rigs[target], facing = target ? -1 : 1, block = damage <= 2;
  const height = block ? 176 : attackerKick ? 150 : 170;
  this.sparks.push({x: rig.x + facing * 4, y: GROUND - rig.y - height * KITS[target].scale, at: now, block});
  this.floats.push({x: rig.x - facing * 6, y: GROUND - rig.y - 222, at: now, text: '−' + damage, block});
  if (!block) { rig.flash = 1; if (!this.reduceMotion) this.shakeUntil = now + 130; }
 }

 /** Pose for a server action. Before the fight both fighters stand near the edges so the stake card never hides them. */
 frame(now:number, fighters:FighterInput[], phase:string, winnerSide:number) {
  const dt = this.lastTime ? clamp((now - this.lastTime) / 1000, 0, .1) : 0; this.lastTime = now;
  const t = now / 1000;
  // The server lets fighters close to 48 units; the drawn bodies are wider, so spread them apart a little on screen.
  const gap = fighters.length === 2 ? fighters[1].x - fighters[0].x : 999, spread = Math.max(0, 82 - gap) / 2;
  this.rigs.forEach((rig, i) => {
   const f = phase === 'waiting' || !fighters[i] ? {x: i ? 570 : 150, y: 0, action: 'stand', health: 100} : {...fighters[i], x: fighters[i].x + (i ? spread : -spread)};
   let pose:PoseName = ({walking:'walk', jumping:'jump', 'high-punch':'punch', 'high-kick':'kick', blocking:'block', endure:'hurt', fall:'ko'} as Record<string, PoseName>)[f.action] ?? 'stance';
   if ((phase === 'finished' || phase === 'settling') && winnerSide === i && pose !== 'ko') pose = 'win';
   rig.pose = pose;
   const target = this.poseAt(pose, t, i);
   const rate = pose === 'punch' || pose === 'kick' || pose === 'hurt' ? 34 : pose === 'ko' ? 7 : 16;
   const k = rig.ready ? ease(rate, dt) : 1;
   for (const j of JOINTS) { rig.joints[j][0] += (target[j][0] - rig.joints[j][0]) * k; rig.joints[j][1] += (target[j][1] - rig.joints[j][1]) * k; }
   const kx = rig.ready ? ease(phase === 'countdown' ? 6 : 22, dt) : 1;
   rig.x += (f.x - rig.x) * kx; rig.y += (f.y - rig.y) * (rig.ready ? ease(30, dt) : 1);
   rig.flash = Math.max(0, rig.flash - dt * 4);
   rig.ready = true;
  });
  if (phase === 'finished' && winnerSide >= 0 && !this.reduceMotion && now - this.emberAt > 260) {
   this.emberAt = now; const rig = this.rigs[winnerSide];
   this.embers.push({x: rig.x + (Math.random() - .5) * 90, y: GROUND - 60 - Math.random() * 140, at: now, drift: (Math.random() - .5) * 16});
  }
  this.camera(dt);
  this.draw(now, t);
 }

 private poseAt(name:PoseName, t:number, side:number):Pose {
  const base = clonePose(name === 'walk' ? POSES.stance : POSES[name]);
  if (name === 'walk') {
   const phase = t * 9, swing = Math.sin(phase) * 13;
   base.ftB[0] += swing; base.ftF[0] -= swing; base.knB[0] += swing * .5; base.knF[0] -= swing * .5;
   base.ftB[1] -= Math.max(0, Math.cos(phase)) * 9; base.ftF[1] -= Math.max(0, -Math.cos(phase)) * 9;
  }
  if (!this.reduceMotion && (name === 'stance' || name === 'walk' || name === 'block')) {
   const breath = Math.sin(t * 2.6 + side * 1.7) * 1.6;
   for (const j of ['chest', 'head', 'shB', 'elB', 'fiB', 'shF', 'elF', 'fiF'] as const) base[j][1] += breath;
  }
  return base;
 }

 private camera(dt:number) {
  // Zoom in on small or tall arenas (the phone layout gives the arena the full height); the desktop arena keeps 1.8.
  const aspect = this.cssW / this.cssH, narrow = this.cssW < 600 || aspect < 1.3;
  let w:number, h:number, x:number;
  if (narrow) {
   const [a, b] = this.rigs, mid = (a.x + b.x) / 2;
   w = clamp(Math.abs(b.x - a.x) + 270, 350, 720); h = w / aspect;
   if (h > 520) { h = 520; w = h * aspect; }
   x = clamp(mid - w / 2, -30, 750 - w);
  } else if (aspect >= 1.8) { h = 400; w = h * aspect; x = 360 - w / 2; }
  else { w = 720; h = w / aspect; x = 0; }
  const target = {x, y: 400 - h, w, h};
  if (!this.viewReady) { this.view = target; this.viewReady = true; return; }
  const k = ease(5, dt);
  this.view.x += (target.x - this.view.x) * k; this.view.w += (target.w - this.view.w) * k;
  this.view.h = this.view.w / aspect; this.view.y = 400 - this.view.h;
 }

 private draw(now:number, t:number) {
  const c = this.ctx, v = this.view, scale = this.cssW / v.w * this.dpr;
  let sx = 0, sy = 0;
  if (now < this.shakeUntil) { sx = (Math.random() - .5) * 6; sy = (Math.random() - .5) * 4; }
  c.setTransform(scale, 0, 0, scale, -(v.x + sx) * scale, -(v.y + sy) * scale);
  this.drawScene(c, t);
  this.rigs.forEach(rig => {
   const lying = rig.pose === 'ko', shift = lying ? (rig.side ? 60 : -60) * KITS[rig.side].scale : 0;
   c.fillStyle = '#000000'; c.globalAlpha = .5; c.beginPath();
   c.ellipse(rig.x + shift, GROUND, lying ? 120 : 52 - Math.min(20, rig.y / 6), 8, 0, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;
  });
  for (const rig of [...this.rigs].sort((a, b) => Number(b.pose === 'ko') - Number(a.pose === 'ko'))) this.drawRig(c, rig, scale);
  this.drawEffects(c, now);
 }

 private drawScene(c:CanvasRenderingContext2D, t:number) {
  const v = this.view, left = v.x - 40, right = v.x + v.w + 40, top = v.y - 40;
  const sky = c.createLinearGradient(0, 0, 0, 400);
  sky.addColorStop(0, '#0a1214'); sky.addColorStop(.38, '#1b1618'); sky.addColorStop(.6, '#4a1f17'); sky.addColorStop(.68, '#7a3418'); sky.addColorStop(1, '#2a1a15');
  c.fillStyle = sky; c.fillRect(left, top, right - left, 460 - top);
  this.glow(c, 590, 68, 62, '#ffe9b833');
  c.fillStyle = '#fff6dc'; c.beginPath(); c.arc(590, 68, 15, 0, Math.PI * 2); c.fill();
  c.save(); c.translate(360, 268); c.scale(1, .42); this.glow(c, 0, 0, 320, '#ff7a3a55'); c.restore();
  for (const x of [70, 650]) this.glow(c, x, 288, 120, '#ffb05a55');
  c.fillStyle = '#241d21'; c.fill(this.far.body);
  c.fillRect(552, 128, 22, 134); c.beginPath(); c.moveTo(552, 128); c.lineTo(563, 112); c.lineTo(574, 128); c.fill(); c.fillRect(562, 86, 2, 26);
  c.globalAlpha = .3; c.fillStyle = '#ffc977'; c.fill(this.far.lights); c.globalAlpha = 1;
  c.fillStyle = this.reduceMotion || Math.sin(t * 2) > -.3 ? '#ff5a4a' : '#5a2420'; c.beginPath(); c.arc(563, 86, 2.6, 0, Math.PI * 2); c.fill();
  c.fillStyle = '#130f12'; c.fill(this.near.body);
  c.globalAlpha = .5; c.fillStyle = '#ffb35c'; c.fill(this.near.lights); c.globalAlpha = 1;
  c.fillStyle = '#3b2e29'; c.fillRect(left, 254, right - left, 10);
  c.fillStyle = '#211917'; c.fillRect(left, 262, right - left, 40);
  c.fillStyle = '#2f2421'; c.fill(this.pillars);
  c.fillStyle = '#120d0c'; c.strokeStyle = '#8c7547'; c.lineWidth = 1; c.beginPath(); c.roundRect(318, 270, 84, 22, 4); c.fill(); c.stroke();
  this.spaced(c, 'ROYAL', 360, 285.5, 4);
  c.fillStyle = '#2a1f1b'; c.fillRect(left, 302, right - left, 140);
  c.fillStyle = '#00000059'; c.fillRect(left, 302, right - left, 6);
  c.strokeStyle = '#0000004d'; c.lineWidth = 1.2; c.stroke(this.floorLines);
  c.strokeStyle = '#ffd9a012'; c.lineWidth = 1; c.stroke(this.floorRows);
  c.save(); c.translate(360, 342); c.scale(1, 44 / 330); this.glow(c, 0, 0, 330, '#ff8a3d1f'); c.restore();
  c.strokeStyle = '#ecd08e38'; c.lineWidth = 1.5; c.beginPath(); c.ellipse(360, 364, 250, 22, 0, 0, Math.PI * 2); c.stroke();
  for (const [x, phase] of [[70, 0], [650, 1.3]] as const) this.brazier(c, x, this.reduceMotion ? 0 : t * 7 + phase);
 }

 private glow(c:CanvasRenderingContext2D, x:number, y:number, r:number, color:string) {
  const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, color); g.addColorStop(1, color.slice(0, 7) + '00');
  c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2);
 }

 // Letter spacing drawn by hand so the centred sign stays centred on every engine.
 private spaced(c:CanvasRenderingContext2D, text:string, cx:number, y:number, gap:number) {
  c.font = '12px Georgia, serif'; c.fillStyle = '#ecd08e'; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
  const widths = [...text].map(ch => c.measureText(ch).width), total = widths.reduce((a, b) => a + b, 0) + gap * (text.length - 1);
  let x = cx - total / 2;
  [...text].forEach((ch, i) => { c.fillText(ch, x, y); x += widths[i] + gap; });
 }

 private brazier(c:CanvasRenderingContext2D, x:number, phase:number) {
  c.save(); c.translate(x, 0);
  c.strokeStyle = '#120d0c'; c.lineWidth = 5; c.lineCap = 'round';
  c.beginPath(); c.moveTo(-14, 352); c.lineTo(-4, 304); c.moveTo(14, 352); c.lineTo(4, 304); c.moveTo(0, 352); c.lineTo(0, 306); c.stroke();
  c.fillStyle = '#4b3a30'; c.strokeStyle = '#8c7547'; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(-30, 292); c.quadraticCurveTo(0, 322, 30, 292); c.closePath(); c.fill(); c.stroke();
  const flame = (sy:number, skew:number, color:string, path:Path2D) => { c.save(); c.translate(0, 292); c.transform(1, 0, skew, sy, 0, 0); c.translate(0, -292); c.fillStyle = color; c.fill(path); c.restore(); };
  flame(1 + Math.sin(phase) * .06, Math.sin(phase * .7) * .04, '#ff7a2e', FLAMES[0]);
  flame(1 + Math.cos(phase * 1.3) * .08, -Math.sin(phase) * .05, '#ffd36b', FLAMES[1]);
  c.restore();
 }

 private drawRig(main:CanvasRenderingContext2D, rig:Rig, scale:number) {
  const kit = KITS[rig.side], density = Math.min(MAX_DENSITY, scale * kit.scale), canvas = this.offscreen[rig.side];
  const w = Math.ceil(340 * density), h = Math.ceil(310 * density);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const c = canvas.getContext('2d')!;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, w, h);
  c.setTransform(density * (rig.side ? -1 : 1), 0, 0, density, 170 * density, 290 * density);
  paintFighter(c, rig.joints, kit, rig.pose === 'hurt' || rig.pose === 'ko');
  const x = rig.x - 170 * kit.scale, y = GROUND - rig.y - 290 * kit.scale, dw = 340 * kit.scale, dh = 310 * kit.scale;
  main.save();
  main.shadowColor = rig.flash > 0 ? '#ffffff' : kit.glowSoft; main.shadowBlur = (12 + rig.flash * 14) * this.dpr;
  main.drawImage(canvas, x, y, dw, dh);
  main.shadowColor = kit.glow; main.shadowBlur = 2.5 * this.dpr;
  main.drawImage(canvas, x, y, dw, dh);
  main.restore();
 }

 private drawEffects(c:CanvasRenderingContext2D, now:number) {
  this.sparks = this.sparks.filter(s => now - s.at < 300);
  for (const s of this.sparks) {
   const p = (now - s.at) / 300, size = this.reduceMotion ? 1 : .7 + p * .6;
   c.save(); c.globalAlpha = 1 - p; c.translate(s.x, s.y);
   c.strokeStyle = s.block ? '#8fe3f1' : '#ffd36b'; c.lineWidth = 2;
   c.beginPath(); c.arc(0, 0, 22 + p * 22, 0, Math.PI * 2); c.stroke();
   c.fillStyle = s.block ? '#e9fbff' : '#fff2c0'; c.shadowColor = s.block ? '#58d3ea' : '#ffb05a'; c.shadowBlur = 12 * this.dpr;
   c.scale(size, size); c.beginPath();
   const points = s.block ? 7 : 9;
   for (let i = 0; i < points * 2; i++) { const a = Math.PI * i / points - Math.PI / 2, r = i % 2 ? 8 : (i % 4 ? 22 : 29); c.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
   c.closePath(); c.fill(); c.restore();
  }
  this.floats = this.floats.filter(f => now - f.at < 900);
  c.font = '900 28px "Trebuchet MS", Arial, sans-serif'; c.textAlign = 'center'; c.lineJoin = 'round';
  for (const f of this.floats) {
   const p = (now - f.at) / 900, y = f.y - (this.reduceMotion ? 0 : p * 36);
   c.globalAlpha = p < .7 ? 1 : 1 - (p - .7) / .3;
   c.lineWidth = 5; c.strokeStyle = f.block ? '#0b2a30' : '#3a0f17'; c.strokeText(f.text, f.x, y);
   c.fillStyle = f.block ? '#bdf3fa' : '#ffd0c6'; c.fillText(f.text, f.x, y);
  }
  c.globalAlpha = 1;
  this.embers = this.embers.filter(e => now - e.at < 2200);
  for (const e of this.embers) {
   const p = (now - e.at) / 2200; c.globalAlpha = p < .2 ? p * 5 : 1 - p;
   c.fillStyle = '#ffe39a'; c.beginPath(); c.arc(e.x + e.drift * p, e.y - p * 70, 2, 0, Math.PI * 2); c.fill();
  }
  c.globalAlpha = 1;
 }
}

function paintFighter(c:CanvasRenderingContext2D, p:Pose, k:Kit, hurt:boolean) {
 const vx = p.chest[0] - p.hip[0], vy = p.chest[1] - p.hip[1], len = Math.hypot(vx, vy) || 1, u:Point = [vx / len, vy / len], n:Point = [-u[1], u[0]];
 const o = (a:Point, d:Point, m:number):Point => [a[0] + d[0] * m, a[1] + d[1] * m];
 const mix = (a:Point, b:Point, t:number):Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
 const line = (points:Point[], color:string, width:number, cap:CanvasLineCap = 'round') => { c.strokeStyle = color; c.lineWidth = width; c.lineCap = cap; c.lineJoin = 'round'; c.beginPath(); points.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.stroke(); };
 const dot = (at:Point, r:number, fill:string, stroke:string) => { c.fillStyle = fill; c.strokeStyle = stroke; c.lineWidth = 2; c.beginPath(); c.arc(at[0], at[1], r, 0, Math.PI * 2); c.fill(); c.stroke(); };
 const foot = (t:Point, color:string) => { c.fillStyle = color; c.beginPath(); c.moveTo(t[0] - 8, t[1] + 3); c.quadraticCurveTo(t[0] - 5, t[1] - 8, t[0] + 6, t[1] - 5); c.lineTo(t[0] + 18, t[1] + 1); c.quadraticCurveTo(t[0] + 19, t[1] + 4, t[0] + 14, t[1] + 4); c.closePath(); c.fill(); };
 const shape = (points:Point[], fill:string, close = true) => { c.fillStyle = fill; c.beginPath(); points.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); if (close) c.closePath(); c.fill(); };

 line([p.hipB, p.knB, p.ftB], k.pantsDark, k.leg); foot(p.ftB, '#140f11');
 line(k.sleeve ? [p.shB, p.elB, mix(p.elB, p.fiB, .22)] : [p.shB, p.elB], k.upperB, k.armU);
 line([p.elB, p.fiB], k.skinDark, k.arm); dot(p.fiB, 8.5, k.fistB, k.wrap);
 line([p.hipF, p.knF, p.ftF], k.pants, k.legF); foot(p.ftF, '#1a1416');
 line([p.chest, p.head], k.skin, 10);
 const hb = o(p.hip, n, -k.hip), hf = o(p.hip, n, k.hip), cb = o(p.chest, n, -k.sh), cf = o(p.chest, n, k.sh), crown = o(p.chest, u, 9);
 c.fillStyle = k.top; c.beginPath(); c.moveTo(...hb); c.lineTo(...cb); c.quadraticCurveTo(crown[0], crown[1], cf[0], cf[1]); c.lineTo(...hf); c.closePath(); c.fill();
 c.globalAlpha = .7; c.fillStyle = k.topDark; c.beginPath(); c.moveTo(...hb); c.lineTo(...cb); const sc = o(crown, n, -6); c.quadraticCurveTo(sc[0], sc[1], ...o(p.chest, n, -2)); c.lineTo(...o(p.hip, n, -2)); c.closePath(); c.fill(); c.globalAlpha = 1;
 if (k.collar === 'v') shape([o(p.chest, n, -7), o(o(p.chest, u, -26), n, 3), o(p.chest, n, 9)], k.skin);
 else {
  c.strokeStyle = k.trim; c.lineWidth = 3; c.lineCap = 'round'; c.beginPath();
  const a = o(p.chest, n, -11), q = o(o(p.chest, u, -16), n, 2), b = o(p.chest, n, 13);
  c.moveTo(...a); c.quadraticCurveTo(q[0], q[1], b[0], b[1]); c.moveTo(...o(o(p.chest, u, -14), n, 2)); c.lineTo(...o(o(p.hip, u, 8), n, 4)); c.stroke();
 }
 const base = o(p.hip, u, 5), knot = o(base, n, 5);
 line([o(base, n, -k.hip - 1.5), o(base, n, k.hip + 1.5)], k.trim, 7, 'butt');
 line([knot, o(o(knot, u, -20), n, 5)], k.trim, 3.5); line([knot, o(o(knot, u, -17), n, 10)], k.trim, 3.5);

 const [hx, hy] = p.head;
 c.save(); c.translate(hx, hy); c.rotate(Math.atan2(u[1], u[0]) + Math.PI / 2); c.translate(-hx, -hy);
 if (k.pony) { c.strokeStyle = k.pony; c.lineWidth = 7; c.lineCap = 'round'; c.beginPath(); c.moveTo(hx - 12, hy - 9); c.quadraticCurveTo(hx - 30, hy - 8, hx - 31, hy + 20); c.stroke(); }
 c.fillStyle = k.skin; c.beginPath(); c.arc(hx, hy, 15, 0, Math.PI * 2); c.fill();
 c.fillStyle = k.hair; c.beginPath();
 if (k.band) { c.moveTo(hx - 15.5, hy + 1); c.arc(hx, hy, 15.5, Math.atan2(1, -15.5), Math.atan2(-9, 13)); c.quadraticCurveTo(hx + 3, hy - 5, hx - 6, hy - 1); c.quadraticCurveTo(hx - 10, hy + 6, hx - 15.5, hy + 1); }
 else { c.moveTo(hx - 16, hy + 3); c.arc(hx, hy, 16, Math.atan2(3, -16), Math.atan2(-8, 14)); c.quadraticCurveTo(hx + 4, hy - 6, hx - 4, hy - 2); c.quadraticCurveTo(hx - 9, hy + 8, hx - 16, hy + 3); }
 c.closePath(); c.fill();
 if (k.band) {
  c.strokeStyle = k.band; c.lineCap = 'round'; c.lineWidth = 4; c.beginPath(); c.moveTo(hx - 15, hy - 5); c.lineTo(hx + 14.5, hy - 7); c.stroke();
  c.lineWidth = 3.5; c.beginPath(); c.moveTo(hx - 14, hy - 5); c.quadraticCurveTo(hx - 27, hy - 3, hx - 38, hy + 7); c.moveTo(hx - 14, hy - 4); c.quadraticCurveTo(hx - 25, hy + 5, hx - 31, hy + 17); c.stroke();
 }
 if (k.pony) { c.fillStyle = k.trim; c.beginPath(); c.arc(hx - 14, hy - 9, 3.2, 0, Math.PI * 2); c.fill(); }
 if (k.beard) { c.strokeStyle = k.beard; c.lineWidth = 4; c.lineCap = 'round'; c.beginPath(); c.moveTo(hx + 1, hy + 9); c.quadraticCurveTo(hx + 9, hy + 17, hx + 15, hy + 4); c.stroke(); }
 c.strokeStyle = '#1a1212'; c.lineWidth = 2.4; c.lineCap = 'round'; c.beginPath();
 if (hurt) { c.moveTo(hx + 4, hy - 8); c.lineTo(hx + 12, hy - 7); c.moveTo(hx + 6, hy - 4); c.lineTo(hx + 11, hy); }
 else { c.moveTo(hx + 5, hy - 7); c.lineTo(hx + 13, hy - 4); c.moveTo(hx + 7, hy - 1); c.lineTo(hx + 12, hy - 1); }
 c.stroke();
 c.restore();

 line(k.sleeve ? [p.shF, p.elF, mix(p.elF, p.fiF, .22)] : [p.shF, p.elF], k.upper, k.armU);
 if (k.armband) line([mix(p.shF, p.elF, .42), mix(p.shF, p.elF, .58)], k.armband, k.armU, 'butt');
 line([p.elF, p.fiF], k.skin, k.arm); dot(p.fiF, 9, k.fist, k.wrap);
}
