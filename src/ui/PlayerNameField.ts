import { t } from '../i18n';
import { checkPlayerName } from '../network/AccountClient';
import { nameHint, nameTaken, playerNameError } from '../shared/playerName';
import './player-name-field.css';

export function playerNameField(id: string) {
  return `<input id="${id}" name="nickname" autocomplete="nickname" autocapitalize="none" autocorrect="off"
      spellcheck="false" maxlength="48" required aria-describedby="${id}-hint ${id}-status" placeholder="Night_Wolf7">
    <small id="${id}-hint" class="name-hint">${t(nameHint)}</small>
    <small id="${id}-status" class="name-status" role="status" hidden></small>`;
}

/** Availability is a hint. Only the write can claim a name. */
export function bindPlayerName(host: HTMLElement, id: string, error: HTMLElement) {
  const input = host.querySelector<HTMLInputElement>('#' + id)!;
  const status = host.querySelector<HTMLElement>('#' + id + '-status')!;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;
  let current = '';

  function clear() {
    revision++;
    clearTimeout(timer);
    status.hidden = true;
    input.removeAttribute('aria-invalid');
  }
  function show(message: string, invalid: boolean) {
    status.textContent = t(message);
    status.hidden = false;
    status.dataset.state = invalid ? 'invalid' : 'available';
    if (invalid) input.setAttribute('aria-invalid', 'true');
  }

  input.addEventListener('input', () => {
    clear();
    error.hidden = true;
    const value = input.value;
    if (value === current || !value) return;
    const problem = playerNameError(value);
    if (problem) return show(problem.message, true);
    const request = revision;
    timer = setTimeout(async () => {
      try {
        const free = await checkPlayerName(value);
        if (request === revision) show(free ? 'Имя свободно' : nameTaken, !free);
      } catch { /* The player can still try to save. */ }
    }, 350);
  });
  return {
    reset(name: string) {
      clear();
      current = input.value = name;
    },
    read() {
      clear();
      const problem = playerNameError(input.value);
      if (problem) {
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        throw new Error(t(problem.message));
      }
      return input.value;
    },
  };
}
