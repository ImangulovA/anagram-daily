<script>
  // Soft sign-in prompt on the end screen (TODO B3). PLATFORM code. Rule and
  // storage in ./prompt.js; «Войти» opens the header AccountButton sheet.
  import { onMount } from 'svelte';
  import { GAME } from '$lib/game/index.js';
  import { accountsEnabled, cachedUser, onUserChange } from './account.js';
  import { promptDays, snoozePrompt, openSignIn } from './prompt.js';

  const EN = GAME.lang === 'en';
  let days = $state(0);

  onMount(() => {
    if (!accountsEnabled()) return;
    days = promptDays(cachedUser());
    return onUserChange((u) => (days = promptDays(u)));
  });

  function later() {
    snoozePrompt();
    days = 0;
  }

  const ruDays = (n) => {
    const m10 = n % 10,
      m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return 'день';
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'дня';
    return 'дней';
  };
</script>

{#if days}
  <div class="acct-prompt" role="note">
    <p>
      {#if EN}You have played on {days} days: sign in so your progress is not lost{:else}Вы играете уже {days}
        {ruDays(days)}: войдите, чтобы прогресс не пропал{/if}
    </p>
    <div class="row">
      <button class="in" onclick={openSignIn}>{EN ? 'Sign in' : 'Войти'}</button>
      <button class="later" onclick={later}>{EN ? 'Later' : 'Позже'}</button>
    </div>
  </div>
{/if}

<style>
  /* Tokens differ between games: the template has --ink = text and --border =
     shorthand; ru-catfishing has --text, --line (border colour) and --ink =
     shadow only. Fallbacks below work for both. */
  .acct-prompt {
    margin: 16px 0 4px;
    border: 2px solid var(--line, var(--ink));
    border-radius: 12px;
    box-shadow: 3px 3px 0 var(--ink);
    background: var(--surface-2, var(--surface));
    color: var(--text, var(--ink));
    padding: 12px 14px;
    text-align: left;
  }
  p {
    margin: 0 0 10px;
    font-weight: 600;
    line-height: 1.4;
  }
  .row {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  button {
    border: 2px solid var(--line, var(--ink));
    border-radius: 9px;
    padding: 7px 14px;
    font: 700 14px var(--sans);
    cursor: pointer;
  }
  .in {
    background: var(--accent);
    color: #111;
    box-shadow: 3px 3px 0 var(--ink);
  }
  .later {
    background: transparent;
    color: var(--text, var(--ink));
  }
  button:active {
    transform: translate(2px, 2px);
    box-shadow: none;
  }
</style>
