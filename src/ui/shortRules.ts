import {language} from '../i18n/index';
import {stakeRulesHtml} from './stakeRules';
import './short-rules.css';

/** Russian and English wording. It travels with the package, so an older host dictionary never lacks it. */
export type RuleText = readonly [ru: string, en: string];

/**
 * One look for every game: three or four short lines, the paytable, then folded details.
 * Texts and markup come from trusted game adapters only.
 */
export function shortRulesHtml(options: {steps: readonly RuleText[]; tableHtml?: string; more?: readonly RuleText[]; moreHtml?: string}, en = language === 'en') {
  const say = ([ru, english]: RuleText) => en ? english : ru;
  return `<ul class="short-rules">${options.steps.map(step => `<li>${say(step)}</li>`).join('')}</ul>${options.tableHtml ?? ''}`
    + `<details class="short-rules-more"><summary>${en ? 'More' : 'Подробнее'}</summary>${(options.more ?? []).map(line => `<p>${say(line)}</p>`).join('')}${stakeRulesHtml(en)}${options.moreHtml ?? ''}</details>`;
}
