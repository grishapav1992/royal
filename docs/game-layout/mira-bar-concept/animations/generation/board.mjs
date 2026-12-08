// Builds the canvas board with Mira's live portrait and every frame of the four outfits.
// node board.mjs > Animations.dc.html
import fs from 'node:fs';
const blobs = JSON.parse(fs.readFileSync(new URL('./blobs.json', import.meta.url)));
const OUTFITS = [
  ['dress', 'Платье и фартук', 'Обычная игра'],
  ['noapron', 'Без фартука', 'Бонус, 3 ингредиента'],
  ['lowered', 'Платье спущено', 'Бонус, 6 ингредиентов'],
  ['lingerie', 'Бельё', 'Бонус, 9 ингредиентов'],
];
const REACTIONS = [
  ['smile', 'Улыбка', 'бокал'], ['smirk', 'Усмешка', 'бокал'], ['wink', 'Подмигивает', 'бокал'], ['brow', 'Бровь', 'бокал'],
  ['laugh', 'Смех', 'бокал'], ['freeLaugh', 'Смех', 'без бокала'], ['cold', 'Холодно', 'руки скрещены'],
  ['eyeroll', 'Закатывает глаза', 'бокал'], ['freeHips', 'Руки в боки', 'без бокала'],
  ['think', 'Думает', 'бокал'], ['freeThink', 'Думает', 'без бокала'],
  ['sympathy', 'Сочувствие', 'бокал'], ['freeSympathy', 'Сочувствие', 'без бокала'],
  ['surprise', 'Удивление', 'бокал'], ['freeSurprise', 'Удивление', 'без бокала'],
];
const SERVICE = [['blink', 'Моргание', 'сам, раз в 3-5 с'], ['talkA', 'Речь 1', 'пока печатает ответ'], ['talkB', 'Речь 2', 'пока печатает ответ']];
const frames = {};
for (const [o] of OUTFITS) {
  frames[o] = {};
  for (const [f] of [['base'], ...SERVICE, ...REACTIONS]) {
    const id = blobs[`${o}-${f}`];
    if (!id) throw new Error(`no blob for ${o}-${f}`);
    frames[o][f] = '/_blob/' + id;
  }
}
const data = JSON.stringify({ OUTFITS, REACTIONS, SERVICE, frames });
process.stdout.write(`<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Мира: реакции и анимации в четырёх образах</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@700;800&amp;family=Manrope:wght@400;600;700;800&amp;display=swap" rel="stylesheet">
<style>
body{margin:0}
button{font-family:inherit;cursor:pointer}
</style>
</helmet>
<div style="width:1760px;height:800px;box-sizing:border-box;padding:26px 30px;display:flex;gap:28px;font-family:Manrope,system-ui,sans-serif;color:#f6ead2;background:#2a1520;border-radius:18px">
  <div style="width:400px;flex-shrink:0;display:flex;flex-direction:column;gap:10px">
    <div style="position:relative;width:400px;height:600px;border-radius:16px;overflow:hidden;border:2px solid #e8c46a;background:#f3e6cf">
      <sc-for list="{{layers}}" as="l" hint-placeholder-count="19">
        <img src="{{l.src}}" alt="{{l.alt}}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:{{l.opacity}};transition:opacity {{l.fade}}">
      </sc-for>
      <div style="position:absolute;left:12px;top:12px;padding:4px 10px;border-radius:999px;background:rgba(42,21,32,0.82);font-size:12px;font-weight:700;color:#e8c46a">{{status}}</div>
    </div>
    <div style="display:flex;gap:8px">
      <button onClick="{{toggleTalk}}" style="flex-grow:1;padding:10px 12px;border-radius:12px;border:2px solid #e8c46a;background:{{talkBg}};color:{{talkColor}};font-size:14px;font-weight:800">{{talkLabel}}</button>
    </div>
    <div style="font-size:12px;line-height:1.4;color:#cdb89a">Нажмите на любой кадр справа: Мира покажет реакцию 2,5 секунды и вернётся в обычную позу. Моргает сама.</div>
  </div>
  <div style="flex-grow:1;min-width:0;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:20px">
      <div>
        <div style="font-size:12px;font-weight:700;letter-spacing:1px;color:#cdb89a">ПОРТРЕТ В ОКНЕ РАЗГОВОРА · {{outfitNote}}</div>
        <h1 style="margin:6px 0 0;font-family:'Playfair Display',serif;font-size:30px;font-weight:800;color:#e8c46a">Реакции и анимации Миры</h1>
      </div>
      <div style="display:flex;gap:8px">
        <sc-for list="{{outfits}}" as="o" hint-placeholder-count="4">
          <button onClick="{{o.pick}}" style="padding:8px 14px;border-radius:12px;border:2px solid {{o.border}};background:{{o.bg}};color:#f6ead2;font-size:13px;font-weight:700">{{o.title}}</button>
        </sc-for>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:repeat(9,minmax(0,1fr));gap:10px">
      <sc-for list="{{tiles}}" as="t" hint-placeholder-count="18">
        <button onClick="{{t.play}}" aria-label="{{t.title}}" style="display:flex;flex-direction:column;gap:4px;padding:6px;border-radius:12px;border:2px solid {{t.border}};background:{{t.bg}};color:#f6ead2;text-align:left">
          <img src="{{t.src}}" alt="" style="width:100%;aspect-ratio:2/3;object-fit:cover;border-radius:8px">
          <span style="font-size:12px;font-weight:800;color:#e8c46a;line-height:1.2">{{t.title}}</span>
          <span style="font-size:11px;color:#cdb89a;line-height:1.2">{{t.note}}</span>
        </button>
      </sc-for>
    </div>
    <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 24px;font-size:13px;line-height:1.45;color:#e6d8c4">
      <div><b style="color:#e8c46a">Кадры совмещены с позой.</b> Рамка, масштаб и фигура совпадают, меняется только лицо или руки.</div>
      <div><b style="color:#e8c46a">Бокал не везде.</b> Смех, раздумье, удивление, сочувствие и «руки в боки» есть и без бокала.</div>
      <div><b style="color:#e8c46a">Реакцию выбирает ИИ</b> полем emotion в ответе, игра сама подставляет кадр и снимает его через 2,5 с.</div>
    </div>
  </div>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1760,"height":800}}'>
const DATA = ${data};
class Component extends DCLogic {
  componentDidMount() {
    this.blinkTimer = setInterval(() => {
      this.setState({ blink: true });
      setTimeout(() => this.setState({ blink: false }), 150);
    }, 3800);
    this.talkTimer = setInterval(() => {
      const s = this.state || {};
      if (s.talking) this.setState({ mouth: ((s.mouth || 0) + 1) % 3 });
    }, 140);
  }
  componentWillUnmount() {
    clearInterval(this.blinkTimer); clearInterval(this.talkTimer); clearTimeout(this.reactTimer);
  }
  play(face) {
    clearTimeout(this.reactTimer);
    this.setState({ face });
    this.reactTimer = setTimeout(() => this.setState({ face: null }), 2500);
  }
  renderVals() {
    const s = this.state || {};
    const outfit = s.outfit || 'dress';
    const f = DATA.frames[outfit];
    const talking = !!s.talking;
    let shown = 'base';
    if (s.face) shown = s.face;
    else if (talking && s.mouth) shown = s.mouth === 1 ? 'talkA' : 'talkB';
    else if (s.blink) shown = 'blink';
    const all = [['base', 'Обычная поза', ''], ...DATA.SERVICE, ...DATA.REACTIONS];
    const label = all.find(r => r[0] === shown);
    const o = DATA.OUTFITS.find(x => x[0] === outfit);
    return {
      layers: all.map(([k, t]) => ({ src: f[k], alt: k === shown ? 'Мира: ' + t : '', opacity: k === shown ? 1 : 0, fade: (k === 'blink' || k.startsWith('talk') || shown === 'blink' || shown.startsWith('talk')) ? '0s' : '0.18s' })),
      status: label[1] + (label[2] ? ', ' + label[2] : ''),
      outfitNote: o[2].toUpperCase(),
      talkLabel: talking ? 'Замолчать' : 'Говорить',
      talkBg: talking ? '#e8c46a' : 'transparent',
      talkColor: talking ? '#2a1520' : '#e8c46a',
      toggleTalk: () => this.setState({ talking: !talking, mouth: 0 }),
      outfits: DATA.OUTFITS.map(([k, t]) => ({ title: t, border: k === outfit ? '#e8c46a' : '#5a4a3a', bg: k === outfit ? '#4a1e2a' : '#1d0f14', pick: () => this.setState({ outfit: k, face: null }) })),
      tiles: [...DATA.REACTIONS, ...DATA.SERVICE].map(([k, t, n]) => ({ src: f[k], title: t, note: n,
        border: k === s.face ? '#e8c46a' : '#5a4a3a', bg: k === s.face ? '#4a1e2a' : '#1d0f14',
        play: () => this.play(k) })),
    };
  }
}
</script>
</body>
</html>
`);
