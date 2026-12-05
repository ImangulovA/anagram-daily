<script>
  // Header sign-in button / avatar initial. PLATFORM code. Renders nothing when
  // ACCOUNTS_API is '' (feature off). Text RU by default, EN when GAME.lang==='en'.
  import { onMount } from 'svelte';
  import { GAME } from '$lib/game/index.js';
  import {
    accountsEnabled,
    cachedUser,
    onUserChange,
    startup,
    signInGoogle,
    signInEmail,
    signOut,
    accountUrl
  } from './account.js';
  import { OPEN_SIGNIN_EVENT } from './prompt.js';

  const EN = GAME.lang === 'en';
  const T = EN
    ? {
        signIn: 'Sign in',
        google: 'Sign in with Google',
        or: 'or by email',
        email: 'you@example.com',
        send: 'Send link',
        sent: 'Check your inbox: we sent a sign-in link to',
        sentHint: 'It should arrive within a minute. Nothing? Check your spam folder. The link works for 15 minutes.',
        resend: 'Send again',
        resent: 'Sent again.',
        other: 'Use another address',
        failed: 'Could not send. Try again later.',
        bad: 'Enter an email address',
        why: 'Keeps your history and streaks on every device.',
        as: 'Signed in as',
        cabinet: 'My account',
        friends: 'Friends',
        out: 'Sign out',
        close: 'Close'
      }
    : {
        signIn: 'Войти',
        google: 'Войти через Google',
        or: 'или по почте',
        email: 'вы@example.com',
        send: 'Прислать ссылку',
        sent: 'Проверьте почту: мы отправили ссылку для входа на',
        sentHint: 'Письмо придёт в течение минуты. Нет письма? Загляните в «Спам». Ссылка действует 15 минут.',
        resend: 'Отправить ещё раз',
        resent: 'Отправили ещё раз.',
        other: 'Другой адрес',
        failed: 'Не получилось отправить. Попробуйте позже.',
        bad: 'Введите адрес почты',
        why: 'История и серии сохранятся на всех ваших устройствах.',
        as: 'Вошли как',
        cabinet: 'Личный кабинет',
        friends: 'Друзья',
        out: 'Выйти',
        close: 'Закрыть'
      };

  const enabled = accountsEnabled();
  let user = $state(enabled ? cachedUser() : null);
  let open = $state(false);
  let email = $state('');
  let status = $state(''); // '' | sending | sent | failed | bad
  let sentTo = $state('');
  let resending = $state(false);
  let resent = $state(false);
  let root;

  onMount(() => {
    if (!enabled) return;
    const off = onUserChange((u) => (user = u));
    startup(GAME.id);
    const onDoc = (e) => {
      // composedPath: a re-render may have removed the clicked node already
      if (open && root && !e.composedPath().includes(root)) open = false;
    };
    const onKey = (e) => {
      if (e.key === 'Escape') open = false;
    };
    // The end-screen sign-in prompt (AcctPrompt) asks us to open the sheet. Deferred:
    // the same click would otherwise reach onDoc and close it again.
    const onAsk = () =>
      setTimeout(() => {
        if (user) return;
        window.scrollTo({ top: 0, behavior: 'smooth' });
        open = true;
      }, 0);
    window.addEventListener(OPEN_SIGNIN_EVENT, onAsk);
    document.addEventListener('click', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      off();
      window.removeEventListener(OPEN_SIGNIN_EVENT, onAsk);
      document.removeEventListener('click', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  });

  async function sendLink(e) {
    e.preventDefault();
    const v = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
      status = 'bad';
      return;
    }
    status = 'sending';
    const ok = await signInEmail(v, { lang: EN ? 'en' : 'ru' });
    sentTo = v;
    resent = false;
    status = ok ? 'sent' : 'failed';
  }

  async function resend() {
    resending = true;
    const ok = await signInEmail(sentTo, { lang: EN ? 'en' : 'ru' });
    resending = false;
    resent = ok;
    if (!ok) status = 'failed';
  }

  async function doSignOut() {
    open = false;
    await signOut();
  }
</script>

{#if enabled}
  <div class="acct" bind:this={root}>
    {#if user}
      <button
        class="avatar"
        onclick={() => (open = !open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="{T.as} {user.name}">{user.initial}</button
      >
      {#if open}
        <div class="sheet menu" role="menu">
          <div class="who">{T.as} <strong>{user.name}</strong></div>
          <a class="item" role="menuitem" href={accountUrl()}>{T.cabinet}</a>
          <a class="item" role="menuitem" href={accountUrl().replace('/account/', '/friends/') + (EN ? '?lang=en' : '')}
            >{T.friends}</a
          >
          <button class="item" role="menuitem" onclick={doSignOut}>{T.out}</button>
        </div>
      {/if}
    {:else}
      <button class="signin" onclick={() => (open = !open)} aria-expanded={open}>{T.signIn}</button>
      {#if open}
        <div class="sheet" role="dialog" aria-label={T.signIn}>
          <p class="why">{T.why}</p>
          <button class="primary" onclick={() => signInGoogle()}>
            <span class="g" aria-hidden="true">G</span>{T.google}
          </button>
          <div class="or">{T.or}</div>
          {#if status === 'sent'}
            <p class="ok">{T.sent} <strong>{sentTo}</strong></p>
            <p class="why">{resent ? T.resent + ' ' : ''}{T.sentHint}</p>
            <div class="row">
              <button class="btn" type="button" disabled={resending} onclick={resend}>{T.resend}</button>
              <button class="link" type="button" onclick={() => ((status = ''), (resent = false))}>{T.other}</button>
            </div>
          {:else}
            <form onsubmit={sendLink}>
              <input
                type="email"
                autocomplete="email"
                placeholder={T.email}
                bind:value={email}
                aria-label="email"
              />
              <button class="btn" type="submit" disabled={status === 'sending'}>{T.send}</button>
            </form>
            {#if status === 'failed'}<p class="err">{T.failed}</p>{/if}
            {#if status === 'bad'}<p class="err">{T.bad}</p>{/if}
          {/if}
        </div>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .acct {
    position: relative;
  }
  .signin,
  .avatar {
    border: var(--border);
    background: var(--accent);
    color: #111;
    box-shadow: var(--shadow);
    border-radius: 8px;
    padding: 4px 10px;
    font: 700 14px var(--sans);
    cursor: pointer;
  }
  .avatar {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 50%;
    font: 800 15px var(--sans);
    text-transform: uppercase;
  }
  .signin:active,
  .avatar:active,
  .primary:active,
  .btn:active {
    transform: translate(2px, 2px);
    box-shadow: none;
  }
  .sheet {
    position: absolute;
    right: 0;
    top: calc(100% + 10px);
    z-index: 50;
    width: min(300px, calc(100vw - 32px));
    background: var(--surface);
    color: var(--ink);
    border: var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sheet.menu {
    width: min(240px, calc(100vw - 32px));
    padding: 6px;
    gap: 0;
  }
  .why {
    margin: 0;
    font-size: 13px;
    color: var(--muted);
    line-height: 1.4;
  }
  .primary {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: var(--border);
    background: var(--accent);
    color: #111;
    box-shadow: 3px 3px 0 var(--ink);
    border-radius: 10px;
    padding: 9px 12px;
    font: 800 15px var(--sans);
    cursor: pointer;
  }
  .g {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: #fff;
    border: 2px solid #111;
    font: 800 12px var(--sans);
  }
  .or {
    text-align: center;
    font-size: 12px;
    color: var(--muted);
    font-family: var(--mono);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  input {
    border: var(--border);
    border-radius: 8px;
    padding: 8px 10px;
    font: 500 15px var(--sans);
    background: var(--surface-2);
    color: var(--ink);
    min-width: 0;
  }
  input:focus {
    outline: 3px solid var(--accent-2);
    outline-offset: 1px;
  }
  .btn {
    border: var(--border);
    background: var(--surface);
    color: var(--ink);
    box-shadow: 3px 3px 0 var(--ink);
    border-radius: 10px;
    padding: 8px 12px;
    font: 700 14px var(--sans);
    cursor: pointer;
  }
  .btn:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
  }
  .link {
    background: none;
    border: 0;
    padding: 4px 0;
    cursor: pointer;
    font: 600 14px var(--sans);
    color: var(--ink);
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;
  }
  .ok,
  .err {
    margin: 0;
    font-size: 13px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .err {
    color: var(--bad);
    font-weight: 600;
  }
  .who {
    padding: 8px 10px 10px;
    font-size: 13px;
    color: var(--muted);
    border-bottom: 2px dashed var(--muted);
    margin-bottom: 4px;
    overflow-wrap: anywhere;
  }
  .who strong {
    color: var(--ink);
  }
  .item {
    display: block;
    width: 100%;
    text-align: left;
    background: none;
    border: 0;
    border-radius: 8px;
    padding: 9px 10px;
    font: 600 15px var(--sans);
    color: var(--ink);
    text-decoration: none;
    cursor: pointer;
  }
  /* phones: full-width sheet with a 16 px margin (top stays under the button) */
  @media (max-width: 480px) {
    .sheet,
    .sheet.menu {
      position: fixed;
      top: auto;
      left: 16px;
      right: 16px;
      width: auto;
      margin-top: 10px;
    }
  }
  .item:hover,
  .item:focus-visible {
    background: var(--accent);
    color: #111;
    outline: none;
  }
</style>
