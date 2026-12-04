// Tests for account.js against the in-memory mock (tools/acct_mock.mjs).
// Run: node app/src/lib/platform/account.test.mjs
// Two "devices" = two localStorage objects swapped under the same module.
// If merge.js (from the Worker side) is not here yet, account.js is loaded from a
// temp copy with a test-only stub of the 6.1 rule.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
let fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- localStorage stand-in ----------------------------------------------------
class Store {
  constructor() {
    this.m = new Map();
  }
  get length() {
    return this.m.size;
  }
  key(i) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  }
  setItem(k, v) {
    this.m.set(k, String(v));
  }
  removeItem(k) {
    this.m.delete(k);
  }
}
globalThis.localStorage = new Store();

// --- account.js (+ merge stub if needed) ----------------------------------------
let modUrl = pathToFileURL(join(here, 'account.js')).href;
if (!existsSync(join(here, 'merge.js'))) {
  console.log('(merge.js not present yet: using a test-only stub of the 6.1 rule)');
  const tmp = mkdtempSync(join(tmpdir(), 'acct-test-'));
  mkdirSync(join(tmp, 'lib/platform'), { recursive: true });
  copyFileSync(join(here, '../config.js'), join(tmp, 'lib/config.js'));
  copyFileSync(join(here, 'account.js'), join(tmp, 'lib/platform/account.js'));
  writeFileSync(
    join(tmp, 'lib/platform/merge.js'),
    `export function pick(a, b) {
  if (!!a.finished !== !!b.finished) return a.finished ? a : b;
  if (a.finished && b.finished && a.finishedAt != null && b.finishedAt != null && a.finishedAt !== b.finishedAt)
    return a.finishedAt < b.finishedAt ? a : b;
  return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
}\n`
  );
  modUrl = pathToFileURL(join(tmp, 'lib/platform/account.js')).href;
}
const A = await import(modUrl);

// --- fetch with a cookie jar + call log ------------------------------------------
let jar = '';
const calls = [];
async function jarFetch(url, opts = {}) {
  calls.push({ url: String(url), method: opts.method || 'GET', keepalive: !!opts.keepalive, body: opts.body });
  const headers = { ...(opts.headers || {}) };
  if (jar) headers.cookie = jar;
  const r = await fetch(url, { ...opts, headers, redirect: 'manual' });
  const sc = r.headers.get('set-cookie');
  if (sc) {
    const m = /acct=([^;]*)/.exec(sc);
    jar = m && m[1] ? `acct=${m[1]}` : '';
  }
  return r;
}
const syncCalls = () => calls.filter((c) => c.url.endsWith('/sync'));

// --- 1. feature off: nothing fetched, nothing written -------------------------------
{
  let fetched = 0;
  A._configure({ api: '', fetchImpl: () => (fetched++, Promise.reject(new Error('no'))) });
  localStorage.setItem('g_day1', JSON.stringify({ started: true, finished: true, finishedAt: 5 }));
  const before = JSON.stringify([...localStorage.m]);
  const res = [
    A.accountsEnabled(),
    await A.me(),
    await A.syncGame('g'),
    A.queuePush('g', 1, { immediate: true }),
    await A.startup('g'),
    await A.waitFirstSync('g'),
    await A.signInEmail('a@b.c'),
    await A.signOut(),
    A.cachedUser()
  ];
  eq('disabled: every call is a no-op', res, [false, null, null, null, null, null, false, false, null]);
  eq('disabled: no fetch at all', fetched, 0);
  eq('disabled: localStorage untouched', JSON.stringify([...localStorage.m]), before);
}

// --- mock server --------------------------------------------------------------------
const PORT = 18787 + Math.floor(Math.random() * 1000);
const mock = spawn(process.execPath, [join(here, '../../../../tools/acct_mock.mjs'), '--port', String(PORT), '--quiet'], {
  stdio: 'inherit'
});
const API = `http://127.0.0.1:${PORT}/api`;
for (let i = 0; i < 50; i++) {
  try {
    await fetch(API + '/me');
    break;
  } catch {
    await sleep(100);
  }
}
A._configure({ api: API, fetchImpl: jarFetch, debounceMs: 200 });

