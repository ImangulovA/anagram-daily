<script>
  // ===========================================================================
  // GAME SHELL — PLATFORM code, customized end screen for Anagram Daily (score
  // based: shows the score, reveals the three words, and a gated histogram).
  // ===========================================================================
  import { onDestroy } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  import { base } from '$app/paths';
  import { GAME } from '$lib/game/index.js';
  import {
    resolveDay,
    currentDay,
    todayIndex,
    fmtDate,
    msUntilLocalMidnight
  } from '$lib/platform/days.js';
  import { loadDay as loadRecord, saveDay } from '$lib/platform/storage.js';
  import { shareResult } from '$lib/platform/share.js';
  import AcctPrompt from '$lib/platform/AcctPrompt.svelte';
  import { makeTimer, fmtTime } from '$lib/platform/timer.js';
  import { submitStart, submitFinish, fetchAgg, statsEnabled } from '$lib/platform/api.js';
  import { applyUnlockFromUrl } from '$lib/platform/unlock.js';
  import { waitFirstSync } from '$lib/platform/account.js';
  import { resultsEnabled, submitResult, fetchResults, cachedPlace } from '$lib/platform/results.js';
  import AnimatedLogo from '$lib/AnimatedLogo.svelte';

  let dayIdx = $state(0);
  let puzzle = $state(null);
  let record = $state(null);
  let view = $state('loading'); // loading | home | intro | play | end | empty
  let isFuture = $state(false);
  let agg = $state(null);
  let place = $state(null); // { place, players } in the day's results table
  let untilMidnight = $state('');

  // Landing page (root URL, no ?day): today's puzzle index + its status.
  let homeIdx = $state(0);
  let homeStatus = $state('new'); // new | progress | done

  let timer = null;
  let tick = null;

  function teardown() {
    timer?.destroy();
    timer = null;
    if (tick) {
      clearInterval(tick);
      tick = null;
    }
  }

  // Accounts: a sync that lands after the page rendered (slow network, first
  // sign-in) re-reads the shown day, unless the player is mid-game.
  function onSynced(e) {
    if (e.detail?.game !== GAME.id) return;
    if (view === 'home') {
      if (!e.detail.changed.includes(homeIdx)) return;
      const rec = loadRecord(homeIdx);
      homeStatus = rec.finished ? 'done' : rec.started ? 'progress' : 'new';
      return;
    }
    if (!e.detail.changed.includes(dayIdx)) return;
    if (view !== 'intro' && view !== 'end') return;
    record = loadRecord(dayIdx);
    if (record.finished && view !== 'end') {
      timer?.destroy();
      timer = makeTimer(record.elapsedMs || 0);
      view = 'end';
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('acct:synced', onSynced);

  // Resolve the current URL into a view. Runs on first mount AND on every
  // client-side navigation (afterNavigate), because landing ⇄ puzzle share the
  // same route (only ?day changes) — SvelteKit does NOT remount then, so relying
  // on onMount alone would leave the page stuck on the previous view.
  let routeGen = 0;
  async function applyRoute() {
    teardown();
    const gen = ++routeGen;
    activeMark = -1;
    shared = '';
    showPuzzle = false;
    agg = null;
    record = null;
    puzzle = null;
    isFuture = false;

    const unlocked = applyUnlockFromUrl();
    // Accounts (feature on + signed in): wait up to 1.5 s for the first sync so
    // another device's progress shows; no-op when ACCOUNTS_API is ''.
    await waitFirstSync(GAME.id, 1500);
    if (gen !== routeGen) return; // a newer navigation took over
    const params = new URLSearchParams(location.search);
    const requested = params.get('day');

    // No ?day → landing page: today's puzzle plus a Play button.
    if (requested === null) {
      homeIdx = currentDay(new Date(), unlocked);
      const rec = loadRecord(homeIdx);
      homeStatus = rec.finished ? 'done' : rec.started ? 'progress' : 'new';
      view = 'home';
      return;
    }

    const autostart = params.get('start') === '1';
    dayIdx = resolveDay(requested, new Date(), unlocked);
    puzzle = GAME.loadDay(dayIdx);
    if (!puzzle) {
      view = 'empty';
      return;
    }
    isFuture = dayIdx > todayIndex();
    record = loadRecord(dayIdx);
    timer = makeTimer(record.elapsedMs || 0);

    if (record.finished) {
      view = 'end';
      loadPlace();
      // Backfill possibly-missed beacons (idempotent server-side). Read the
      // aggregates only after the finish is confirmed, so a recovered (earlier
      // lost) solve is reflected in the counts.
      submitStart(dayIdx);
      Promise.resolve(
        submitFinish(dayIdx, record.elapsedMs || 0, GAME.scoreOf ? GAME.scoreOf(record.result) : null)
      ).then(() => loadAgg({ settle: true }));
    } else if (record.started) {
      submitStart(dayIdx);
      timer.start();
      view = 'play';
    } else if (autostart) {
      // Arrived via the landing "Play" button: skip the intro card, but let the
      // timer start on the first interaction (handleStart), same as beginPlay.
      view = 'play';
    } else {
      view = 'intro';
    }

    tick = setInterval(() => {
      untilMidnight = fmtTime(msUntilLocalMidnight());
    }, 1000);
    untilMidnight = fmtTime(msUntilLocalMidnight());
  }

  afterNavigate(() => applyRoute());
  onDestroy(() => {
    teardown();
    if (typeof window !== 'undefined') window.removeEventListener('acct:synced', onSynced);
  });

  function persist() {
    saveDay(dayIdx, record);
  }
  function beginPlay() {
    view = 'play';
  }

  // --- callbacks handed to the game component -------------------------------
  function handleStart() {
    if (!record.started) {
      record.started = true;
      record.startedAt = Date.now();
      record.live = dayIdx === todayIndex();
      timer.start();
      persist();
      submitStart(dayIdx);
    }
  }
  function handleProgress(state) {
    record.state = state;
    record.elapsedMs = timer.elapsed();
    persist();
  }
  async function handleFinish(result) {
    const ms = timer.stop();
    record.finished = true;
    record.finishedAt = Date.now();
    record.elapsedMs = ms;
    record.result = { ...result, ms };
    // `live` mirrors the other games' semantics for the hub badge.
    record.live = dayIdx === todayIndex();
    persist();
    view = 'end';
    // Wait for the finish to be recorded before reading aggregates, so the end
    // screen counts our own solve. (settle: true adds a short buffer on top, in
    // case D1's read-after-write lags slightly behind the write ack.)
    loadPlace();
    await submitFinish(dayIdx, ms, GAME.scoreOf ? GAME.scoreOf(record.result) : null);
    loadAgg({ settle: true });
  }

  // Results table: send the first finish (once; retried on later visits), then
  // read our place. Silent no-op when accounts/results are off.
  async function loadPlace() {
    if (!resultsEnabled()) return;
    place = cachedPlace(dayIdx);
    const sent = await submitResult(dayIdx, record);
    if (sent) place = sent;
    const d = await fetchResults(dayIdx);
    if (d?.me) place = { place: d.me.place, players: d.players };
  }
  const ordEn = (n) => {
    const m100 = n % 100, m10 = n % 10;
    const suf = m100 >= 11 && m100 <= 13 ? 'th' : m10 === 1 ? 'st' : m10 === 2 ? 'nd' : m10 === 3 ? 'rd' : 'th';
    return `${n}${suf}`;
  };

  // --- end screen -----------------------------------------------------------
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function loadAgg({ settle = false } = {}) {
    if (!statsEnabled()) return;
    agg = await fetchAgg([dayIdx]);
    if (settle) {
      // Give a just-submitted finish a moment to become visible, then refresh
      // so our own solve is reflected in the counts and time distribution.
      await sleep(1200);
      const fresh = await fetchAgg([dayIdx]);
      if (fresh) agg = fresh;
    }
  }
  function dayAgg() {
    return agg?.agg?.[dayIdx] || null;
  }

  function trimNum(n) {
    if (typeof n !== 'number' || Number.isNaN(n)) return '—';
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
  }

  // Histogram: 0..20 in 0.5 steps (41 buckets). Only rendered with 10+ finishers.
  function histBars(a) {
    const counts = {};
    let maxN = 1;
    (a.hist || []).forEach((h) => {
      const k = Math.round(h.score * 2);
      counts[k] = (counts[k] || 0) + h.n;
      if (counts[k] > maxN) maxN = counts[k];
    });
    const mine = record?.result?.score;
    const mineKey = typeof mine === 'number' ? Math.round(mine * 2) : -1;
    const bars = [];
    for (let k = 0; k <= 40; k++) {
      const n = counts[k] || 0;
      bars.push({
        h: Math.round((n / maxN) * 60) + (n > 0 ? 4 : 0),
        you: k === mineKey,
        title: `${k / 2} pts · ${n} player${n === 1 ? '' : 's'}`
      });
    }
    return bars;
  }

  function shareText() {
    const url = `${location.origin}${base}/`;
    return GAME.shareLine(record.result, dayIdx, url);
  }

  // End-screen emoji recap: the same marks that go into the share block, decoded
  // into a small legend (the hint/check emojis aren't self-explanatory).
  const MARK_LEGEND = [
    ['⭐', 'Clean solve, no help'],
    ['💀', 'Gave up'],
    ['🟨', 'Source word revealed'],
    ['🔤', 'Source letter hint'],
    ['💡', 'Clue revealed'],
    ['🎯', 'Answer letter hint'],
    ['🔍', 'Check used'],
    ['❌', 'Wrong guess']
  ];
  function markLegend() {
    const marks = record?.result?.marks || '';
    const chars = [...marks];
    return MARK_LEGEND.map(([emoji, label]) => {
      const n = chars.filter((c) => c === emoji).length;
      return { emoji, label, n };
    }).filter((row) => row.n > 0);
  }
  // Which mark's tooltip is open (tap to toggle on mobile; also shows on hover).
  let activeMark = $state(-1);
  function toggleMark(e, i) {
    e.stopPropagation();
    activeMark = activeMark === i ? -1 : i;
  }
  let shared = $state('');
  let showPuzzle = $state(false); // end screen: preview the solved puzzle

  let shareFallback = $state(''); // shown when no copy route worked (in-app browsers)

  // Phones: native share sheet; desktop: clipboard (platform/share.js).
  async function share() {
    const text = shareText();
    shareFallback = '';
    const how = await shareResult(text);
    if (how === 'copied') {
      shared = 'Copied!';
      setTimeout(() => (shared = ''), 2000);
    } else if (how === 'failed') {
      shared = 'Copy the result below:';
      shareFallback = text;
    } else {
      shared = '';
    }
  }
</script>

<svelte:window onclick={() => (activeMark = -1)} />

{#if view === 'loading'}
  <p class="status">Loading…</p>
{:else if view === 'empty'}
  <div class="card">
    <h1>No puzzle for this day</h1>
    <p class="muted">This day isn't available yet. <a href="{base}/archive">Open the archive →</a></p>
  </div>
{:else if view === 'home'}
  <div class="card home">
    <div class="hero-logo"><AnimatedLogo fontSize="clamp(26px, 8vw, 40px)" link={false} /></div>
    <p class="muted">{GAME.tagline}</p>

    <a
      class="primary bigbtn"
      href="{base}/?day={homeIdx}{homeStatus === 'done' ? '' : '&start=1'}"
    >
      {homeStatus === 'done'
        ? "See today's result"
        : homeStatus === 'progress'
          ? 'Resume today'
          : 'Play today'}
    </a>

    <p class="home-status">
      {#if homeStatus === 'done'}
        <span class="badge done">✓ Solved today</span>
      {:else if homeStatus === 'progress'}
        <span class="badge progress">… In progress</span>
      {:else}
        <span class="badge new">• New puzzle</span>
      {/if}
    </p>

    <p class="home-day">Day {homeIdx} · {fmtDate(homeIdx)}</p>

    <div class="home-links">
      <a href="{base}/archive">Archive →</a>
      <a href="{base}/stats">Stats →</a>
    </div>
  </div>
{:else}
  <div class="daybar">
    <span class="daychip" class:future={isFuture}>
      #{dayIdx} · {fmtDate(dayIdx)}{#if isFuture} · preview{/if}
    </span>
  </div>

  {#if view === 'intro'}
    <div class="card intro">
      <h1>{GAME.title}</h1>
      <p class="muted">{GAME.tagline}</p>
      {#if isFuture}<p class="future-note">🔓 Author mode: future day</p>{/if}
      <button class="primary" onclick={beginPlay}>Play</button>
    </div>
  {/if}

  {#if view === 'play'}
    <div class="card">
      <GAME.component
        {puzzle}
        {dayIdx}
        saved={record.state}
        onstart={handleStart}
        onprogress={handleProgress}
        onfinish={handleFinish}
      />
    </div>
  {/if}

  {#if view === 'end'}
    <div class="card end">
      <h1>{record.result?.won ? '🎉 Solved!' : 'Gave up'}</h1>
      <div class="bigscore">
        {trimNum(record.result?.score)} <span>/ {record.result?.max ?? 20}</span>
        {#if GAME.resultEmoji(record.result?.score)}
          <span class="celebrate">{GAME.resultEmoji(record.result.score)}</span>
        {/if}
      </div>

      {#if markLegend().length}
        <div class="marks">
          {#each markLegend() as row, i}
            <span
              class="mark"
              class:open={activeMark === i}
              role="button"
              tabindex="0"
              aria-label="{row.label}{row.n > 1 ? ` ×${row.n}` : ''}"
              onclick={(e) => toggleMark(e, i)}
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleMark(e, i);
                }
              }}
            >
              <span class="mark-emoji">{row.emoji.repeat(row.n)}</span>
              <span class="tip">{row.label}{row.n > 1 ? ` ×${row.n}` : ''}</span>
            </span>
          {/each}
        </div>
      {/if}

      <div class="reveal">
        {#each [['1', puzzle.a], ['2', puzzle.b], ['★', puzzle.c]] as pair}
          <div class="reveal-row">
            <div class="rw">{pair[1].word}</div>
            <div class="rd">{pair[1].clue}</div>
          </div>
        {/each}
      </div>

      {#if dayAgg()}
        {@const a = dayAgg()}
        <div class="global">
          <h2>Today across all players</h2>
          <div class="grow">
            <div><span class="num">{a.started}</span><span class="lbl">started</span></div>
            <div><span class="num">{a.finished}</span><span class="lbl">finished</span></div>
            <div><span class="num">{trimNum(a.avgScore)}</span><span class="lbl">avg</span></div>
            <div><span class="num">{trimNum(a.modeScore)}</span><span class="lbl">most common</span></div>
          </div>

          {#if a.hist && a.hist.length && (a.finished || 0) >= 10}
            <div class="hist">
              {#each histBars(a) as bar}
                <div class="bar" class:you={bar.you} style="height:{bar.h}px" title={bar.title}></div>
              {/each}
            </div>
            <div class="hist-axis"><span>0</span><span>10</span><span>20</span></div>
            {#if typeof record?.result?.score === 'number'}
              <p class="hist-note">The gold bar is your score ({trimNum(record.result.score)}/20).</p>
            {/if}
          {:else if a.hist && a.hist.length}
            <p class="hist-note">Score distribution appears once 10+ players have finished today.</p>
          {/if}
        </div>
      {/if}

      {#if place}
        <p class="place">
          {#if place.place}You placed <b>{ordEn(place.place)}</b> of {place.players}{:else}Players: {place.players}{/if}
          · <a href="{base}/results?day={dayIdx}">Daily leaderboard →</a>
        </p>
      {/if}

      <div class="actions">
        <button class="primary" onclick={share}>Share</button>
        <button class="ghost btnlike" onclick={() => (showPuzzle = !showPuzzle)}>
          {showPuzzle ? 'Hide puzzle' : 'View puzzle'}
        </button>
        <a class="ghost" href="{base}/stats">All stats →</a>
        <a class="ghost" href="{base}/archive">Archive →</a>
      </div>
      {#if shared}<p class="copied">{shared}</p>{/if}
      {#if shareFallback}
        <textarea
          class="share-fallback"
          readonly
          rows="5"
          value={shareFallback}
          onfocus={(e) => e.currentTarget.select()}
          onclick={(e) => e.currentTarget.select()}
        ></textarea>
      {/if}

      {#if showPuzzle}
        <div class="preview">
          <GAME.component
            {puzzle}
            {dayIdx}
            saved={record.state}
            reveal={true}
            onstart={() => {}}
            onprogress={() => {}}
            onfinish={() => {}}
          />
        </div>
      {/if}

      <AcctPrompt />

      <p class="nextgame">Next puzzle in {untilMidnight}</p>
    </div>
  {/if}
{/if}

<style>
  .place {
    margin: 4px 0 14px;
    font-size: 16px;
  }
  .place a {
    color: var(--ink);
    font-weight: 600;
  }
  .status {
    text-align: center;
    color: var(--muted);
    margin-top: 40px;
  }
  .daybar {
    display: flex;
    justify-content: center;
    margin-bottom: 12px;
  }
  .daychip {
    font-family: var(--mono);
    font-size: 13px;
    border: var(--border);
    background: var(--surface);
    box-shadow: var(--shadow);
    border-radius: 999px;
    padding: 4px 12px;
  }
  .daychip.future {
    border-style: dashed;
    color: var(--accent-2);
  }
  .card {
    background: var(--surface);
    border: var(--border);
    box-shadow: var(--shadow);
    border-radius: 14px;
    padding: 22px;
  }
  .intro,
  .end,
  .home {
    text-align: center;
  }
  .hero-logo {
    margin: 6px 0 10px;
  }
  .bigbtn {
    display: inline-block;
    margin: 18px 0 10px;
    text-decoration: none;
    font-size: 18px;
    padding: 12px 28px;
  }
  .badge {
    font-family: var(--mono);
    font-size: 13px;
    border-radius: 999px;
    padding: 3px 12px;
    border: var(--border);
  }
  .badge.done {
    background: color-mix(in srgb, var(--good) 22%, var(--surface));
    color: var(--good);
  }
  .badge.progress {
    background: color-mix(in srgb, var(--accent) 30%, var(--surface));
  }
  .badge.new {
    background: var(--surface);
    color: var(--accent-2);
  }
  .home-status {
    margin: 0 0 12px;
  }
  .home-day {
    color: var(--muted);
    font-family: var(--mono);
    font-size: 13px;
    margin: 0 0 16px;
  }
  .home-links {
    display: flex;
    justify-content: center;
    gap: 18px;
    border-top: var(--border);
    padding-top: 14px;
  }
  .home-links a {
    color: var(--ink);
    font-weight: 600;
    text-decoration: none;
  }
  .home-links a:hover {
    text-decoration: underline;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 26px;
  }
  h2 {
    font-size: 16px;
    margin: 0 0 10px;
  }
  .muted {
    color: var(--muted);
  }
  .future-note {
    color: var(--accent-2);
    font-weight: 600;
  }
  .primary {
    border: var(--border);
    background: var(--accent);
    color: #111;
    box-shadow: var(--shadow);
    border-radius: 10px;
    padding: 10px 22px;
    font-weight: 800;
    font-size: 16px;
    cursor: pointer;
  }
  .primary:active {
    transform: translate(2px, 2px);
    box-shadow: none;
  }
  .ghost {
    color: var(--ink);
    font-weight: 600;
    text-decoration: none;
    font-size: 15px;
  }
  .ghost:hover {
    text-decoration: underline;
  }
  .celebrate {
    font-size: 24px;
    margin-left: 6px;
    vertical-align: middle;
  }
  .bigscore {
    font-family: var(--mono);
    font-size: 44px;
    font-weight: 900;
    margin: 6px 0 14px;
  }
  .bigscore span {
    font-size: 22px;
    color: var(--muted);
  }
  .marks {
    font-size: 26px;
    margin: 0 0 12px;
    line-height: 1.2;
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .mark {
    position: relative;
    cursor: help;
    border-radius: 8px;
    padding: 2px 4px;
  }
  .mark:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .mark-emoji {
    letter-spacing: 2px;
  }
  .tip {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    transform: translateX(-50%) translateY(4px);
    background: var(--ink);
    color: var(--surface);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0;
    white-space: nowrap;
    padding: 5px 9px;
    border-radius: 8px;
    opacity: 0;
    pointer-events: none;
    transition:
      opacity 0.12s ease,
      transform 0.12s ease;
    z-index: 5;
  }
  .tip::after {
    content: '';
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(-50%);
    border: 5px solid transparent;
    border-top-color: var(--ink);
  }
  .mark:hover .tip,
  .mark.open .tip {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
  .reveal {
    text-align: left;
    margin: 10px 0;
  }
  .reveal-row {
    border-top: 2px dashed var(--muted);
    padding: 10px 0;
  }
  .rw {
    font-family: var(--mono);
    font-weight: 900;
    font-size: 20px;
    letter-spacing: 2px;
  }
  .rd {
    color: var(--muted);
    font-size: 14px;
  }
  .global {
    border-top: var(--border);
    margin-top: 16px;
    padding-top: 14px;
  }
  .grow {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 18px;
    margin: 10px 0 14px;
  }
  .grow div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .num {
    font-family: var(--mono);
    font-size: 22px;
    font-weight: 700;
  }
  .lbl {
    color: var(--muted);
    font-size: 12px;
  }
  .hist {
    display: flex;
    align-items: flex-end;
    gap: 3px;
    height: 66px;
    justify-content: center;
  }
  .hist .bar {
    width: 10px;
    background: var(--muted);
    border: 2px solid var(--ink);
    border-bottom: none;
    border-radius: 4px 4px 0 0;
    min-height: 3px;
    opacity: 0.55;
  }
  .hist .bar.you {
    background: var(--accent);
    opacity: 1;
  }
  .hist-axis {
    display: flex;
    justify-content: space-between;
    font-family: var(--mono);
    font-size: 10px;
    color: var(--muted);
    margin-top: 4px;
    max-width: 460px;
    margin-inline: auto;
  }
  .hist-note {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
    margin-top: 6px;
  }
  .actions {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 18px;
    margin-top: 18px;
  }
  .btnlike {
    background: none;
    border: none;
    cursor: pointer;
    font-family: inherit;
    padding: 0;
  }
  .preview {
    margin-top: 18px;
    padding-top: 16px;
    border-top: var(--border);
    text-align: left;
  }
  .copied {
    color: var(--good);
    font-size: 14px;
    margin: 8px 0 0;
  }
  .share-fallback {
    display: block;
    width: 100%;
    max-width: 420px;
    margin: 6px auto 0;
    padding: 8px;
    box-sizing: border-box;
    font: inherit;
    font-size: 14px;
    line-height: 1.4;
    color: inherit;
    background: transparent;
    border: 1px solid currentColor;
    border-radius: 8px;
    resize: none;
  }
  .nextgame {
    color: var(--muted);
    font-family: var(--mono);
    font-size: 13px;
    margin: 16px 0 0;
  }
</style>
