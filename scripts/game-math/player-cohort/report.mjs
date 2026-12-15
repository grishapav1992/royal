import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const input = resolve(process.argv[2] ?? 'artifacts/royal-session-v2.json');
const data = JSON.parse(readFileSync(input, 'utf8'));
const template = readFileSync(new URL('session.html', import.meta.url), 'utf8');
const html = template.replace('/*RESULTS*/', () => JSON.stringify(data).replaceAll('<', '\\u003c'));
writeFileSync(resolve(dirname(input), 'royal-session-v2.html'), html);
