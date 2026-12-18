import { t as translateText } from '../i18n/index';
import './card-games.css';

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** One card face for every card table. `value` is a rank followed by a suit sign, for example "10♥". */
export function cardFace(value?: string, className = '', label = ''): string {
  if (!value) return `<span class="rc-card back ${className}" role="img" aria-label="${escape(label || translateText('Закрытая карта'))}"></span>`;
  const suit = value.slice(-1), rank = escape(value.slice(0, -1)), red = suit === '♥' || suit === '♦';
  const corner = `<b>${rank}</b><i>${suit}</i>`;
  return `<span class="rc-card ${red ? 'red' : ''} ${className}" role="img" aria-label="${escape(label ? `${label}: ${value}` : value)}"><span class="ix" aria-hidden="true">${corner}</span><span class="pip" aria-hidden="true">${suit}</span><span class="ix b" aria-hidden="true">${corner}</span></span>`;
}

export const chipClass = (units: string | number) => ({ 1000: 'v10', 5000: 'v50', 10000: 'v100', 50000: 'v500' } as Record<number, string>)[Number(units)] ?? 'v10';
