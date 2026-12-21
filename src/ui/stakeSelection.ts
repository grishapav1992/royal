import {parseGameStake, validGameStake, gameBetCents, DEFAULT_MAX_GAME_STAKE_CENTS, MAX_GAME_STAKE_CENTS} from '../shared/gameStakes';

interface StakeField { input: HTMLInputElement; current: string; maximum: number; }
const fields = new WeakMap<HTMLSelectElement, StakeField>();
const guarded = new WeakSet<HTMLElement>();
const drafts = new WeakMap<Document, {input: HTMLInputElement; key: string}>();
function gameHost() {
  return (globalThis as unknown as Record<symbol,{manualStakes?:1; royalStakeLimit?:1; riskStakeMaximum?:(gameId:string)=>number|undefined}>)[Symbol.for('royal.game-host.v1')];
}

export function stakeFieldMaximum(maximumCents?: number): number {
  const host = gameHost();
  return maximumCents ?? (!host || host.royalStakeLimit === 1 ? MAX_GAME_STAKE_CENTS : DEFAULT_MAX_GAME_STAKE_CENTS);
}
function wagerButton(target: Element) {
  const button=target.closest('button');
  return button&&Array.from(button.attributes).some(attribute=>(attribute.name==='id'||attribute.name.startsWith('data-'))
    && /(?:^|-)(?:spin|play|fight|shoot|start|auto|autoplay|buy|drop|primary)(?:$|-)/i.test(attribute.name+'-'+attribute.value));
}

/** Invalid drafts never silently submit the last valid amount. */
export function validStakeDraft(root: HTMLElement, report = false): boolean {
  const invalid = Array.from(root.querySelectorAll<HTMLInputElement>('input[data-manual-stake]'))
    .find(input => !input.disabled && !input.checkValidity());
  if (invalid && report) invalid.reportValidity();
  return !invalid;
}

const stakeAmount = (cents: number, en: boolean) => (cents / 100).toFixed(2).replace('.', en ? '.' : ',');
const stakeTitle = (cents: number, en: boolean) => en ? `0.10 to ${stakeAmount(cents, en)} USDT, in steps of 0.01` : `От 0,10 до ${stakeAmount(cents, en)} USDT с шагом 0,01`;

/** Номер игры записан в окне хоста. Игра во фрейме находит его снаружи, у своего фрейма. */
function moduleGameId(select: HTMLSelectElement) {
  const owner = select.closest('[data-game-module-id]') ?? select.ownerDocument.defaultView?.frameElement?.closest('[data-game-module-id]');
  return owner?.getAttribute('data-game-module-id');
}

/** Лимит казино для игры, в которой стоит выбор ставки: меньше общего предела, если казино его снизило. Его же соблюдают кнопки «+» и «−». */
export function selectStakeMaximum(select: HTMLSelectElement, maximumCents = stakeFieldMaximum()): number {
  const gameId = moduleGameId(select);
  const limit = gameId ? gameHost()?.riskStakeMaximum?.(gameId) : undefined;
  return limit !== undefined && Number.isSafeInteger(limit) && limit >= 10 ? Math.min(maximumCents, limit) : maximumCents;
}

