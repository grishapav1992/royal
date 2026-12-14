import type { Cabinet } from '../shared/cabinets';

import { CABINET_SCALE, CABINET_SIZE } from '../shared/cabinetGeometry';
export { CABINET_SCALE, CABINET_SIZE };

export function paintGirlhubLogo(c: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  c.save();
  c.translate(x, y); c.scale(width / 128, height / 32);
  c.beginPath(); c.roundRect(1, 1, 126, 30, 5);
  c.fillStyle = '#101010'; c.fill(); c.strokeStyle = '#ff9900'; c.lineWidth = 1.5; c.stroke();
  c.font = '900 20px Arial, sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
  const girlWidth = c.measureText('GIRL').width, hubWidth = c.measureText('HUB').width;
  const start = (128 - girlWidth - hubWidth - 12) / 2;
  c.fillStyle = '#ffffff'; c.fillText('GIRL', start, 17);
  c.beginPath(); c.roundRect(start + girlWidth + 3, 4, hubWidth + 9, 24, 3);
  c.fillStyle = '#ff9900'; c.fill();
  c.fillStyle = '#101010'; c.fillText('HUB', start + girlWidth + 7, 17);
  c.restore();
}

// Screen coordinates belong to the same drawing as the cabinet body.
export function cabinetScreen(cabinet: Cabinet) {
  return { x: 19, y: 29, width: 46, height: 42 };
}

export function paintCabinet(c: CanvasRenderingContext2D, cabinet: Cabinet) {
  const accent = '#' + cabinet.color.toString(16).padStart(6, '0');
  const panel = (x: number, y: number, w: number, h: number, color: string, radius = 2) => {
    c.beginPath(); c.roundRect(x, y, w, h, radius);
    c.fillStyle = color; c.fill(); c.strokeStyle = '#192430'; c.lineWidth = 1.4; c.stroke();
  };
  const line = (x: number, y: number, x2: number, y2: number, color: string, width = 1) => {
    c.beginPath(); c.moveTo(x, y); c.lineTo(x2, y2); c.strokeStyle = color; c.lineWidth = width; c.stroke();
  };
  const text = (value: string, y: number, size: number, color: string) => {
    c.font = `bold ${size}px Arial, sans-serif`; c.textAlign = 'center'; c.fillStyle = color; c.fillText(value, 42, y);
  };
  {
    // A brass and walnut slot cabinet with a stepped Art Deco crown.
    panel(8, 9, 68, 108, '#564037', 4);
    panel(15, 3, 54, 10, '#cba568', 2);
    panel(23, 1, 38, 6, '#f0d397', 1);
    panel(13, 13, 58, 12, '#302b32', 2);
    text(cabinet.name.toUpperCase(), 22, 6.3, accent);
    panel(15, 26, 54, 48, '#d0ad72', 3);
    for (const x of [11, 73]) line(x, 28, x, 76, '#f0d598', 2);
    panel(8, 78, 68, 15, '#b78650', 2);
    for (const x of [28, 42, 56]) {
      c.beginPath(); c.ellipse(x, 85, 4, 2.6, 0, 0, Math.PI * 2); c.fillStyle = x === 42 ? '#a54256' : '#efd49b'; c.fill();
    }
    panel(14, 96, 56, 17, '#382c32', 2);
    for (const x of [22, 26, 30]) line(x, 101, x, 108, '#a9855d');
    panel(45, 100, 15, 5, '#1d222b', 1);
    line(48, 102, 57, 102, '#dfc387');
    panel(8, 115, 68, 5, '#302731', 1);
    line(14, 117, 70, 117, accent, 1.5);
  }
  const screen = cabinetScreen(cabinet);
  c.fillStyle = '#0c1e2a'; c.fillRect(screen.x, screen.y, screen.width, screen.height);
}
