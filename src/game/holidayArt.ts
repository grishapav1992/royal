type Paint = CanvasRenderingContext2D;
type Fill = string | CanvasGradient;

function oval(c: Paint, x: number, y: number, rx: number, ry: number, color: Fill) {
  c.fillStyle = color;
  c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill();
}

function band(c: Paint, top: number, height: number, ...colors: string[]) {
  const gradient = c.createLinearGradient(0, top, 0, top + height);
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

function glow(c: Paint, x: number, y: number, radius: number, tint: string) {
  const light = c.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, tint); light.addColorStop(1, '#ffb52e00');
  oval(c, x, y, radius, radius, light);
}

function star(c: Paint, x: number, y: number, size: number) {
  c.save(); c.translate(x, y);
  const points = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? size * .47 : size;
    return { x: Math.sin(i * Math.PI / 5) * r, y: -Math.cos(i * Math.PI / 5) * r };
  });
  c.lineJoin = 'round'; c.lineWidth = size * .13; c.strokeStyle = '#9b5118';
  c.beginPath(); for (const p of points) c.lineTo(p.x, p.y);
  c.closePath(); c.stroke();
  const gold = ['#fff8b6', '#eba231', '#ffec85', '#dd7b20', '#ffd34d', '#a95118', '#ffb72a', '#f09423', '#fffaca', '#ffcb39'];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    c.fillStyle = gold[i]; c.beginPath(); c.moveTo(0, 0); c.lineTo(p.x, p.y); c.lineTo(q.x, q.y); c.fill();
  });
  c.restore();
}

export function drawTreeSkirt(c: Paint) {
  oval(c, 177, 80, 175, 72, '#190d2380');
  oval(c, 177, 75, 171, 71, '#5e202d');
  oval(c, 177, 75, 169, 69, '#dea453');
  oval(c, 177, 75, 165, 66, band(c, 9, 132, '#441428', '#741d36', '#a32a41'));
  oval(c, 177, 75, 144, 55, '#e8994e');
  oval(c, 177, 75, 141, 54, '#732037');
  for (let i = 0; i < 48; i++) {
    const a = i * Math.PI / 24;
    oval(c, 177 + 154 * Math.cos(a), 75 + 60 * Math.sin(a), i % 3 ? 1.6 : 3.5, i % 3 ? 1 : 2, '#ffd88b');
  }
  oval(c, 177, 75, 118, 40, '#330f21aa');
}

function bauble(c: Paint, x: number, y: number, radius: number, color: string) {
  c.fillStyle = '#eabe5c'; c.fillRect(x - 2, y - radius - 2, 4, 4);
  oval(c, x + 1, y + 2, radius + .7, radius + .7, '#041c27a6');
  const glass = c.createRadialGradient(x - radius * .35, y - radius * .45, .2, x, y, radius);
  glass.addColorStop(0, '#fffbdc'); glass.addColorStop(.38, color); glass.addColorStop(1, '#50132d');
  oval(c, x, y, radius, radius, glass);
  oval(c, x - radius * .35, y - radius * .4, radius * .23, radius * .19, '#fffdec');
}

function bough(c: Paint, y: number, width: number, count: number) {
  const start = y - 58;
  c.fillStyle = band(c, start, 70, '#17735a', '#0d5645', '#052b31');
  c.strokeStyle = '#092b2b'; c.lineWidth = 2; c.lineJoin = 'round';
  c.beginPath(); c.moveTo(-width * .53, start);
  c.quadraticCurveTo(-width * .75, y - 17, -width, y - 10);
  for (let i = 0; i < count; i++) {
    const x = width * (2 * i / count - 1), step = width * 2 / count;
    const h = y + 11 - 19 * Math.pow((x + step / 2) / width, 2);
    c.quadraticCurveTo(x + step * .5, h + 8, x + step, h - 9);
  }
  c.quadraticCurveTo(width * .74, y - 22, width * .53, start); c.closePath(); c.stroke(); c.fill();
  for (let i = 0; i < count; i++) {
    const t = (i + .5) * 2 / count - 1, x = t * width, h = y + 7 - 19 * t * t;
    const span = width / count;
    c.fillStyle = band(c, h - 39, 43, '#0f503e', i % 2 ? '#237e57' : '#1c7052', '#0d513e');
    c.beginPath(); c.moveTo(x * .67 - span, h - 38);
    c.quadraticCurveTo(x - span, h - 14, x - span, h - 10);
    c.quadraticCurveTo(x, h + 7, x + span, h - 10);
    c.quadraticCurveTo(x + span, h - 19, x * .67 + span, h - 38); c.fill();
    c.strokeStyle = '#78ca8785'; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(x - span * .75, h - 9); c.quadraticCurveTo(x, h + 1, x + span * .55, h - 8); c.stroke();
  }
}