function fieldFor(select: HTMLSelectElement, scale: number, locked: boolean, maximumCents: number): StakeField {
  const doc = select.ownerDocument;
  if (locked) drafts.delete(doc);
  const existing = fields.get(select);
  if (existing) return existing;
  const en = doc.documentElement.lang.startsWith('en');
  const identity = select.id || select.name || Array.from(select.attributes).filter(a=>a.name.startsWith('data-')).map(a=>a.name+'='+a.value).join('|') || 'stake';
  const key = (select.closest('[data-game-module-id]')?.getAttribute('data-game-module-id') ?? doc.title)+':'+scale+':'+identity;
  const wrapper = doc.createElement('span'), input = doc.createElement('input'), caret = doc.createElement('span');
  wrapper.dataset.stakeField = 'true';
  wrapper.style.cssText = 'display:inline-flex;align-items:stretch;min-width:76px;max-width:100%;position:relative;vertical-align:middle;';
  const style = doc.defaultView!.getComputedStyle(select);
  if(style.opacity==='0'&&style.position==='absolute'){
    const display=select.previousElementSibling;
    if(display instanceof doc.defaultView!.HTMLElement&&['STRONG','OUTPUT'].includes(display.tagName))display.style.display='none';
  }
  wrapper.style.flex = '1 1 auto'; wrapper.style.width = style.width;
  wrapper.style.background = style.backgroundColor; wrapper.style.borderRadius = style.borderRadius;
  input.type = 'text'; input.inputMode = 'decimal'; input.required = true; input.maxLength = 12;
  input.autocomplete = 'off'; input.spellcheck = false; input.dataset.manualStake = 'true';
  input.setAttribute('aria-label', select.getAttribute('aria-label') || (en ? 'Total stake, USDT' : 'Общая ставка, USDT'));
  input.title = stakeTitle(maximumCents, en);
  input.style.cssText = 'box-sizing:border-box;flex:1 1 0;min-width:0;width:0;margin:0;padding:4px 2px;color:inherit;background:transparent;border:1px solid transparent;border-radius:inherit;';
  input.style.font = style.font; input.style.color = style.color;
  if(select.id){input.id=select.id+'-manual';for(const label of Array.from(select.labels??[]))if(label.htmlFor===select.id)label.htmlFor=input.id;}
  caret.textContent='▾';caret.setAttribute('aria-hidden','true');
  caret.style.cssText='position:absolute;right:2px;top:50%;transform:translateY(-50%);width:20px;text-align:center;pointer-events:none;border-radius:3px;';caret.style.color=style.color;
  select.before(wrapper); wrapper.append(input, select, caret);
  select.style.setProperty('flex', '0 0 24px'); select.style.setProperty('width', '24px');
  select.style.setProperty('min-width', '0'); select.style.setProperty('padding-inline', '0');
  select.style.setProperty('position','static');select.style.setProperty('opacity','0');
  select.style.setProperty('inset','auto');select.style.setProperty('height','auto');
  select.setAttribute('aria-label', en ? 'Quick stakes' : 'Быстрый выбор ставки');
  const field: StakeField = {input, current: '', maximum: maximumCents}; fields.set(select, field);
  input.addEventListener('focus',()=>drafts.set(doc,{input,key}));
  input.addEventListener('input', () => {
    if(input.disabled||input.readOnly)return;
    const maximum = stakeAmount(field.maximum, en), cents = parseGameStake(input.value, field.maximum), message = en
      ? `Enter a stake from 0.10 to ${maximum}, with at most two decimal places.`
      : `Введи ставку от 0,10 до ${maximum}, не больше двух знаков после запятой.`;
    input.setCustomValidity(cents === undefined ? message : '');
    input.setAttribute('aria-invalid', String(cents === undefined));
    input.style.borderColor = cents === undefined ? '#ff7979' : 'transparent';
    if (cents === undefined) return;
    const value = String(Number(cents) * scale / 100);
    setOption(select, value, false, scale); select.value = value;
    select.dispatchEvent(new doc.defaultView!.Event('change', {bubbles: true}));
  });
  select.addEventListener('change', () => {
    if (doc.activeElement === input) return;
    input.setCustomValidity(''); input.setAttribute('aria-invalid', 'false'); input.style.borderColor = 'transparent';
    input.value = (Number(select.value) / scale).toFixed(2);
  });
  select.addEventListener('focus',()=>{caret.style.outline='2px solid currentColor';});
  select.addEventListener('blur',()=>{caret.style.outline='';});
  input.addEventListener('blur', () => queueMicrotask(() => {
    if (!input.isConnected || doc.activeElement === input) return;
    if (input.checkValidity()) input.value = (Number(select.value) / scale).toFixed(2);
    if (drafts.get(doc)?.input === input) drafts.delete(doc);
  }));
  // A game can move this control into a settings dialog in the same document.
  const root = doc.body;
  if (!guarded.has(root)) {
    guarded.add(root);
    root.addEventListener('pointerdown',event=>{if(drafts.get(doc)?.input!==event.target)drafts.delete(doc);},true);
    root.addEventListener('click', event => {
      if (wagerButton(event.target as Element) && !validStakeDraft(root, true)) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') drafts.delete(doc);
      if (event.code === 'Space' && !(event.target instanceof doc.defaultView!.HTMLInputElement)
        && !(event.target instanceof doc.defaultView!.HTMLSelectElement) && !validStakeDraft(root, true)) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
  }
  // Some games replace controls during a render, including while a player types.
  const previous = drafts.get(doc);
  if (previous && !previous.input.isConnected) {
    drafts.delete(doc);
    if (!locked && previous.key === key && doc.hasFocus() && doc.activeElement === doc.body) {
      input.value = previous.input.value;
      input.setCustomValidity(previous.input.validationMessage);
      input.setAttribute('aria-invalid',previous.input.getAttribute('aria-invalid') ?? 'false');
      input.style.borderColor = previous.input.style.borderColor;
      input.focus({preventScroll:true});
      input.setSelectionRange(previous.input.selectionStart,previous.input.selectionEnd);
    }
  }
  return field;
}

function setOption(select: HTMLSelectElement, value: string, historical: boolean, scale: number) {
  select.querySelector('[data-extra-stake]')?.remove();
  if (!Array.from(select.options).some(option => option.value === value)) {
    const option = select.ownerDocument.createElement('option'); option.value = value;
    option.textContent = (Number(value) / scale).toFixed(2) + ' USDT'; option.disabled = historical;
    if(historical)option.dataset.historicalStake='true';
    option.dataset.extraStake = 'true'; select.append(option);
  }
}

/** Presets and manual input share the accepted stake and the existing operation transport. */
export function syncStakeSelect(select: HTMLSelectElement, current: string, values: readonly (string | number)[], locked: boolean, scale = 100, gameMaximumCents = stakeFieldMaximum()): string {
  const maximumCents = selectStakeMaximum(select, gameMaximumCents);
  const choices = values.map(String).filter(value => (gameBetCents(Number(value) / scale) ?? Infinity) <= maximumCents), cents = scale === 100 ? current : String(gameBetCents(Number(current)));
  const allowed = validGameStake(cents, maximumCents), value = !locked && !allowed && !choices.includes(current) ? choices[0] : current;
  setOption(select, value, locked && !allowed, scale);
  for (const option of Array.from(select.options)) {
    option.hidden = option.value !== value && (gameBetCents(Number(option.value) / scale) ?? Infinity) > maximumCents;
  }
  select.value = value; select.disabled = locked;
  const field = fieldFor(select, scale, locked, maximumCents); field.input.disabled = locked;
  if (field.maximum !== maximumCents) { field.maximum = maximumCents; field.input.title = stakeTitle(maximumCents, select.ownerDocument.documentElement.lang.startsWith('en')); }
  const host = gameHost();
  field.input.readOnly = !!host && host.manualStakes !== 1;
  if(field.input.readOnly)field.input.title='Обнови страницу сайта, чтобы вводить свою ставку. / Refresh the page to enter a custom stake.';
  if (select.ownerDocument.activeElement !== field.input && (field.current !== value || locked)) {
    field.input.value = (Number(value) / scale).toFixed(2);
    field.input.setCustomValidity(''); field.input.setAttribute('aria-invalid', 'false'); field.input.style.borderColor = 'transparent';
  }
  field.current = value;
  return value;
}
