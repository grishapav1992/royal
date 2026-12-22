import { language, t as hostText, tr as hostTemplate } from '../i18n/index';

/**
 * Text helpers with an own dictionary for views that are built into game packages. The host dictionary is reached
 * through the host bridge and is not bundled, so the strings of such a view live next to it and win over the host.
 */
export function moduleText(english: Record<string, string>) {
  const own = (key: string) => Object.hasOwn(english, key);
  const swap = (part: string) => { const key = part.trim(); return key && own(key) ? part.replace(key, () => english[key]!) : part; };
  /** Same contract as the host t(): fixed source text only, never player names or chat messages. */
  const t = (source: string): string => {
    if (language !== 'en') return hostText(source);
    if (!/[<>"]/.test(source)) return own(source.trim()) ? swap(source) : hostText(source);
    return hostText(source.replace(/[^<>"'\n]+/g, swap));
  };
  const tr = (parts: TemplateStringsArray, ...values: unknown[]): string => {
    if (language !== 'en') return hostTemplate(parts, ...values);
    if (parts.some(part => /[<>]/.test(part))) return parts.map((part, i) => t(part) + (i < values.length ? String(values[i]) : '')).join('');
    const key = parts.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('');
    if (!own(key.trim())) return hostTemplate(parts, ...values);
    return swap(key).replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));
  };
  return { t, tr };
}
