import type { HallId } from './world';

/**
 * The guard room behind the first floor's back wall, beside the staff stairs and the elevator, in place of the second window.
 * Close to the bar and the main hall, so a backup arrives as fast as from the street door it replaced.
 * Players cannot go in; the radio backup steps out of it and goes back into it.
 */
export const SECURITY_DOOR = {
  hall: 'arcade' as HallId,
  x: 1430,
  /** Door leaf on the wall: top edge and height, the wall meets the floor at y 175. */
  top: 20, height: 155, width: 92,
  /** Where a guard appears in the doorway (the first open floor below the wall) and the first spot he walks to. */
  entry: { x: 1430, y: 240 },
  arrival: { x: 1430, y: 330 },
} as const;

/** The backups take turns in this order; the client chooses their painted sheet by id. */
export const BACKUP_GUARDS = ['polyclinic', 'bodyguard', 'vakhtyorsha'] as const;
export type BackupGuard = typeof BACKUP_GUARDS[number];
export const backupGuardId = (look: BackupGuard) => `security-${look}`;
export const backupGuardLook = (id: string): BackupGuard | undefined =>
  BACKUP_GUARDS.find(look => backupGuardId(look) === id);

/** What each backup says when called and when stepping out. */
export const BACKUP_LINES: Record<BackupGuard, { arriving: string }> = {
  polyclinic: { arriving: 'Бахилы надели? Иду.' },
  bodyguard: { arriving: 'Выдвигаюсь.' },
  vakhtyorsha: { arriving: 'Вы к кому? Сейчас разберёмся.' },
};
export const SECURITY_DOOR_SIGN = 'ОХРАНА';
export const SECURITY_DOOR_HINT = 'Посторонним вход воспрещён';
