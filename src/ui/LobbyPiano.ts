import { t as translateText, tr } from './floor2En';
import { PIANO_NOTES, type ActivitiesState, type PianoNote } from '../shared/activities';
import type { ActivityHostContext } from '../modules/ActivityHostContract';
import type { PlayerView } from '../shared/world';
import { gameAudio } from '../game/GameAudio';
import '../table-games.css';

const keyNotes='awsedftgyhujkolp;';
const keyCodes=Array.from(keyNotes,k=>k===';'?'Semicolon':'Key'+k.toUpperCase());
const noteNames=[translateText('До'),translateText('До♯'),translateText('Ре'),translateText('Ре♯'),translateText('Ми'),translateText('Фа'),translateText('Фа♯'),translateText('Соль'),translateText('Соль♯'),translateText('Ля'),translateText('Ля♯'),translateText('Си')];

/** Shared room instrument. Notes use the room connection, without a game session. */
export class LobbyPiano {
  private piano: HTMLElement;
  private held = new Set<number>();
  private events = new AbortController();

  constructor(host: HTMLElement, private dialog: HTMLDialogElement, private context: ActivityHostContext) {
    dialog.setAttribute('aria-labelledby', 'shared-title');
    host.innerHTML = translateText('<div class="shared-top"><h2 id="shared-title">Рояль</h2><button type="button" class="icon-button" id="shared-close" aria-label="Закрыть">×</button></div><div id="piano-keys" class="piano-keys"></div><div class="shared-actions"></div>');
    host.querySelector<HTMLButtonElement>('#shared-close')!.onclick = () => dialog.close();
    gameAudio.addSettingsButton(host.querySelector<HTMLElement>('.shared-actions')!);
    this.piano = host.querySelector('#piano-keys')!;
    this.piano.innerHTML=PIANO_NOTES.map(note=>tr`<button type="button" data-note="${note}" aria-label="Нота ${noteNames[note%12]} ${Math.floor(note/12)-1}" class="${[1,3,6,8,10].includes(note%12)?'black-key':'white-key'}"></button>`).join('');
    this.piano.querySelectorAll<HTMLButtonElement>('[data-note]').forEach(button=>{
      button.addEventListener('pointerdown',e=>{e.preventDefault();button.setPointerCapture(e.pointerId);this.note(Number(button.dataset.note),true);});
      for(const event of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(event,()=>this.note(Number(button.dataset.note),false));
    });
    const {signal} = this.events;
    for (const event of ['keydown', 'keyup'] as const) {
      document.addEventListener(event, e => {
        if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || (e.target as Element)?.closest?.('input,textarea,[contenteditable=true]')) return;
        const index = keyCodes.indexOf(e.code);
        if (index >= 0) { e.preventDefault(); this.note(60 + index, event === 'keydown'); }
      }, {signal});
    }
    window.addEventListener('blur', () => this.release(), {signal});
  }

  update(state: ActivitiesState) {
    const playing = state.pianist === this.context.self;
    if (!playing) this.release();
    this.piano.querySelectorAll('button').forEach(button => button.disabled = !playing);
  }
  updatePlayers(_players: PlayerView[], _self: string) { this.update(this.context.state); }
  receive(note: PianoNote) {
    this.piano.querySelector('[data-note="' + note.note + '"]')?.classList.toggle('pressed',
      note.player === this.context.self ? this.held.has(note.note) : note.down);
  }
  private note(note: number, down: boolean) {
    if (down) {
      if (!this.dialog.open || this.context.state.pianist !== this.context.self || this.held.has(note) || this.held.size >= 8) return;
      this.held.add(note);
    } else if (!this.held.delete(note)) return;
    this.piano.querySelector('[data-note="' + note + '"]')?.classList.toggle('pressed', down);
    this.context.pianoAudio.note(note, down);
    this.context.send({type:'note', note, down});
  }
  private release() { for (const note of this.held) this.note(note, false); }
  getState() { return undefined; }
  hallChanged() { this.release(); }
  destroy() { this.events.abort(); this.release(); }
}
