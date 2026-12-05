// ---------------------------------------------------------------------------
// Daily results table ("таблица дня"): client for /api/results on the
// games-accounts Worker. PLATFORM code. Plan: docs/_work/leaderboard.md.
//
//  * Rides on ACCOUNTS_API (same server, same origin). ACCOUNTS_API = '' ->
//    resultsEnabled() is false and nothing is fetched.
//  * submitResult(day, record): the first finish of a day, sent once. The flag
//    `<id>_sent_result_day<N>` is set only when the server answered (recorded,
//    already there, or rejected as invalid), so a network failure retries on the
//    next visit of that day.
//  * The anonymous id is the stats client id `<id>_cid` (api.js clientId()). It
//    is always sent: when the player is signed in, the server moves this
//    browser's anonymous rows of the game to the account.
//  * Ranking happens on the server (RANK in games-accounts/src/results.js; keep
//    in sync with GAME.scoreOf).
// ---------------------------------------------------------------------------
import { ACCOUNTS_API } from '../config.js';
import { GAME } from '../game/index.js';
import { clientId } from './api.js';

export const resultsEnabled = () => !!ACCOUNTS_API;

const sentKey = (day) => `${GAME.id}_sent_result_day${day}`;
const placeKey = (day) => `${GAME.id}_place_day${day}`;

function lsGet(k) {
  try {
    return localStorage.getItem(k);
  } catch (e) {
    return null;
  }
}
function lsSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch (e) {
    /* private mode */
  }
}

// 'solved' | 'gave_up'. A game may override with GAME.outcomeOf(result).
export function outcomeOf(result) {
  if (GAME.outcomeOf) return GAME.outcomeOf(result);
  return result?.gaveUp || result?.won === false ? 'gave_up' : 'solved';
}

// Last known {place, players} for a day on this device (end screen line).
export function cachedPlace(day) {
  try {
    const v = JSON.parse(lsGet(placeKey(day)) || 'null');
    return v && typeof v.players === 'number' ? v : null;
  } catch (e) {
    return null;
  }
}

// record = the platform day record (storage.js). `live` = started on its release day.
// Returns {place, players} or null.
export async function submitResult(day, record) {
  if (!resultsEnabled() || typeof fetch === 'undefined') return null;
  if (!record?.finished || !record.result) return null;
  if (lsGet(sentKey(day))) return cachedPlace(day);
  const result = record.result;
  const score = GAME.scoreOf ? GAME.scoreOf(result) : null;
  const body = {
    game: GAME.id,
    day,
    anonId: clientId(),
    score: typeof score === 'number' && Number.isFinite(score) ? score : null,
    ms: Math.round(record.elapsedMs ?? result.ms ?? 0),
    outcome: outcomeOf(result),
    cols: GAME.resultCols ? GAME.resultCols(result) : null,
    archive: record.live === false
  };
  try {
    const r = await fetch(`${ACCOUNTS_API}/results`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-acct': '1' },
      body: JSON.stringify(body),
      keepalive: true
    });
    if (r.status === 200) {
      const data = await r.json();
      lsSet(sentKey(day), '1');
      const place = { place: data.place ?? null, players: data.players ?? 0 };
      lsSet(placeKey(day), JSON.stringify(place));
      return place;
    }
    // 400 = the server will never take this result (too fast, bad score...): stop trying.
    if (r.status === 400) lsSet(sentKey(day), 'rejected');
    return null;
  } catch (e) {
    return null;
  }
}

// GET one page of the table. opts: {offset, filter: 'all'|'friends'|'users'|'anon'}.
// Returns the server JSON ({total, players, next, rows, me}) or null.
export async function fetchResults(day, { offset = 0, filter = 'all' } = {}) {
  if (!resultsEnabled() || typeof fetch === 'undefined') return null;
  const q = new URLSearchParams({ game: GAME.id, day: String(day), offset: String(offset), filter });
  const anon = clientId();
  if (anon) q.set('anonId', anon);
  try {
    const r = await fetch(`${ACCOUNTS_API}/results?${q}`, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const data = await r.json();
    if (data.me && offset === 0 && filter === 'all') {
      lsSet(placeKey(day), JSON.stringify({ place: data.me.place, players: data.players }));
    }
    return data;
  } catch (e) {
    return null;
  }
}

// "Аноним ··54ab" ("Anonymous ··54ab" when GAME.lang === 'en') for rows without a public name.
export const rowName = (row) =>
  row.name ? row.name : `${GAME.lang === 'en' ? 'Anonymous' : 'Аноним'} ··${row.tag}`;
