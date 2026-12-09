import { language, t as hostT } from '../../src/i18n/index';
import { THUNDER_EN } from './en';

const english = language === 'en';
const fill = (text: string, values: readonly unknown[]) => text.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));

/** Module text: the «Чертог грома» dictionary first, then the shared host dictionary. */
export function t(source: string): string {
  if (!english) return source;
  return Object.hasOwn(THUNDER_EN, source) ? THUNDER_EN[source] : hostT(source);
}

/** Template text with values kept outside translation. Keys use {0}, {1} in place of the values. */
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  if (english) {
    const key = parts.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('');
    if (Object.hasOwn(THUNDER_EN, key)) return fill(THUNDER_EN[key], values);
  }
  return parts.map((part, i) => t(part) + (i < values.length ? String(values[i]) : '')).join('');
}
