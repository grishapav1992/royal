import { language, t as hostT } from '../../src/i18n/index';
import { MIRA_BAR_EN } from './en';

const english = language === 'en';
const fill = (text: string, values: readonly unknown[]) => text.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)]));

/** Module text: the «Бар Миры» dictionary first, then the shared host dictionary. */
export function t(source: string): string {
  if (!english) return source;
  return Object.hasOwn(MIRA_BAR_EN, source) ? MIRA_BAR_EN[source] : hostT(source);
}

/** Template text with values kept outside translation. Keys use {0}, {1} in place of the values. */
export function tr(parts: TemplateStringsArray, ...values: unknown[]): string {
  if (english) {
    const key = parts.map((part, i) => part + (i < values.length ? `{${i}}` : '')).join('');
    if (Object.hasOwn(MIRA_BAR_EN, key)) return fill(MIRA_BAR_EN[key], values);
  }
  return parts.map((part, i) => t(part) + (i < values.length ? String(values[i]) : '')).join('');
}
