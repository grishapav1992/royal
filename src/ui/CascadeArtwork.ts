import { t as translateText } from '../i18n/index';
export type CascadeGame = 'studio-caramel-carnival';
export const CASCADE_NAMES: Record<CascadeGame, string[]> = {
  'studio-caramel-carnival': [translateText('Вишнёвое желе'), translateText('Лимонный леденец'), translateText('Виноградная конфета'), translateText('Символ'), translateText('Символ'), translateText('Карамельная монета')],
};

/** Original glossy symbols. IDs and paid groups retain the existing server rules. */
export function cascadeSymbol(game: CascadeGame, symbol: number): string {
  const candy = [
    '<path fill="#892552" d="M16 35c-7 16 1 41 20 41 12 0 20-7 20-21 0-23-28-34-40-20Z"/><path fill="#ff5080" d="M15 31c-5 16 2 35 19 35 10 0 19-5 19-19 0-21-25-30-38-16Z"/><path fill="#b7336f" d="M43 39c-3 15 5 35 20 35 16 0 25-13 23-26-2-19-27-26-43-9Z"/><path fill="#ff7995" d="M44 33c-4 14 4 32 20 32 13 0 22-11 20-25-2-15-25-24-40-7Z"/><path fill="#4aa866" d="m34 30 8-20 4 1-7 25Zm24 7-8-20 4-2 9 19Z"/><path fill="#84d884" d="M44 16c7-14 26-15 29-6-5 11-23 16-29 6Z"/><path d="M23 36c4-6 12-8 16-6m16 7c4-5 10-7 16-3" fill="none" stroke="#ffe2e8" stroke-width="5"/>',
    '<path fill="#e1a63d" d="M22 18c11-8 37-8 50 0 14 8 14 33 0 46-10 9-27 10-45 6-18-5-22-29-5-52Z"/><path fill="#ffe483" d="M22 15c11-8 37-8 50 0 14 8 14 31 0 43-10 9-27 10-45 6-18-5-22-27-5-49Z"/><path fill="#fff3ac" d="M34 22c8-6 24-6 32 0 6 5 6 20-2 25-8 8-17 9-29 4-12-5-11-22-1-29Z"/><path d="m32 22 4 29m20-33-6 38m20-29-41 9" fill="none" stroke="#f3bc50" stroke-width="3"/><path d="m44 67 5 13" fill="none" stroke="#f5d5b8" stroke-width="5"/>',
    '<path fill="#8b3bac" d="M17 21h62l8 22-8 22H17L9 43Z"/><path fill="#dc8cea" d="m9 43 9-20 9 20-9 21Zm78 0-9-20-9 20 9 21Z"/><path fill="#b766d0" d="M24 21h48l8 22-8 23H24l-8-23Z"/><path fill="#dc9aef" d="M28 23h40l7 19H21Z"/><path fill="#74328f" d="M28 62h40l7-19H21Z"/><circle cx="41" cy="34" r="8" fill="#efd7ff"/><circle cx="55" cy="34" r="8" fill="#efd7ff"/><circle cx="35" cy="47" r="8" fill="#e2b7f5"/><circle cx="49" cy="47" r="8" fill="#e2b7f5"/><circle cx="61" cy="47" r="8" fill="#e2b7f5"/><circle cx="48" cy="57" r="8" fill="#d79be9"/>',
    '', '',
    '<circle cx="48" cy="45" r="30" fill="#d39144"/><circle cx="48" cy="41" r="30" fill="#ffe2a3"/><circle cx="48" cy="41" r="22" fill="#eebd65"/><path fill="#fff1c0" d="M31 38c0-13 13-16 17-5 6-11 18-8 18 5 0 8-10 17-18 23-7-6-17-15-17-23Z"/><path d="M28 25c10-8 27-9 38-2" fill="none" stroke="#fff4d8" stroke-width="3"/>',
  ];
  return `<svg class="cascade-symbol symbol-${symbol}" viewBox="0 0 96 88" aria-hidden="true"><g stroke-linecap="round" stroke-linejoin="round">${candy[symbol] || candy[5]}</g></svg>`;
}
