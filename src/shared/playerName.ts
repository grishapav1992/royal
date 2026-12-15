/** Frozen inputs to the v1 account migration. A policy change needs a new migration. */
export const playerNameV1 = {
  min: 3, max: 16,
  pattern: '^[A-Za-z][A-Za-z0-9]*([_-][A-Za-z0-9]+)*$',
  reserved: ['admin', 'administrator', 'moderator', 'support', 'system', 'royal', 'royaladmin', 'royalsupport', 'gamemaster', 'mira'],
} as const;

const format = new RegExp(playerNameV1.pattern);
const reserved = new Set<string>(playerNameV1.reserved);
export const nameHint = 'От 3 до 16 символов. Начни с английской буквы. Можно добавлять цифры и ставить один знак _ или - между буквами и цифрами.';
export const nameTaken = 'Это имя уже занято. Выбери другое.';

export function playerNameError(value: string) {
  if (value.length < playerNameV1.min || value.length > playerNameV1.max)
    return { code: 'name_length', message: 'Игровое имя должно содержать от 3 до 16 символов.' };
  if (!format.test(value))
    return { code: 'name_characters', message: 'Начни с английской буквы. Используй только A-Z, a-z, 0-9 и одиночные знаки _ или - внутри имени.' };
  if (reserved.has(value.toLowerCase().replace(/[-_]/g, '')))
    return { code: 'name_reserved', message: 'Это имя зарезервировано. Выбери другое.' };
  return undefined;
}
