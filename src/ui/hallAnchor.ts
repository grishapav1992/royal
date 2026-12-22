import type { RoomScene } from '../game/RoomScene';

const EDGE = 8, GAP = 12;
/** Keeps a small panel beside a character while both the character and the camera move. */
export function placeByPlayer(element: HTMLElement, scene: RoomScene, id: string) {
  const area = document.querySelector('#game')!.getBoundingClientRect(), width = element.offsetWidth, height = element.offsetHeight;
  const left = Math.max(area.left, 0) + EDGE, right = Math.min(area.right, innerWidth) - EDGE, top = Math.max(area.top, 0) + EDGE, bottom = Math.min(area.bottom, innerHeight) - EDGE;
  if (right - left < 60 || bottom - top < 60) { element.style.visibility = 'hidden'; return; }
  const anchor = scene.playerAnchor(id);
  const seen = !!anchor && anchor.x > left && anchor.x < right && anchor.bottom > top && anchor.top < bottom;
  const above = seen && anchor.top - GAP - height >= top, below = seen && !above && anchor.bottom + GAP + height <= bottom;
  const x = seen ? anchor.x - Math.min(width / 2, 44) : (left + right - width) / 2;
  const y = above ? anchor.top - GAP - height : below ? anchor.bottom + GAP : seen ? top : bottom - height;
  const placed = Math.max(left, Math.min(x, right - width));
  element.style.visibility = '';
  element.style.left = Math.round(placed) + 'px';
  element.style.top = Math.round(Math.max(top, y)) + 'px';
  element.dataset.side = above ? 'above' : below ? 'below' : 'free';
  if (seen) element.style.setProperty('--tail', Math.round(Math.max(16, Math.min(width - 16, anchor.x - placed))) + 'px');
}