function garland(c: Paint, y: number, half: number, phase: number) {
  const drops = half < 55 ? 1 : half < 88 ? 2 : 3;
  const span = 2 * half / drops;
  for (let i = 0; i < drops; i++) {
    const x = -half + span * i, left = y - 9 * (x / half) ** 2, right = y - 9 * ((x + span) / half) ** 2;
    const mid = y + 24;
    c.beginPath(); c.moveTo(x, left); c.quadraticCurveTo(x + span / 2, mid, x + span, right);
    c.lineWidth = 4; c.strokeStyle = '#67361b'; c.stroke();
    c.lineWidth = 2.4; c.strokeStyle = '#ffd25b'; c.stroke();
    for (let j = 0; j < 5; j++) {
      const t = j / 5, px = x + t * span, py = left * (1 - t) ** 2 + mid * 2 * (1 - t) * t + right * t * t;
      glow(c, px, py, 10, '#ffc553c2'); oval(c, px, py, 2.3, 2.3, '#fffbd0');
    }
    bauble(c, x + span * .5, y + 20, 6.5, ['#ff3648', '#ffbc21', '#40dcff'][(phase + i) % 3]);
    bauble(c, x, left + 3, 7.5, i % 2 ? '#ffae1b' : '#ff2548');
  }
  bauble(c, half, y - 6, 7.5, '#ff3448');
}

export function drawHolidayTree(c: Paint) {
  c.translate(160, 0);
  glow(c, 0, 159, 155, '#ffbf473d');
  oval(c, 0, 273, 99, 18, '#1b0c1d90');
  c.fillStyle = '#703120'; c.fillRect(-18, 224, 36, 46);
  for (const [y, w, n] of [[238, 129, 11], [201, 111, 9], [162, 89, 7], [126, 70, 7], [90, 48, 5]]) bough(c, y, w, n);
  c.fillStyle = band(c, 34, 50, '#51ac63', '#1d7951', '#0f573c');
  c.beginPath(); c.moveTo(0, 34); c.lineTo(31, 78); c.quadraticCurveTo(0, 93, -31, 78); c.fill();
  for (const [y, w, i] of [[69, 26, 0], [102, 47, 1], [137, 65, 2], [173, 86, 0], [211, 105, 1]]) garland(c, y, w, i);
  for (const [x, y] of [[0, 105], [-47, 174], [32, 207], [-84, 212], [64, 164], [-18, 137]]) star(c, x, y, 8);
  glow(c, 0, 39, 39, '#ffbd33e6'); star(c, 0, 39, 28);
  glow(c, -6, 34, 11, '#fffacd99');
}

export function drawChest(c: Paint, enamel: string, open = false) {
  function panel(x: number, y: number, w: number, h: number, r: number, fill: Fill) {
    c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill();
  }
  const brass = band(c, 5, 32, '#fff6a2', '#d98128', '#fff6ae', '#ae5117', '#febe46');
  oval(c, 25, 40, 24, 4, '#260d20a8');
  panel(3, 19, 44, 22, 4, '#391226');
  panel(5, 21, 40, 17, 2, band(c, 21, 17, '#461127', enamel, '#480f24'));
  panel(1, 3, 48, 21, 8, '#351727');
  panel(3, 5, 44, 17, 7, band(c, 5, 17, '#ffdf9b', enamel, '#451337'));
  panel(2, 19, 46, 4, 1, brass); panel(5, 36, 40, 3, 1, '#efac42');
  for (const x of [8, 37]) {
    panel(x, 5, 5, 34, 2, brass);
    for (const y of [11, 28, 34]) oval(c, x + 2.5, y, 1, 1, '#7c3513');
  }
  if (open) {
    panel(2, 1, 46, 22, 6, brass); panel(4, 3, 42, 18, 5, '#692339');
    panel(2, 17, 46, 8, 3, '#452127');
    glow(c, 25, 16, 20, '#ffd262');
    panel(13, 9, 24, 13, 1, '#fff1be'); star(c, 25, 15, 5);
  }
  panel(17, 15 + (open ? 6 : 0), 16, 16, 5, '#702f1b');
  if (open) c.translate(0, 6);
  panel(18, 15, 14, 14, 4, '#ffcf54');
  panel(19, 16, 12, 2, 1, '#fff4b9');
  oval(c, 25, 21, 2.6, 2.6, '#411628'); panel(23.5, 21, 3, 5, 1, '#411628');
  if (!open) star(c, 25, 10, 4);
}

export function drawSpark(c: Paint) {
  glow(c, 16, 16, 16, '#ffb52fdf');
  c.translate(16, 16); c.fillStyle = '#fff7bf';
  for (let i = 0; i < 4; i++) {
    c.beginPath(); c.moveTo(-1.6, 0); c.lineTo(0, -8); c.lineTo(1.6, 0); c.fill();
    c.rotate(Math.PI / 2);
  }
}
