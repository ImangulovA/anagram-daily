// In-memory mock of the games-accounts API (docs/plans/accounts.md, 0.1) for
// dev, tests and screenshots. NOT the real Worker (that is games-accounts/).
//
//   node tools/acct_mock.mjs [--port 8787] [--static <dir>] [--quiet]
//
// --static serves a folder too (e.g. ../ImangulovA.github.io) so the hub and
// the cabinet get /api on the same origin, like imangulov.uk.
// Sign-in in the mock: /api/auth/google/start signs in a fake Google user at
// once; /api/auth/email/start prints the magic link to the console.
// Test-only extras (not in the contract): POST /api/_mock/seed, GET
// /api/_mock/login?name=&return=, POST /api/_mock/reset.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, resolve, dirname } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const PORT = Number(opt('--port', 8787));
const STATIC = opt('--static', null);
const QUIET = args.includes('--quiet');
const log = (...a) => QUIET || console.log('[acct-mock]', ...a);

// 6.1 merge rule: the shared merge.js when it exists, else this stand-in.
async function loadPick() {
  const here = dirname(fileURLToPath(import.meta.url));
  const p = join(here, '../app/src/lib/platform/merge.js');
  if (existsSync(p)) {
    const m = await import(pathToFileURL(p).href);
    if (typeof m.pick === 'function') return m.pick;
  }
  return (a, b) => {
    if (!!a.finished !== !!b.finished) return a.finished ? a : b;
    if (a.finished && b.finished && a.finishedAt != null && b.finishedAt != null && a.finishedAt !== b.finishedAt)
      return a.finishedAt < b.finishedAt ? a : b;
    return (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
  };
}
const pick = await loadPick();

export function createState() {
  return { users: new Map(), sessions: new Map(), records: new Map(), emailTokens: new Map(), seq: 0 };
}
let S = createState();

function newUser(name, provider, email) {
  const id = randomUUID();
  const u = { id, name, identities: [{ provider, email: email || null }], created: Date.now() };
  S.users.set(id, u);
  S.records.set(id, new Map());
  return u;
}
function findByIdentity(provider, email) {
  for (const u of S.users.values()) if (u.identities.some((i) => i.provider === provider && i.email === email)) return u;
  return null;
}
function newSession(uid, ua) {
  const token = randomBytes(30).toString('base64url');
  S.sessions.set(token, { id: randomUUID().slice(0, 8), uid, userAgent: ua || '', lastSeen: Date.now(), created: Date.now() });
  return token;
}
const cookie = (token, maxAge = 15552000) =>
  `acct=${token}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAge}`;
function sessionOf(req) {
  const m = /(?:^|;\s*)acct=([^;]+)/.exec(req.headers.cookie || '');
  const s = m && S.sessions.get(m[1]);
  if (!s || !S.users.has(s.uid)) return null;
  s.lastSeen = Date.now();
  return { token: m[1], ...s, user: S.users.get(s.uid) };
}
const initial = (name) => ((name || '').trim()[0] || '?').toUpperCase();
const userOut = (u) => ({ id: u.id, name: u.name, initial: initial(u.name) });

function okReturn(url) {
  return typeof url === 'string' && /^(https:\/\/imangulov\.uk\/|http:\/\/(localhost|127\.0\.0\.1):\d+\/)/.test(url);
}

function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(data === undefined ? '' : JSON.stringify(data));
}
function redirect(res, to, headers = {}) {
  res.writeHead(302, { Location: to, ...headers });
  res.end();
}
async function body(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > 256 * 1024) throw Object.assign(new Error('too big'), { code: 413 });
    chunks.push(c);
  }
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}

function recOut(r) {
  return { day: r.day, blob: r.blob, finished: r.finished, finishedAt: r.finishedAt, updatedAt: r.updatedAt };
}
function upsert(uid, game, inc) {
  const m = S.records.get(uid);
  const k = game + '|' + inc.day;
  const cur = m.get(k);
  const rec = {
    game,
    day: inc.day,
    blob: String(inc.blob),
    finished: !!inc.finished,
    finishedAt: inc.finishedAt ?? null,
    updatedAt: Number(inc.updatedAt) || 0
  };
  const win = cur ? pick(cur, rec) : rec;
  // Server-side change counter = the sync cursor. NOT the client's updatedAt:
  // a record pushed late from a device with an older clock must still reach
  // every other device (see account.test.mjs, "finished beats ...").
  if (!cur || win.blob !== cur.blob) win.seq = ++S.seq;
  else win.seq = cur.seq;
  m.set(k, win);
}

