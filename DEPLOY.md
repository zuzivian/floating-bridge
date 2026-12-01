# Deploying the room server (Cloudflare)

The online rooms run as one Cloudflare Worker with a Durable Object per room. Nat deploys it by hand. No Cloudflare secrets go into GitHub, and the free plan can't bill: if a limit is hit, requests fail until 00:00 UTC.

The static table (`web/`) is hosted separately on Vercel at bridge.natwong.dev. See "Static site" below.

## First deploy (about 10 minutes)

1. **Create the account.** Sign up at <https://dash.cloudflare.com/sign-up> on the **Free** plan and verify your email. No card should be needed. Open **Workers & Pages** once and accept or choose your `*.workers.dev` subdomain.
2. **Get the code.** You need Node 22+.
   ```sh
   git clone https://github.com/zuzivian/floating-bridge && cd floating-bridge
   ```
3. **Log in.** This opens a browser window to authorise wrangler, and the credential stays on your machine.
   ```sh
   npx wrangler@4 login
   ```
4. **Deploy:**
   ```sh
   npx wrangler@4 deploy
   ```
   It ends by printing a URL like `https://floating-bridge-rooms.<your-subdomain>.workers.dev`.
5. **Smoke test.** This should print `{"code":"XXXXX"}`:
   ```sh
   curl -X POST https://floating-bridge-rooms.<your-subdomain>.workers.dev/api/rooms
   ```
6. **Paste the URL.** Put it in `web/config.js`:
   ```js
   export const ROOM_SERVER_URL = 'https://floating-bridge-rooms.<your-subdomain>.workers.dev';
   ```
   Either commit that line yourself or send the URL to Sinny. That's the only place it lives.

## Abuse limits

The Worker refuses a client (HTTP 429, with `Retry-After`) when it either:
- creates more than **10 rooms in an hour**, or
- looks up more than **20 unknown room codes in an hour**; after that, every lookup is refused until the hour ends.

Counters live in a second Durable Object class, `LimiterDO`. It is SQLite-backed, which the free plan allows, and keyed by a SHA-256 hash of the client address, so raw IPs are never stored. Counters are deleted when their hour ends. **After this change merges, Nat must run `npx wrangler@4 deploy` again.** That picks up `LimiterDO` and applies the `v2` migration in `wrangler.toml`; until then the live Worker has no limits. The client address is hashed with a fixed, non-secret prefix: this is enough not to store raw IPs, but it isn't a secret salt. The limits are set in `server/limiter.js`.

## Allowed origins

Only pages served from the origins listed in `wrangler.toml` can create or join rooms:

```toml
ALLOWED_ORIGINS = "https://bridge.natwong.dev,http://localhost:8080"
```

To test from another address, such as a Vercel preview URL, add it there and run `npx wrangler@4 deploy` again.

## Later

| Task | Command |
| --- | --- |
| Update after new code is merged | `git pull && npx wrangler@4 deploy` |
| Watch live logs | `npx wrangler@4 tail` |
| Take it down completely | `npx wrangler@4 delete` |

## Static site (Vercel)

`web/index.html` loads `../engine/*.js` directly, so Vercel must serve the **repository root** as static files:

- Framework: **Other**
- Build command: none
- Output directory: `.`

The root `index.html` redirects to `web/`. Invite links look like `https://bridge.natwong.dev/web/?room=K7PQM`.

## Local development (no Cloudflare needed)

```sh
npm start        # http://localhost:8080 — local play and online rooms, in memory
```

Open two browsers, or a normal and a private window, to play each other. `node scripts/e2e-online.cjs` runs a two-player browser test if Playwright is installed.
