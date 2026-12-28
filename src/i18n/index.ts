import { english } from './en';
import { plainMoney } from './plainMoney';

export type Language = 'ru' | 'en';
/** The former key 'royal-language' was written on every visit, so its value says nothing about a choice of the player. */
export const LANGUAGE_KEY = 'royal-language-choice';

export function resolveLanguage(url: string, saved?: string | null): Language {
  const requested = new URL(url).searchParams.get('lang');
  return requested === 'en' || requested === 'ru' ? requested : saved === 'ru' ? 'ru' : 'en';
}

/** A page written in one language names it itself; neither the choice of the player nor the address changes it. */
function fixedLanguage(): Language | undefined {
  const value = typeof document === 'undefined' ? undefined : document.documentElement.dataset.language;
  return value === 'ru' || value === 'en' ? value : undefined;
}

function initialLanguage(): Language {
  // The server writes its own texts in Russian and the client translates them.
  if (typeof window === 'undefined') return 'ru';
  // The cabinet of the administrators is written in Russian only: <html data-language="ru"> in admin.html.
  const fixed = fixedLanguage();
  if (fixed) return fixed;
  let saved: string | null = null;
  try { saved = localStorage.getItem(LANGUAGE_KEY); } catch { /* URL selection also works without storage. */ }
  return resolveLanguage(location.href, saved);
}

export const language = initialLanguage();
export const locale = language === 'en' ? 'en-US' : 'ru-RU';
const russian = /[А-Яа-яЁё]/;
const own = (key: string) => Object.hasOwn(english, key);

function exact(source: string): string | undefined {
  const key = source.trim();
  if (!own(key)) return undefined;
  return source.slice(0, source.length - source.trimStart().length) + english[key] + source.slice(source.trimEnd().length);
}

/** Translate fixed source text only. Never pass player names or chat messages here. */
export function t(source: string): string {
  if (language !== 'en') return plainMoney(source);
  if (!russian.test(source)) return source;
  const translated = exact(source);
  if (translated !== undefined) return translated;
  // Markup comes from source literals; dynamic template values are handled separately by tr.
  if (/[<>]/.test(source)) return source.replace(/[^<>"'\n]+/g, part => exact(part) ?? part);
  return translateMessage(source);
}

/** Keep interpolated values outside the translation process, including user content. */
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  if (language === 'en' && !parts.some(part => /[<>]/.test(part))) {
    const key = parts.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('');
    if (own(key.trim())) {
      const translated = exact(key)!;
      return translated.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
    }
  }
  return parts.map((part, i) => t(part) + (i < values.length ? String(values[i]) : '')).join('');
}

const escapePattern = (source: string) => source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
type Patterns = { size: number; messages: { pattern: RegExp; value: string; slots: number[] }[]; fragment: RegExp; translated: Set<string>; translatedPatterns: RegExp[] };
let patterns: Patterns | undefined;
/**
 * Patterns of the dictionary, built on first use and again after more keys are added: dictionaries of separate screens
 * (cashierEn.ts, paymentMethodsEn.ts) add their keys when their module loads, after this module.
 */
function dictionary(): Patterns {
  const size = Object.keys(english).length;
  if (patterns?.size === size) return patterns;
  const messages = Object.entries(english).filter(([key]) => /\{\d+\}/.test(key)).map(([key, value]) => {
    const slots: number[] = [];
    let expression = '', position = 0;
    for (const match of key.matchAll(/\{(\d+)\}/g)) {
      expression += escapePattern(key.slice(position, match.index)) + '(.*?)';
      slots.push(Number(match[1])); position = match.index! + match[0].length;
    }
    expression += escapePattern(key.slice(position));
    return { pattern: new RegExp('^' + expression + '$', 's'), value, slots };
  });
  const fragments = Object.keys(english).filter(key => !/[<>{}\n]/.test(key) && russian.test(key)).sort((a, b) => b.length - a.length);
  const translatedPatterns = Object.values(english).filter(value => /\{\d+\}/.test(value))
    .map(value => new RegExp('^' + value.split(/\{\d+\}/).map(escapePattern).join('.*?') + '$', 's'));
  patterns = { size, messages, fragment: new RegExp(fragments.map(escapePattern).join('|'), 'gu'), translated: new Set(Object.values(english)), translatedPatterns };
  return patterns;
}

/** Сумма в долларах, записанная по-русски ("$2 000,50"), в английской записи ("$2,000.50"). Другие значения не меняются. */
function englishMoney(value: string): string {
  const money = value.match(/^([−-]?)\$(\d{1,3}(?:[\s\u00a0\u202f]\d{3})*),(\d{2})$/u);
  return money ? `${money[1]}$${money[2].replace(/[\s\u00a0\u202f]/gu, ',')}.${money[3]}` : value;
}

function matchMessage(source: string): string | undefined {
  for (const { pattern, value, slots } of dictionary().messages) {
    const match = source.match(pattern);
    if (match) return value.replace(/\{(\d+)\}/g, (_, index) => englishMoney(match[slots.indexOf(Number(index)) + 1] ?? ''));
  }
  return undefined;
}

/** Localize known server notices without changing stored sessions or payment data. */
export function translateMessage(source: string): string {
  if (language !== 'en') return plainMoney(source);
  if (!russian.test(source)) return source;
  const translated = exact(source);
  if (translated !== undefined) return translated;
  const message = matchMessage(source);
  if (message !== undefined) return message;
  return source.replace(dictionary().fragment, (match, offset: number) => {
    const before = source[offset - 1] ?? '', after = source[offset + match.length] ?? '';
    if (russian.test(before) && russian.test(match[0]) || russian.test(after) && russian.test(match.at(-1)!)) return match;
    return english[match];
  });
}

export function isUserMessage(message: string): boolean {
  if (russian.test(message) || own(message.trim())) return true;
  const { translated, translatedPatterns } = dictionary();
  return translated.has(message.trim()) || translatedPatterns.some(pattern => pattern.test(message.trim()));
}

export function installLanguageSwitcher(host: HTMLElement): void {
  const label = document.createElement('label'); label.className = 'language-switcher';
  const caption = document.createElement('span'); caption.className = 'language-caption'; caption.textContent = language === 'en' ? 'Language' : 'Язык';
  const select = document.createElement('select'); select.name = 'language'; select.setAttribute('aria-label', caption.textContent);
  for (const [value, name] of [['ru', 'Русский'], ['en', 'English']]) {
    const option = document.createElement('option'); option.value = value; option.textContent = name; option.selected = value === language; select.append(option);
  }
  select.addEventListener('change', () => {
    const next = select.value === 'en' ? 'en' : 'ru';
    try { localStorage.setItem(LANGUAGE_KEY, next); } catch { /* The URL preserves the selection. */ }
    const url = new URL(location.href); url.searchParams.set('lang', next);
    // Keep the hall recovery state on the current history entry.
    history.replaceState(history.state, '', url);
    location.reload();
  });
  label.append(caption, select); host.append(label);
}

if (typeof document !== 'undefined' && !fixedLanguage()) {
  document.documentElement.lang = language;
  document.title = language === 'en' ? 'Royal • Arcade Club' : 'Рояль • Аркадный клуб';
  document.querySelector('meta[name="description"]')?.setAttribute('content', language === 'en'
    ? 'Royal: a social arcade club. Explore the floors, meet other players and discover the games.'
    : 'Рояль: аркадный клуб. Исследуй этажи, знакомься с игроками и открывай игры.');
  // Only a choice is remembered: the switcher, or a link that names the language.
  if (new URL(location.href).searchParams.get('lang') === language) {
    try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* Storage is optional. */ }
  }
}
