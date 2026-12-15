/** Frozen inputs to the v1 account migration. A policy change needs a new migration. */
export const playerNameV1 = {
  min: 3, max: 16,
  pattern: '^[A-Za-z][A-Za-z0-9]*([_-][A-Za-z0-9]+)*$',
  reserved: ['admin', 'administrator', 'moderator', 'support', 'system', 'royal', 'royaladmin', 'royalsupport', 'gamemaster', 'mira'],
} as const;

// Frozen v2 pattern shared by the browser, API and PostgreSQL. Only ASCII input
// reaches this check. Substitutions never change the displayed name or its unique key.
function rolePatternV2(words: string[], literalInitial = false) {
  const lookalikes: Record<string, string> = {
    a: '[a4]', b: '[b8]', e: '[e3]', g: '[g69]', i: '[il1]', l: '[li1]',
    m: '(m|rn)', o: '[o0]', s: '[s5]', t: '[t7]',
  };
  return '(' + words.map(word => [...word]
    .map((c, i) => literalInitial && i === 0 ? c : lookalikes[c] ?? c)
    .join('[-_0-9]*')).join('|') + ')';
}

// Distinctive role names can also prefix or suffix a player's name. Keep the
// boundary on at least one side so "Badminton" does not match "admin".
const staffV2 = rolePatternV2([
  'admin', 'administrator', 'administration', 'sysadmin', 'superadmin',
  'moderator', 'moderation', 'gamemaster', 'support', 'security',
  'official', 'ohrana', 'okhrana', 'podderzhka', 'sapport', 'saport',
]);
// Short titles must stand alone or be separated from the player's name. Start
// them with a letter so generated hexadecimal IDs like Player_57AFF123 remain valid.
const tagV2 = rolePatternV2([
  'gm', 'mod', 'moder', 'adm', 'dev', 'developer', 'staff', 'owner', 'founder', 'operator',
  'root', 'superuser', 'webmaster', 'help', 'helper', 'helpdesk', 'system', 'systembot',
  'systemmessage', 'server', 'guard', 'cashier', 'manager',
], true);
const brandV2 = `(${rolePatternV2(['royal'])}[-_0-9]*)?`;
const identityV2 = rolePatternV2(['royal', 'mira', 'royalteam', 'royalclub', 'royalcasino', 'royalbot', 'mirabot']);
export const reservedNamePatternV2 = [
  `(^|[-_])[x0-9_-]*${brandV2}${staffV2}`,
  `${staffV2}[x0-9_-]*($|[-_])`,
  `(^|[-_])[-_0-9]*${brandV2}${tagV2}[-_0-9]*($|[-_])`,
  `^${identityV2}[-_0-9]*$`,
].join('|');

const format = new RegExp(playerNameV1.pattern);
const reserved = new RegExp(reservedNamePatternV2);
export const nameHint = 'От 3 до 16 символов. Начни с английской буквы. Можно добавлять цифры и ставить один знак _ или - между буквами и цифрами.';
export const nameTaken = 'Это имя уже занято. Выбери другое.';

export function playerNameError(value: string) {
  if (value.length < playerNameV1.min || value.length > playerNameV1.max)
    return { code: 'name_length', message: 'Игровое имя должно содержать от 3 до 16 символов.' };
  if (!format.test(value))
    return { code: 'name_characters', message: 'Начни с английской буквы. Используй только A-Z, a-z, 0-9 и одиночные знаки _ или - внутри имени.' };
  if (reserved.test(value.toLowerCase()))
    return { code: 'name_reserved', message: 'Это имя зарезервировано. Выбери другое.' };
  return undefined;
}
