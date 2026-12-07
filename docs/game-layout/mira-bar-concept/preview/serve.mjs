// Serves the Mira Bar concept folder for the local demo: node preview/serve.mjs [port]
// Open http://127.0.0.1:<port>/preview/index.html
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// The demo spins the real rules: src/shared/miraBarMath.ts with the types stripped.
const rules = path.resolve(root, '../../../src/shared/miraBarMath.ts');
const port = Number(process.argv[2] || 5493);
const TYPES = { '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/rules/miraBarMath.js') {
    fs.readFile(rules, 'utf8', (err, code) => {
      if (err) { res.writeHead(404).end('rules not found'); return; }
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' }).end(stripTypeScriptTypes(code));
    });
    return;
  }
  const file = path.join(root, url === '/' ? 'preview/index.html' : url);
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`Mira Bar demo: http://127.0.0.1:${port}/preview/index.html`));
