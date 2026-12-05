// ---------------------------------------------------------------------------
// Player accounts: sign-in state + sync of the per-day records. PLATFORM code,
// game-agnostic (takes the game id, never imports GAME, so it runs in node
// tests). Spec: docs/plans/accounts.md, section 0 + 0.1 (API contract).
//
//  * Same-origin API `ACCOUNTS_API` ('/api'), cookie session: page JS never sees
//    a token. Every POST carries `X-Acct: 1` (CSRF guard on the Worker).
//  * Sign-in state comes ONLY from GET /me (200 = in, 401 = out). `acct_user` in
//    localStorage is a display cache for an instant header, not a credential.
//  * Sync (6.3): push local records changed since the last push (+ days queued
//    by saveDay), send the server cursor `acct_since_<game>`, get back the
//    merged server state, write it into localStorage with the 6.1 merge rule
//    (merge.js, shared with the Worker). First sign-in on a device = since 0
//    with every local record.
//  * The server cursor is treated as OPAQUE. What to push is decided by a local
//    watermark `acct_mark_<game>` (max updatedAt already pushed, this device's
//    clock). Comparing local updatedAt with the server cursor would miss records
//    another device pushed with an older clock (see account.test.mjs).
//  * ACCOUNTS_API = '' -> every export is a no-op and nothing is fetched.
// ---------------------------------------------------------------------------
import { ACCOUNTS_API } from '../config.js';
// 6.1 merge rule; byte-identical copy of games-accounts/src/merge.js.
import { pick } from './merge.js';

let API = ACCOUNTS_API;
let DEBOUNCE_MS = 10000;
let FETCH = (...a) => fetch(...a);

// Test hook (node): point at the mock server, shorten the debounce, swap fetch.
export function _configure({ api, debounceMs, fetchImpl } = {}) {
  if (api !== undefined) API = api;
  if (debounceMs !== undefined) DEBOUNCE_MS = debounceMs;
  if (fetchImpl) FETCH = fetchImpl;
  started.clear();
}

export const accountsEnabled = () => !!API;

const USER_KEY = 'acct_user';
const UID_KEY = 'acct_uid';
const sinceKey = (g) => `acct_since_${g}`;
const dirtyKey = (g) => `acct_dirty_${g}`;
const markKey = (g) => `acct_mark_${g}`;

const ls = () => (typeof localStorage !== 'undefined' ? localStorage : null);
function lsGet(k) {
  try {
    return ls()?.getItem(k) ?? null;
  } catch (e) {
    return null;
  }
}
function lsSet(k, v) {
  try {
    ls()?.setItem(k, v);
  } catch (e) {
    /* quota / private mode */
  }
}
function lsDel(k) {
  try {
    ls()?.removeItem(k);
  } catch (e) {
    /* ignore */
  }
}
function lsKeys() {
  const s = ls();
  if (!s) return [];
  const out = [];
  for (let i = 0; i < s.length; i++) out.push(s.key(i));
  return out;
}

// --- user state + listeners (the header subscribes) -----------------------
const listeners = new Set();
export function onUserChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit(user) {
  for (const fn of listeners) {
    try {
      fn(user);
    } catch (e) {
      /* listener bug must not break sync */
    }
  }
}

