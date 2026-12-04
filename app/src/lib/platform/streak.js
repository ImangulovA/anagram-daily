// ---------------------------------------------------------------------------
// Streak (серия дней) rule. PLATFORM code, game-agnostic, and PURE: no
// localStorage, no GAME import, no clock. stats.js feeds it local records today;
// a server-side history (accounts) can feed it the same shape later, so every
// game and every device computes the streak with this one function.
//
// Rule (Amal, 2026-12-04):
//   * A day counts when its puzzle was FINISHED (won, lost or gave up: "played"
//     is enough) on its own date or within GRACE_DAYS after it (1 = the next
//     calendar day, so up to 48 h). Archive catch-up later than that is stats
//     only, never streak.
//   * Day boundaries are the player's LOCAL midnight, the same boundary at
//     which a new puzzle unlocks (days.js todayIndex).
//   * Day indexes with no puzzle (author gaps) neither count nor break a streak.
//   * Current streak: today and yesterday, if not counted yet, are "pending"
//     (still finishable in time) and do not break it.
//
// Input `days`: [{ idx, doneIdx }] where idx is the puzzle's day index and
// doneIdx the day index (same anchor) of the LOCAL date it was finished on;
// doneIdx null/undefined = not finished.
// ---------------------------------------------------------------------------

export const GRACE_DAYS = 1;

export function countsForStreak(d) {
  return (
    d != null &&
    Number.isInteger(d.idx) &&
    Number.isInteger(d.doneIdx) &&
    d.doneIdx >= d.idx &&
    d.doneIdx <= d.idx + GRACE_DAYS
  );
}

// days: see above. today: today's day index. puzzleDays: optional list of day
// indexes that have a puzzle (gaps between them are skipped).
export function computeStreak(days, today, puzzleDays = null) {
  const ok = new Set((days || []).filter(countsForStreak).map((d) => d.idx));
  if (!ok.size) return { current: 0, max: 0, counted: [] };
  const counted = [...ok].sort((a, b) => a - b);
  const puzzles = puzzleDays ? new Set(puzzleDays) : null;
  const isGap = (i) => puzzles !== null && !puzzles.has(i);
  const lo = counted[0];

  let max = 0;
  let run = 0;
  for (let i = lo; i <= counted[counted.length - 1]; i++) {
    if (ok.has(i)) {
      run += 1;
      if (run > max) max = run;
    } else if (!isGap(i)) {
      run = 0;
    }
  }

  let current = 0;
  let i = today;
  // pending days: still finishable in time, so they don't break the streak
  while (i >= today - GRACE_DAYS && i >= lo && !ok.has(i)) i -= 1;
  for (; i >= lo; i--) {
    if (ok.has(i)) current += 1;
    else if (!isGap(i)) break;
  }

  return { current, max, counted };
}
