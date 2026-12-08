#!/usr/bin/env node
/**
 * Contact sheet and summary for tests/layout-sweep.spec.ts.
 * Usage: node scripts/layout-sweep-report.mjs [artifacts/work/layout-sweep]
 * Writes index.html (every game × every size, issue boxes drawn over the screenshots)
 * and summary.md (issues grouped per game, with the sizes where each one appears).
 */
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';

const root = process.argv[2] || process.env.LAYOUT_ARTIFACTS_DIR || 'artifacts/work/layout-sweep';
const RULES = {
 'text-overlap': 'Надписи налезают друг на друга', 'text-clipped': 'Текст обрезан краем блока', 'outside-window': 'За краем окна',
 'control-covered': 'Кнопка закрыта другим элементом', 'control-overlap': 'Кнопки перекрываются', 'host-scroll': 'Окно игры прокручивается',
 'page-scroll': 'Страница прокручивается вбок', 'small-field': 'Поле узкое для телефона', 'small-target': 'Кнопка меньше 40 px', 'text-ellipsis': 'Текст сокращён многоточием',
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]);
const browsers = (await readdir(root, {withFileTypes: true})).filter(d => d.isDirectory() && d.name !== 'results').map(d => d.name).sort();
const runs = [];
for (const browser of browsers) for (const file of (await readdir(`${root}/${browser}`)).filter(f => f.endsWith('.json')).sort()) {
 runs.push(JSON.parse(await readFile(`${root}/${browser}/${file}`, 'utf8')));
}
if (!runs.length) throw Error('No sweep results in ' + root);

const md = ['# Проверка раскладки игр', '', `Источник: ${root}. Браузеры: ${browsers.join(', ')}. Игр: ${new Set(runs.map(r => r.game)).size}.`, ''];
const table = ['| Игра | Браузер | Ошибки | Замечания |', '|---|---|---|---|'];
const sections = [];
let html = '';
for (const run of runs) {
 const groups = new Map();
 for (const row of run.rows) for (const issue of row.issues) {
  const key = issue.rule + '|' + issue.target;
  if (!groups.has(key)) groups.set(key, {...issue, sizes: []});
  groups.get(key).sizes.push(`${row.width}×${row.height}`);
 }
 const list = [...groups.values()].sort((a, b) => (a.severity === b.severity ? b.sizes.length - a.sizes.length : a.severity === 'error' ? -1 : 1));
 const errors = list.filter(i => i.severity === 'error').length, warnings = list.length - errors;
 table.push(`| ${run.game} | ${run.browser} | ${errors} | ${warnings} |`);
 if (list.length) {
  sections.push(`## ${run.game} (${run.browser}, пакет ${run.moduleVersion ?? 'хоста'})`, '');
  for (const i of list) sections.push(`- ${i.severity === 'error' ? '**Ошибка**' : 'Замечание'}. ${RULES[i.rule] ?? i.rule}: ${i.target}. ${i.detail}. Размеры: ${i.sizes.join(', ')}.`);
  sections.push('');
 }
 html += `<section id="${esc(run.browser + '-' + run.game)}"><h2>${esc(run.game)} <small>${esc(run.browser)} · ${esc(run.moduleVersion ?? 'хост')} · ошибок ${errors}, замечаний ${warnings}</small></h2><div class="row">`;
 for (const row of run.rows) {
  const shot = `${run.browser}/${row.shot}`;
  const bad = row.issues.some(i => i.severity === 'error'), warn = !bad && row.issues.length > 0;
  const boxes = row.issues.flatMap(i => i.boxes.map(b => `<i class="${i.severity}" title="${esc((RULES[i.rule] ?? i.rule) + ': ' + i.target + '. ' + i.detail)}" style="left:${b.x / row.width * 100}%;top:${b.y / row.height * 100}%;width:${b.width / row.width * 100}%;height:${b.height / row.height * 100}%"></i>`)).join('');
  const notes = row.issues.map(i => `<li class="${i.severity}">${esc(RULES[i.rule] ?? i.rule)}: ${esc(i.target)}. ${esc(i.detail)}</li>`).join('');
  html += `<figure class="${bad ? 'bad' : warn ? 'warn' : ''}"><a href="${esc(shot)}" target="_blank"><div class="shot" style="aspect-ratio:${row.width}/${row.height};width:${Math.round(row.width * 0.36)}px">${existsSync(`${root}/${shot}`) ? `<img src="${esc(shot)}" loading="lazy" alt="">` : ''}${boxes}</div></a><figcaption>${row.width}×${row.height}<br><span>${esc(row.label)}</span></figcaption>${notes ? `<ul>${notes}</ul>` : ''}</figure>`;
 }
 html += '</div></section>';
}
md.push(...table, '', ...sections);
md.push('Ошибка: геометрическое нарушение, которое видно игроку. Замечание: место, которое стоит посмотреть глазами. Правила и пределы описаны в docs/layout-sweep.md.');
await writeFile(`${root}/summary.md`, md.join('\n') + '\n');
await writeFile(`${root}/index.html`, `<!doctype html><meta charset="utf-8"><title>Проверка раскладки игр</title><style>
body{margin:0;padding:24px;background:#111;color:#ddd;font:14px/1.4 system-ui,sans-serif}h1{margin:0 0 16px}h2{margin:32px 0 10px;font-size:18px}h2 small{color:#888;font-weight:400}
.row{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start}figure{margin:0;padding:6px;border:2px solid #2a2a2a;border-radius:8px;max-width:360px}figure.bad{border-color:#e5484d}figure.warn{border-color:#d9a400}
.shot{position:relative;background:#000;max-width:340px}.shot img{position:absolute;inset:0;width:100%;height:100%}.shot i{position:absolute;outline:2px solid #e5484d;background:#e5484d33}.shot i.warning{outline-color:#d9a400;background:#d9a40022}
figcaption{margin-top:4px;font-weight:600}figcaption span{font-weight:400;color:#999;font-size:12px}ul{margin:4px 0 0;padding-left:16px;font-size:12px;max-width:340px}li.error{color:#ff8a8d}li.warning{color:#e0c060}
</style><h1>Проверка раскладки игр</h1><p>Красная рамка: ошибка раскладки на этом размере. Жёлтая: стоит посмотреть. Наведите на выделенный прямоугольник, чтобы прочитать причину; щелчок по снимку открывает его целиком.</p>${html}`);
console.log(JSON.stringify({report: `${root}/index.html`, summary: `${root}/summary.md`, runs: runs.length}));