export function cachedUser() {
  if (!API) return null;
  try {
    const raw = lsGet(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function forgetCursors() {
  for (const k of lsKeys()) {
    if (k && /^acct_(since|dirty|mark)_/.test(k)) lsDel(k);
  }
}

function setUser(user) {
  if (user) {
    // Another account than last time on this browser: start every game from
    // since=0 so all local records are offered to the new account.
    if (lsGet(UID_KEY) !== String(user.id)) {
      forgetCursors();
      lsSet(UID_KEY, String(user.id));
    }
    const name = user.name || '';
    const initial = user.initial || (name.trim()[0] || '?').toUpperCase();
    // admin: the site owner (games-accounts src/admin.js); unlock.js opens future days.
    lsSet(USER_KEY, JSON.stringify({ id: user.id, name, initial, ...(user.admin ? { admin: true } : {}) }));
  } else {
    lsDel(USER_KEY);
  }
  emit(cachedUser());
}

async function call(path, { method = 'GET', body, keepalive = false } = {}) {
  const opts = { method, credentials: 'same-origin', cache: 'no-store', keepalive };
  if (method !== 'GET') {
    opts.headers = { 'Content-Type': 'application/json', 'X-Acct': '1' };
    opts.body = JSON.stringify(body ?? {});
  }
  const r = await FETCH(API + path, opts);
  let data = null;
  try {
    data = await r.json();
  } catch (e) {
    /* empty body */
  }
  return { status: r.status, ok: r.ok, data };
}

// GET /me -> full body ({user, identities, sessions}) or null when signed out.
// Network failure: returns null but keeps the cached user (offline != signed out).
export async function me() {
  if (!API) return null;
  try {
    const r = await call('/me');
    if (r.status === 401) {
      setUser(null);
      return null;
    }
    if (r.ok && r.data && r.data.user) {
      setUser(r.data.user);
      return r.data;
    }
  } catch (e) {
    /* offline */
  }
  return null;
}

function here() {
  return typeof location !== 'undefined' ? location.href : '';
}

// Full-page redirect (no popup: popups break in iOS in-app browsers).
// link=true: attach Google to the current account (section 0.1, linking).
export function signInGoogle({ returnUrl = here(), link = false } = {}) {
  if (!API || typeof location === 'undefined') return;
  const q = 'return=' + encodeURIComponent(returnUrl) + (link ? '&link=1' : '');
  location.assign(`${API}/auth/google/start?${q}`);
}

// Magic link. The Worker always answers {ok:true} (no account enumeration).
export async function signInEmail(email, { returnUrl = here(), lang } = {}) {
  if (!API) return false;
  try {
    const r = await call('/auth/email/start', { method: 'POST', body: lang ? { email, return: returnUrl, lang } : { email, return: returnUrl } });
    return r.ok;
  } catch (e) {
    return false;
  }
}

// Sign-out deletes the session only; local game records stay on the device.
export async function signOut({ all = false } = {}) {
  if (!API) return false;
  let ok = false;
  try {
    ok = (await call('/logout', { method: 'POST', body: all ? { all: true } : {} })).ok;
  } catch (e) {
    /* offline: still forget locally */
  }
  forgetCursors();
  setUser(null);
  return ok;
}

// Personal cabinet: same origin on imangulov.uk, absolute elsewhere (dev).
export function accountUrl() {
  if (typeof location !== 'undefined' && location.hostname === 'imangulov.uk') return '/account/';
  return 'https://imangulov.uk/account/';
}

// --- records ---------------------------------------------------------------
// Platform record -> contract meta. Old records without updatedAt use
// finishedAt || startedAt || 0 (6.3).
export function platformMeta(o) {
  const finishedAt = typeof o?.finishedAt === 'number' ? o.finishedAt : null;
  return {
    finished: !!o?.finished,
    finishedAt,
    updatedAt: o?.updatedAt || finishedAt || o?.startedAt || 0
  };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function toRecord(day, raw, meta) {
  let o = null;
  try {
    o = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  return { day, blob: raw, ...meta(o) };
}

export function localRecords(gameId, meta = platformMeta) {
  const re = new RegExp('^' + esc(gameId) + '_day(-?\\d+)$');
  const out = [];
  for (const k of lsKeys()) {
    const m = k && k.match(re);
    if (!m) continue;
    const rec = toRecord(Number(m[1]), lsGet(k), meta);
    if (rec) out.push(rec);
  }
  return out.sort((a, b) => a.day - b.day);
}

// Merge one server record into localStorage (6.1). Returns true if local changed.
export function applyServerRecord(gameId, rec, meta = platformMeta) {
  if (!rec || typeof rec.blob !== 'string' || !Number.isInteger(rec.day)) return false;
  const key = `${gameId}_day${rec.day}`;
  const raw = lsGet(key);
  const local = raw ? toRecord(rec.day, raw, meta) : null;
  const win = local ? pick(local, rec) : rec;
  if (!win || win.blob === raw) return false;
  lsSet(key, win.blob);
  return true;
}

function readDirty(gameId) {
  try {
    return new Set(JSON.parse(lsGet(dirtyKey(gameId)) || '[]'));
  } catch (e) {
    return new Set();
  }
}
function writeDirty(gameId, set) {
  if (set.size) lsSet(dirtyKey(gameId), JSON.stringify([...set]));
  else lsDel(dirtyKey(gameId));
}

// One sync in flight per game; a second call waits for it, then runs.
const inflight = new Map();

// POST /sync for one game. Returns {pushed, pulled, changed:[days]} or null
// (feature off, signed out, offline). Server records win/lose per 6.1.
export function syncGame(gameId, opts = {}) {
  const prev = inflight.get(gameId) || Promise.resolve();
  const next = prev.then(() => doSync(gameId, opts));
  inflight.set(gameId, next.catch(() => null));
  return next;
}

async function doSync(gameId, { keepalive = false, meta = platformMeta } = {}) {
  if (!API || !cachedUser()) return null;
  const cur = lsGet(sinceKey(gameId));
  const first = cur === null;
  const since = first ? 0 : /^-?\d+$/.test(cur) ? Number(cur) : cur;
  const mark = Number(lsGet(markKey(gameId))) || 0;
  const dirty = readDirty(gameId);
  const records = localRecords(gameId, meta).filter(
    (r) => first || dirty.has(r.day) || r.updatedAt > mark
  );
  const body = { game: gameId, since, records };
  // keepalive bodies are capped at 64 KB by browsers: only use it when small.
  const small = JSON.stringify(body).length < 60000;
  let r;
  try {
    r = await call('/sync', { method: 'POST', body, keepalive: keepalive && small });
  } catch (e) {
    return null; // offline: dirty days stay queued for the next try
  }
  if (r.status === 401) {
    setUser(null);
    return null;
  }
  if (!r.ok || !r.data) return null;
  const changed = [];
  for (const rec of r.data.records || []) {
    if (applyServerRecord(gameId, rec, meta)) changed.push(rec.day);
  }
  if (r.data.since !== undefined && r.data.since !== null) lsSet(sinceKey(gameId), String(r.data.since));
  const top = Math.max(mark, ...records.map((x) => x.updatedAt || 0));
  lsSet(markKey(gameId), String(top));
  const left = readDirty(gameId);
  for (const rec of records) left.delete(rec.day);
  writeDirty(gameId, left);
  if (changed.length && typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('acct:synced', { detail: { game: gameId, changed } }));
  }
  return { pushed: records.length, pulled: (r.data.records || []).length, changed };
}

// --- push queue (called by storage.saveDay) --------------------------------
const timers = new Map();
let hiddenHooked = false;

function hookHidden() {
  if (hiddenHooked || typeof document === 'undefined') return;
  hiddenHooked = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll();
  });
}

export function flushAll() {
  const games = [...timers.keys()];
  for (const g of games) {
    clearTimeout(timers.get(g));
    timers.delete(g);
  }
  return Promise.all(games.map((g) => syncGame(g, { keepalive: true })));
}

// Queue a day for upload: debounced 10 s, flushed on tab hide, immediate
// (keepalive) when `immediate` (the day was just finished).
export function queuePush(gameId, day, { immediate = false } = {}) {
  if (!API || !cachedUser()) return null;
  const d = readDirty(gameId);
  d.add(day);
  writeDirty(gameId, d);
  hookHidden();
  if (timers.has(gameId)) clearTimeout(timers.get(gameId));
  if (immediate) {
    timers.delete(gameId);
    return syncGame(gameId, { keepalive: true });
  }
  timers.set(
    gameId,
    setTimeout(() => {
      timers.delete(gameId);
      syncGame(gameId);
    }, DEBOUNCE_MS)
  );
  return null;
}

// --- page start-up ---------------------------------------------------------
// Memoized per game: /me, then the first sync. Both the layout and the page
// call it; the page waits at most `ms` for it before reading localStorage.
const started = new Map();
export function startup(gameId) {
  if (!API) return Promise.resolve(null);
  if (!started.has(gameId)) {
    started.set(
      gameId,
      (async () => {
        const m = await me();
        if (m) await syncGame(gameId);
        return m;
      })().catch(() => null)
    );
  }
  return started.get(gameId);
}

export function waitFirstSync(gameId, ms = 1500) {
  if (!API || !cachedUser()) {
    startup(gameId); // still learn the sign-in state, but don't wait for it
    return Promise.resolve(null);
  }
  return Promise.race([startup(gameId), new Promise((r) => setTimeout(() => r(null), ms))]);
}
