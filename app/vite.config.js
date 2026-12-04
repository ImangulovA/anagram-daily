import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [sveltekit()],
  // Accounts (config.js ACCOUNTS_API = '/api'): in dev, /api goes to the local
  // accounts backend: `wrangler dev` of games-accounts or the in-memory mock
  // `node tools/acct_mock.mjs`, both on :8787. Same-origin for the page, so the
  // session cookie works exactly as on imangulov.uk.
  server: {
    proxy: { '/api': 'http://127.0.0.1:8787' }
  }
});
