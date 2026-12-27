import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { guardLoading, type ClubLoadError } from '../src/game/loadGuard';

class Request extends EventTarget {
  readyState = 3; status = 200; aborted = false;
  abort() { this.aborted = true; }
  bytes() { this.dispatchEvent(new Event('progress')); }
}
function scene() {
  const files = new Set<ReturnType<typeof file>>(), log: string[] = [];
  const load = Object.assign(new EventEmitter(), { inflight: { get entries() { return [...files]; } }, reset() { files.clear(); log.push('reset'); } });
  function file(name: string) {
    return { src: name, xhrLoader: new Request(), requests: 1, resetXHR() {}, load() { this.requests++; this.xhrLoader = new Request(); } };
  }
  const add = (name: string) => { const made = file(name); files.add(made); return made; };
  const start = (stall = 200) => guardLoading({ load, events: new EventEmitter() } as never, {
    onProgress: () => {}, onWeak: () => log.push('weak'), onFail: (error: ClubLoadError) => log.push('fail ' + error.file),
  }, stall);
  return { load, add, start, log };
}
const page = { hidden: false };
Object.assign(globalThis, { document: page, XMLHttpRequest: { DONE: 4 } });

test('a slow file that still brings bytes is never given up', async () => {
  const { load, add, start, log } = scene(), slow = add('slow');
  start();
  for (let i = 0; i < 12; i++) { await wait(60); slow.xhrLoader.bytes(); }
  load.emit('complete');
  assert.equal(slow.requests, 1);
  assert.deepEqual(log, []);
});

test('a silent file is requested once more, then the loading stops and the other requests are cancelled', async () => {
  const { add, start, log } = scene(), dead = add('dead'), other = add('other'), first = dead.xhrLoader, beat = setInterval(() => other.xhrLoader.bytes(), 40);
  start();
  try { await wait(900); } finally { clearInterval(beat); }
  assert.equal(first.aborted, true);
  assert.equal(dead.requests, 2);
  assert.deepEqual(log, ['weak', 'reset', 'fail dead']);
  assert.equal(other.xhrLoader.aborted, true);
});

test('time in the background does not count, and a missing file is not a lost connection', async () => {
  const { load, add, start, log } = scene(), asleep = add('asleep');
  page.hidden = true;
  start();
  await wait(500);
  page.hidden = false;
  asleep.xhrLoader.status = 404;
  load.emit('loaderror', asleep);
  load.emit('complete');
  assert.deepEqual(log, []);
  assert.equal(asleep.requests, 1);
});
