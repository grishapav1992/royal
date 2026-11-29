import { STREET_OBSTACLES } from '../src/shared/street';
import {
  SNOW_ROLL_START, SNOWMAN_COMPLETE_MS, SNOWMAN_IDLE_MS,
  inSnowField, isSnowHall, parseSnowmanParts, placeSnowball, snowmanDropPoint, snowRollRadius, type SnowmanView,
} from '../src/shared/streetPlay';
import { Snowman, type LobbyState, type Player } from './state';

/**
 * Street snowmen: room-local decoration without wallet, stake, reward or sanction.
 */
export class StreetSnow {
  private rolling = new Map<string, { x: number; y: number; distance: number }>();
  private sequence = 0;
  constructor(private state: LobbyState) {}

  private free(p: Player) {
    return p.connected && isSnowHall(p.hall) && !p.stairStep && !p.seat && !p.playing && !p.activity && !p.security && p.action !== 'drink';
  }
  roll(id: string, p: Player): string | void {
    if (!this.free(p) || p.snowRoll > 0) return;
    if (p.hall !== 'street' || !inSnowField(p)) return 'Ком можно катать только по снегу перед казино.';
    this.rolling.set(id, { x: p.x, y: p.y, distance: 0 }); p.snowRoll = SNOW_ROLL_START;
  }
  snowmen(): SnowmanView[] {
    return [...this.state.snowmen].map(([id, s]) => ({ id, x: s.x, y: s.y, parts: parseSnowmanParts(s.parts), builder: s.builder, complete: s.complete, meltAt: s.meltAt }));
  }
  drop(id: string, p: Player, now = Date.now()): string | void {
    if (p.snowRoll <= 0 || !this.free(p)) return;
    const radius = Math.round(p.snowRoll), point = snowmanDropPoint(p, p.facing);
    const placement = placeSnowball(point, radius, this.snowmen(), STREET_OBSTACLES);
    if (placement.kind === 'refused') return placement.reason;
    p.snowRoll = 0; this.rolling.delete(id);
    if (placement.kind === 'stack') {
      const snowman = this.state.snowmen.get(placement.id)!;
      const parts = [...parseSnowmanParts(snowman.parts), radius];
      snowman.parts = parts.join(',');
      snowman.complete = parts.length >= 3;
      snowman.meltAt = now + (snowman.complete ? SNOWMAN_COMPLETE_MS : SNOWMAN_IDLE_MS);
      if (snowman.complete) snowman.builder = p.name;
      return;
    }
    const snowman = new Snowman();
    Object.assign(snowman, { x: point.x, y: point.y, parts: String(radius), builder: p.name, complete: false, meltAt: now + SNOWMAN_IDLE_MS });
    this.state.snowmen.set('snowman-' + (++this.sequence), snowman);
  }
  /** A ball grows only while it moves over the snow; leaving the street or sitting down crumbles it. */
  tick(now = Date.now()) {
    for (const [id, p] of this.state.players) {
      if (p.snowRoll <= 0) { this.rolling.delete(id); continue; }
      const roll = this.rolling.get(id);
      if (!roll || !this.free(p)) { p.snowRoll = 0; this.rolling.delete(id); continue; }
      const step = Math.hypot(p.x - roll.x, p.y - roll.y);
      if (step < 200 && inSnowField(p)) roll.distance += step;
      roll.x = p.x; roll.y = p.y;
      const radius = Math.round(snowRollRadius(roll.distance) * 2) / 2;
      if (radius !== p.snowRoll) p.snowRoll = radius;
    }
    for (const [id, s] of this.state.snowmen) if (now >= s.meltAt) this.state.snowmen.delete(id);
  }
  leave(id: string) { this.rolling.delete(id); }
}