async function api(req, res, path, q) {
  const M = req.method;
  if (M === 'POST' && path !== '/auth/email/verify' && req.headers['x-acct'] !== '1') return send(res, 403, { error: 'csrf' });
  const ua = req.headers['user-agent'];

  // --- auth -------------------------------------------------------------
  if (M === 'GET' && path === '/auth/google/start') {
    const ret = q.get('return');
    if (!okReturn(ret)) return send(res, 400, { error: 'bad_return' });
    const cur = sessionOf(req);
    const email = 'player@gmail.com';
    let u = findByIdentity('google', email);
    if (cur && q.get('link') === '1') {
      u = cur.user;
      if (!u.identities.some((i) => i.provider === 'google')) u.identities.push({ provider: 'google', email });
    }
    if (!u) u = newUser('Амаль', 'google', email);
    return redirect(res, ret, { 'Set-Cookie': cookie(newSession(u.id, ua)) });
  }
  if (M === 'POST' && path === '/auth/email/start') {
    const b = await body(req);
    if (!okReturn(b.return) || typeof b.email !== 'string') return send(res, 200, { ok: true });
    const t = randomBytes(16).toString('base64url');
    S.emailTokens.set(t, { email: b.email.trim().toLowerCase(), ret: b.return, exp: Date.now() + 15 * 60e3 });
    log(`magic link for ${b.email}: http://${req.headers.host}/api/auth/email/verify?t=${t}`);
    return send(res, 200, { ok: true });
  }
  // Like the Worker: GET shows a confirm page (mail scanners prefetch links),
  // only the form POST signs in. The form posts without X-Acct, so it is
  // checked before the CSRF guard (see top of api()).
  if (M === 'GET' && path === '/auth/email/verify') {
    const t = encodeURIComponent(q.get('t') || '');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><meta charset="utf-8"><form method="post" action="/api/auth/email/verify?t=${t}"><button>Войти</button></form>`);
  }
  if (M === 'POST' && path === '/auth/email/verify') {
    const t = S.emailTokens.get(q.get('t') || '');
    S.emailTokens.delete(q.get('t') || '');
    const host = `http://${req.headers.host}`;
    if (!t || t.exp < Date.now()) return redirect(res, `${host}/account/?error=link`);
    let u = findByIdentity('email', t.email);
    if (!u) u = newUser(t.email.split('@')[0], 'email', t.email);
    return redirect(res, t.ret, { 'Set-Cookie': cookie(newSession(u.id, ua)) });
  }

  // --- test-only --------------------------------------------------------
  if (path === '/_mock/reset' && M === 'POST') {
    S = createState();
    return send(res, 200, { ok: true });
  }
  if (path === '/_mock/login' && M === 'GET') {
    const name = q.get('name') || 'Амаль';
    const u = [...S.users.values()].find((x) => x.name === name) || newUser(name, 'google', 'player@gmail.com');
    if (q.get('email')) u.identities.push({ provider: 'email', email: q.get('email') });
    newSession(u.id, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1');
    const ret = q.get('return');
    const c = { 'Set-Cookie': cookie(newSession(u.id, ua)) };
    return ret ? redirect(res, ret, c) : send(res, 200, { user: userOut(u) }, c);
  }
  if (path === '/_mock/seed' && M === 'POST') {
    const s = sessionOf(req);
    if (!s) return send(res, 401, { error: 'auth' });
    const b = await body(req);
    for (const r of b.records || []) upsert(s.uid, r.game, r);
    return send(res, 200, { ok: true, n: (b.records || []).length });
  }

  // --- signed-in --------------------------------------------------------
  const s = sessionOf(req);
  if (!s) return send(res, 401, { error: 'auth' });
  const u = s.user;

  if (path === '/me' && M === 'GET') {
    const sessions = [...S.sessions.entries()]
      .filter(([, x]) => x.uid === u.id)
      .map(([tok, x]) => ({ id: x.id, current: tok === s.token, userAgent: x.userAgent, lastSeen: x.lastSeen }));
    return send(res, 200, { user: userOut(u), identities: u.identities, sessions });
  }
  if (path === '/me' && M === 'POST') {
    const b = await body(req);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return send(res, 400, { error: 'name' });
    u.name = name;
    return send(res, 200, { user: userOut(u) });
  }
  if (path === '/sync' && M === 'POST') {
    const b = await body(req);
    if (typeof b.game !== 'string' || !Array.isArray(b.records)) return send(res, 400, { error: 'bad_request' });
    const since = Number(b.since) || 0;
    const pushed = new Set();
    for (const r of b.records) {
      if (!Number.isInteger(r.day) || typeof r.blob !== 'string') continue;
      upsert(u.id, b.game, r);
      pushed.add(r.day);
    }
    const all = [...S.records.get(u.id).values()].filter((r) => r.game === b.game);
    const out = all.filter((r) => r.seq > since || pushed.has(r.day));
    const cursor = Math.max(since, ...all.map((r) => r.seq));
    return send(res, 200, { records: out.map(recOut), since: cursor });
  }
  if (path === '/pull-all' && M === 'GET') {
    const PAGE = Number(q.get('_page')) || 2000; // _page: test hook for paging
    const all = [...S.records.get(u.id).values()].sort((a, b) => (a.game + a.day < b.game + b.day ? -1 : 1));
    const from = Number(q.get('cursor')) || 0;
    const page = all.slice(from, from + PAGE);
    const next = from + PAGE < all.length ? String(from + PAGE) : null;
    return send(res, 200, { records: page.map((r) => ({ game: r.game, ...recOut(r) })), next });
  }
  if (path === '/logout' && M === 'POST') {
    const b = await body(req);
    if (b.all) for (const [t, x] of S.sessions) if (x.uid === u.id) S.sessions.delete(t);
    S.sessions.delete(s.token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }
  if (path === '/sessions/revoke' && M === 'POST') {
    const b = await body(req);
    for (const [t, x] of S.sessions) if (x.uid === u.id && x.id === b.id) S.sessions.delete(t);
    return send(res, 200, { ok: true });
  }
  if (path === '/export' && M === 'GET') {
    return send(
      res,
      200,
      { user: userOut(u), identities: u.identities, records: [...S.records.get(u.id).values()] },
      { 'Content-Disposition': 'attachment; filename="games-account.json"' }
    );
  }
  if (path === '/delete-account' && M === 'POST') {
    const b = await body(req);
    if (b.confirm !== 'DELETE') return send(res, 400, { error: 'confirm' });
    for (const [t, x] of S.sessions) if (x.uid === u.id) S.sessions.delete(t);
    S.users.delete(u.id);
    S.records.delete(u.id);
    return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }
  return send(res, 404, { error: 'not_found' });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf'
};
async function serveStatic(res, path) {
  const root = resolve(STATIC);
  let p = normalize(join(root, decodeURIComponent(path)));
  if (!p.startsWith(root)) return send(res, 403, { error: 'forbidden' });
  try {
    if ((await stat(p)).isDirectory()) p = join(p, 'index.html');
    const data = await readFile(p);
    res.writeHead(200, { 'Content-Type': TYPES[extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end('<h1>404</h1>');
  }
}

export const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api' || u.pathname.startsWith('/api/')) {
      return await api(req, res, u.pathname.slice(4), u.searchParams);
    }
    if (STATIC) return await serveStatic(res, u.pathname);
    return send(res, 404, { error: 'not_found' });
  } catch (e) {
    return send(res, e.code === 413 ? 413 : 400, { error: e.code === 413 ? 'too_big' : 'bad_request' });
  }
});

server.listen(PORT, '127.0.0.1', () => log(`listening on http://127.0.0.1:${PORT}` + (STATIC ? ` (static ${STATIC})` : '')));
