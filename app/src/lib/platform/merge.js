// ---------------------------------------------------------------------------
// Merge rule for one day of one game (accounts spec, section 6.1).
// PURE. The same file lives in two places and must stay byte-identical:
//   games-accounts/src/merge.js                      (the Worker)
//   daily_github_game/app/src/lib/platform/merge.js  (the client platform)
//
// A record's meta: { finished: bool, finishedAt: ms|null, updatedAt: ms }.
// The blob next to it is opaque and never looked at here.
//
// pick(a, b):
//   finished differs  -> the finished one
//   both finished     -> the EARLIER finishedAt (first completion is the truth);
//                        tie or a null finishedAt -> the newer updatedAt
//   neither finished  -> the newer updatedAt (latest resume state)
//   full tie          -> a (callers pass the record they already hold as a,
//                        so an equal push changes nothing)
// ---------------------------------------------------------------------------

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function newer(a, b) {
  const ua = num(a.updatedAt) ?? 0;
  const ub = num(b.updatedAt) ?? 0;
  return ub > ua ? b : a;
}

export function pick(a, b) {
  if (!a) return b;
  if (!b) return a;
  const fa = !!a.finished;
  const fb = !!b.finished;
  if (fa !== fb) return fa ? a : b;
  if (fa && fb) {
    const ta = num(a.finishedAt);
    const tb = num(b.finishedAt);
    if (ta !== null && tb !== null && ta !== tb) return tb < ta ? b : a;
  }
  return newer(a, b);
}

// Merge two lists of day records ({day, ...meta, blob}) with pick, a winning
// on full ties. Returns a new array sorted by day.
export function mergeByDay(aList, bList) {
  const out = new Map();
  for (const r of aList || []) out.set(r.day, pick(out.get(r.day), r));
  for (const r of bList || []) out.set(r.day, pick(out.get(r.day), r));
  return [...out.values()].sort((x, y) => x.day - y.day);
}