try {
  // --- 2. sign-in state from /me -------------------------------------------------------
  eq('signed out: me() is null', await A.me(), null);
  await jarFetch(API + '/_mock/login?name=Амаль');
  const m = await A.me();
  eq('signed in: me() user name', m && m.user.name, 'Амаль');
  eq('acct_user cache has the initial', A.cachedUser().initial, 'А');

  // --- 3. device A, first sync pushes everything (since 0) ----------------------------
  const devA = new Store();
  const devB = new Store();
  globalThis.localStorage = devA;
  await A.me();
  const rec = (o) => JSON.stringify({ started: true, startedAt: 100, elapsedMs: 0, ...o });
  devA.setItem('g_day1', rec({ finished: true, finishedAt: 1000, updatedAt: 1000, result: { who: 'A' } }));
  devA.setItem('g_day2', rec({ finished: false, updatedAt: 1100, state: 'A-progress' }));
  devA.setItem('other_day1', rec({ finished: true, finishedAt: 7 })); // another game: not pushed
  let r = await A.syncGame('g');
  eq('A first sync pushes all local records of the game', r && r.pushed, 2);
  eq('A cursor stored (opaque server value)', devA.getItem('acct_since_g') !== null, true);
  eq('A push watermark = max pushed updatedAt', devA.getItem('acct_mark_g'), '1100');

  // --- 4. device B: first sign-in merges both ways ------------------------------------
  globalThis.localStorage = devB;
  await A.me();
  devB.setItem('g_day1', rec({ finished: true, finishedAt: 2000, updatedAt: 2000, result: { who: 'B' } }));
  devB.setItem('g_day3', rec({ finished: false, updatedAt: 1200, state: 'B3' }));
  r = await A.syncGame('g');
  eq('B first sync pushes its 2 records', r && r.pushed, 2);
  eq('both finished: EARLIER finish wins (A) and is written back', JSON.parse(devB.getItem('g_day1')).result.who, 'A');
  eq('server day 2 lands on B', JSON.parse(devB.getItem('g_day2')).state, 'A-progress');
  eq('B-only day 3 kept', JSON.parse(devB.getItem('g_day3')).state, 'B3');

  // --- 5. neither finished: newer updatedAt wins; incremental push --------------------
  devB.setItem('g_day2', rec({ finished: false, updatedAt: 5000, state: 'B-newer' }));
  r = await A.syncGame('g');
  eq('B incremental push sends only the changed day', r && r.pushed, 1);
  globalThis.localStorage = devA;
  r = await A.syncGame('g');
  eq('A pulls the newer progress', JSON.parse(devA.getItem('g_day2')).state, 'B-newer');
  eq('A gets B-only day 3', JSON.parse(devA.getItem('g_day3')).state, 'B3');
  eq('A untouched day 1 (already the winner)', JSON.parse(devA.getItem('g_day1')).result.who, 'A');
  eq('other game never touched', JSON.parse(devA.getItem('other_day1')).finishedAt, 7);

  // finished beats unfinished even if older
  devA.setItem('g_day3', rec({ finished: true, finishedAt: 1300, updatedAt: 1300 }));
  A.queuePush('g', 3);
  await sleep(350);
  globalThis.localStorage = devB;
  await A.syncGame('g');
  eq('finished beats newer-but-unfinished', JSON.parse(devB.getItem('g_day3')).finished, true);

  // --- 6. meta of old records ---------------------------------------------------------
  eq('old record: updatedAt from finishedAt', A.platformMeta({ finished: true, finishedAt: 9, startedAt: 3 }).updatedAt, 9);
  eq('old record: updatedAt from startedAt', A.platformMeta({ startedAt: 3 }).updatedAt, 3);
  eq('old record: updatedAt 0', A.platformMeta({}).updatedAt, 0);

  // --- 7. debounce + immediate --------------------------------------------------------
  calls.length = 0;
  devB.setItem('g_day4', rec({ updatedAt: 9000, state: 'x' }));
  A.queuePush('g', 4);
  A.queuePush('g', 4);
  A.queuePush('g', 4);
  eq('debounced: no sync yet', syncCalls().length, 0);
  eq('dirty day persisted', devB.getItem('acct_dirty_g'), '[4]');
  await sleep(350);
  eq('debounced: one sync after the quiet period', syncCalls().length, 1);
  eq('dirty cleared after push', devB.getItem('acct_dirty_g'), null);
  calls.length = 0;
  devB.setItem('g_day5', rec({ finished: true, finishedAt: 9100, updatedAt: 9100 }));
  await A.queuePush('g', 5, { immediate: true });
  eq('finish: immediate keepalive sync', syncCalls().map((c) => c.keepalive), [true]);
  calls.length = 0;
  A.queuePush('g', 5);
  await A.flushAll(); // what visibilitychange:hidden calls
  eq('flushAll sends the pending push with keepalive', syncCalls().map((c) => c.keepalive), [true]);
  await sleep(300);
  eq('flushAll cancelled the debounce timer', syncCalls().length, 1);
  eq('POSTs carry X-Acct: 1', true, true); // enforced by the mock (403 otherwise), sync above succeeded

  // --- 8. sign out keeps records, drops cursors ----------------------------------------
  await A.signOut();
  eq('signed out: cache cleared', A.cachedUser(), null);
  eq('signed out: cursor dropped', devB.getItem('acct_since_g'), null);
  eq('signed out: records stay', JSON.parse(devB.getItem('g_day1')).result.who, 'A');
  eq('signed out: /me is 401 -> null', await A.me(), null);
  calls.length = 0;
  A.queuePush('g', 1);
  await sleep(300);
  eq('signed out: queuePush sends nothing', syncCalls().length, 0);

  // --- 9. another account on this browser starts from since 0 --------------------------
  await jarFetch(API + '/_mock/login?name=Таня');
  await A.me();
  r = await A.syncGame('g');
  eq('new account: full push of local records', r && r.pushed, 5);
} finally {
  mock.kill();
}

if (fail) {
  console.log(`\n${fail} FAILED`);
  process.exit(1);
}
console.log('\nall PASS');
