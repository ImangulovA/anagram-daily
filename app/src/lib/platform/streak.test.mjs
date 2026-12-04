// Tests for streak.js (pure). Run: node app/src/lib/platform/streak.test.mjs
import { computeStreak, countsForStreak } from './streak.js';

let fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
}
const d = (idx, doneIdx = idx) => ({ idx, doneIdx });
const cs = (days, today, puzzles) => {
  const s = computeStreak(days, today, puzzles);
  return [s.current, s.max];
};

eq('empty', cs([], 10), [0, 0]);
eq('on date counts', countsForStreak(d(5, 5)), true);
eq('next day counts (48 h)', countsForStreak(d(5, 6)), true);
eq('two days late = archive, no', countsForStreak(d(5, 7)), false);
eq('unfinished, no', countsForStreak({ idx: 5, doneIdx: null }), false);
eq('finished before its date (author mode), no', countsForStreak(d(5, 4)), false);

eq('3 days up to today', cs([d(8), d(9), d(10)], 10), [3, 3]);
eq('today pending: streak from yesterday', cs([d(8), d(9)], 10), [2, 2]);
eq('today + yesterday pending', cs([d(7), d(8)], 10), [2, 2]);
eq('3 days missed: broken', cs([d(5), d(6)], 10), [0, 2]);
eq('yesterday played today (late) keeps it', cs([d(8), d(9, 10), d(10)], 10), [3, 3]);
eq('archive catch-up does not glue the gap', cs([d(5), d(6), d(7, 12), d(8), d(9)], 10), [2, 2]);
eq('max is the longest run', cs([d(1), d(2), d(3), d(4), d(7), d(8)], 9), [2, 4]);
eq('loss/give-up = finished = counts (rule is on doneIdx only)', cs([d(9), d(10)], 10), [2, 2]);
eq('puzzle gap (no day 6) does not break', cs([d(4), d(5), d(7)], 7, [4, 5, 7]), [3, 3]);
eq('without puzzle list a missing day breaks', cs([d(4), d(5), d(7)], 7), [1, 2]);
eq('data ran out: days past the last puzzle are gaps', cs([d(1), d(2)], 6, [0, 1, 2]), [2, 2]);
eq('negative pre-launch day', cs([d(-1), d(0)], 0), [2, 2]);

if (fail) {
  console.log(`\n${fail} FAILED`);
  process.exit(1);
}
console.log('\nall PASS');
