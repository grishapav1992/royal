import { cashGamesShown } from '../network/apiBase';

/** USDT as a word of its own, also with the name of the old test network that some games still add. */
const UNIT = /(^|[^\p{L}\p{N}_])USDT(?: \(Nile\)| · (?:Nile|NILE))?(?![\p{L}\p{N}_])/gu;
/** «Игровой баланс» is the name of the balance that cannot be withdrawn. */
const PLAY_BALANCE = /(^|[^\p{L}\p{N}_])(игров(?:ой|ого|ому|ым|ом)|play) (баланс|balance)/giu;

/** A label of a game as it reads on the money of the cashier, which is counted in dollars. */
export function cashLabel(text: string): string {
  return text.replace(UNIT, '$1USD').replace(PLAY_BALANCE,
    (_label, before: string, play: string, balance: string) => before + (/^\p{Lu}/u.test(play) ? balance[0].toUpperCase() : balance[0]) + balance.slice(1));
}

const ATTRIBUTES = ['aria-label', 'title', 'placeholder'];
function attribute(element: Element, name: string) {
  const text = element.getAttribute(name); if (text === null) return;
  const label = cashLabel(text); if (label !== text) element.setAttribute(name, label);
}

/**
 * The games write their labels for the test balance: most of them hold the text in their own package, which is built and published
 * apart from this page. So the page corrects the labels where they are shown, before they are drawn, while the games use the money of the
 * cashier. roots: the game itself and its frame, never the chat, where the words belong to the players.
 * A page that turned back to the test balance shows the old labels again in the next game that is opened.
 * The answer stops it, for a window that is made anew each time.
 */
export function followGameLabels(wallet: EventTarget, roots: Element[]): () => void {
  let on = false;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') attribute(record.target as Element, record.attributeName!);
      else if (record.type === 'characterData') correct(record.target);
      else record.addedNodes.forEach(correct);
    }
  });
  const watch = (root: Node) => {
    correct(root);
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributeFilter: ATTRIBUTES });
  };
  // Some games draw in an inner page of their own. Its document may be there already, and may be replaced when it has loaded.
  const inner = (frame: HTMLIFrameElement) => { const page = on && frame.contentDocument?.documentElement; if (page) watch(page); };
  const loaded = (event: Event) => inner(event.currentTarget as HTMLIFrameElement);
  // By type and not by class: the elements of an inner page belong to the classes of that page.
  const correct = (root: Node) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node: Node | null = root; node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) { const text = node as Text, label = cashLabel(text.data); if (label !== text.data) text.data = label; }
      else if (node.nodeType === Node.ELEMENT_NODE) {
        for (const name of ATTRIBUTES) attribute(node as Element, name);
        if (node.nodeName === 'IFRAME') { node.addEventListener('load', loaded); inner(node as HTMLIFrameElement); }
      }
    }
  };
  const follow = () => {
    if (on === cashGamesShown()) return;
    on = !on;
    if (on) roots.forEach(watch); else observer.disconnect();
  };
  wallet.addEventListener('change', follow); follow();
  return () => { on = false; wallet.removeEventListener('change', follow); observer.disconnect(); };
}
