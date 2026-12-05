// ---------------------------------------------------------------------------
// Soft sign-in prompt (TODO B3). PLATFORM code, game-agnostic.
//
// Shown to a signed-out player who has played on 3+ distinct calendar days in
// ANY of the daily games (all games share one origin, so this browser's
// localStorage holds every game's records). «Позже» hides it for 7 days; the
// key `acct_prompt_later` is shared with the hub banner (/acct/prompt.js on
// imangulov.uk, same rule, plain-JS copy).
//
// A played day = the local calendar date of the record's first timestamp
// (startedAt, finishedAt or updatedAt); records without any timestamp fall back
// to the puzzle's own date (anchor + day index).
// ---------------------------------------------------------------------------

export const PROMPT_MIN_DAYS = 3;
export const PROMPT_LATER_KEY = 'acct_prompt_later';
export const PROMPT_LATER_MS = 7 * 24 * 3600 * 1000;

// Sync game id (= localStorage prefix without `_day`) -> anchor [y, m0, d].
const ANCHORS = {
  'krugozor-ru': [2026, 11, 4],
  'worldplay-ru': [2026, 11, 5],
  'acrostic-ru': [2026, 11, 5],
  'train-tracks': [2026, 6, 3],
  battleships: [2026, 6, 3],
  rucatfish: [2026, 5, 30],
  anagram: [2026, 6, 5],
  ruanagram: [2026, 6, 6]
};
const KEY_RE = /^(.+)_day(\d+)$/;

const ymd = (d) => d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();

function played(o) {
  if (!o || typeof o !== 'object') return false;
  if (o.started || o.finished || o.done) return true;
  return Array.isArray(o.results) && o.results.some((r) => r !== null && r !== undefined);
}

// Distinct local calendar days with any play. `store` = a Storage-like object.
export function playedDays(store) {
  const days = new Set();
  if (!store) return 0;
  let n = 0;
  try {
    n = store.length;
  } catch (e) {
    return 0;
  }
  for (let i = 0; i < n; i++) {
    let k, o;
    try {
      k = store.key(i);
      const m = k && KEY_RE.exec(k);
      if (!m || !ANCHORS[m[1]]) continue;
      o = JSON.parse(store.getItem(k));
      if (!played(o)) continue;
      const ts = [o.startedAt, o.finishedAt, o.updatedAt].find((t) => typeof t === 'number' && t > 0);
      if (ts) days.add(ymd(new Date(ts)));
      else {
        const [y, mo, d] = ANCHORS[m[1]];
        days.add(ymd(new Date(y, mo, d + Number(m[2]))));
      }
    } catch (e) {
      /* broken record: skip */
    }
  }
  return days.size;
}

function store() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (e) {
    return null;
  }
}

export function laterActive(now = Date.now(), s = store()) {
  try {
    const v = Number(s?.getItem(PROMPT_LATER_KEY));
    return v > 0 && now - v < PROMPT_LATER_MS;
  } catch (e) {
    return false;
  }
}

export function snoozePrompt(now = Date.now(), s = store()) {
  try {
    s?.setItem(PROMPT_LATER_KEY, String(now));
  } catch (e) {
    /* private mode */
  }
}

// N played days when the prompt should show, else 0. `user` = cachedUser().
export function promptDays(user, now = Date.now(), s = store()) {
  if (user || !s || laterActive(now, s)) return 0;
  const n = playedDays(s);
  return n >= PROMPT_MIN_DAYS ? n : 0;
}

// Ask the header AccountButton to open its sign-in sheet.
export const OPEN_SIGNIN_EVENT = 'acct:open-signin';
export function openSignIn() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(OPEN_SIGNIN_EVENT));
}
