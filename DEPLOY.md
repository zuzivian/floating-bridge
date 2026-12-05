# Deploying the room server (Cloudflare)

The online rooms run as one Cloudflare Worker with a Durable Object per room. **It deploys automatically: every merge to `master` is built and deployed by Cloudflare Workers Builds** (see "Automatic deploys" below), and a manual `npx wrangler@4 deploy` remains as a fallback. No Cloudflare secrets go into GitHub. The free plan can't bill: if a limit is hit, requests fail until 00:00 UTC.

The static table (`web/`) is hosted separately on Vercel at bridge.natwong.dev. See "Static site" below.

## Player ratings: migration `v3` (Worker schema change)

The ratings PR adds a third Durable Object class, **`RatingsDO`**, with a `RATINGS` binding and a **`v3` migration** (`new_sqlite_classes = ["RatingsDO"]`) in `wrangler.toml`.
- **Merging it to `master` deploys it, migration included.** Workers Builds applies migrations automatically, as it did for `LimiterDO` in `v2`.
- The migration is additive: no class is renamed or deleted, and rooms in progress are untouched.
- It's SQLite-backed, which the free plan allows, and stays within its limits: one read and one write per rated hand.
- The room server works without the binding: ratings are skipped when `RATINGS` is missing.
- It went live with #40 (Workers Builds, 4 Dec 2026, version `e21d81da`).

### Rolling ratings back

**Don't `git revert` #40 as a whole.** That would remove the `RatingsDO` export and the `v3` entry from `wrangler.toml` while the class already exists in Cloudflare. Expect wrangler to refuse the deploy, and Workers Builds to fail. Pick one of these instead:

1. **Turn ratings off and keep the data (reversible, recommended).**
   - In `wrangler.toml`, delete only the `RATINGS` block under `[[durable_objects.bindings]]`.
   - Keep the `RatingsDO` class in `server/worker.js` and keep every `[[migrations]]` entry.
   - Merge to `master`. Rooms then skip ratings: no chips, no changes. Stored ratings stay untouched, and putting the block back turns ratings on again.
2. **Remove ratings and delete their data (irreversible).**
   - Keep `v1` to `v3` as they are and add a new migration:
     ```toml
     [[migrations]]
     tag = "v4"
     deleted_classes = ["RatingsDO"]
     ```
   - Remove the `RATINGS` binding, and remove the `RatingsDO` class from `server/worker.js` (and `server/ratings.js` if nothing else uses it).
   - Deploying this deletes every stored rating. Tags must keep increasing, so a later return of ratings would be `v5` with `new_sqlite_classes`.

Either way, the page copes: without ratings in the room state it shows no chip and no rating line.

What's stored, should anyone ask: one record per player key, `{ rating, games }`. A key is a truncated SHA-256 of a random device ID, so there are no names, rooms or history. The rooms themselves hold only the key too, never the raw ID.

## Lobby and quick match: migration `v4` (Worker schema change)

The lobby PR adds a fourth Durable Object class, **`LobbyDO`**, with a `LOBBY` binding and a **`v4` migration** (`new_sqlite_classes = ["LobbyDO"]`).
- **Merging it to `master` deploys it, migration included**, like `v2` and `v3`. The migration is additive, and rooms in progress are untouched.
- It's one instance for the service. It stores only open-table summaries (code, free seats, people, average rating, playing), each dropped after 10 minutes without a report and capped at 200. No names, tokens or player IDs.
- It's SQLite-backed (fits the free plan). A listed room writes to it only when its summary changes: someone sits, leaves, or a hand starts or ends.
- Without the binding, everything else works: `/api/lobby` lists nothing, quick match is off, and rooms don't report.

### Rolling the lobby back
As with ratings, **don't `git revert` the PR as a whole**: the `LobbyDO` export and the `v4` entry would go while the class exists.
1. **Turn it off (reversible):** delete only the `LOBBY` block under `[[durable_objects.bindings]]`. The menu then shows no open tables, "Find a game" reports it's unavailable, and private rooms carry on as before.
2. **Remove it:** keep `v1` to `v4` and add `[[migrations]] tag = "v5"` with `deleted_classes = ["LobbyDO"]`, then remove the binding and the class. That deletes only table summaries, which are rebuilt within minutes anyway if it ever returns (as `v6`).

## Leaderboard reports: reviewing them (optional secret, for Nat)

The leaderboard is opt-in: a nickname and a rating, established players only. Reports about nicknames go into a capped queue kept with the ratings in `RatingsDO`. **No new class and no migration.**
- **Without anyone reviewing**, a nickname reported by 3 different clients (hashed addresses) leaves the board automatically and can't be taken by anyone else.
- **To review the queue**, set an admin token as a Worker secret, a long random string of at least 16 characters: `npx wrangler@4 secret put ADMIN_TOKEN`. Then:
  ```
  curl -H "Authorization: Bearer $TOKEN" https://floating-bridge-rooms.sgbridge.workers.dev/api/admin/reports
  curl -X POST -H "Authorization: Bearer $TOKEN" -d '{"nick":"someone","action":"restore"}' https://floating-bridge-rooms.sgbridge.workers.dev/api/admin/resolve
  ```
  `action` is `hide` (keep it off the board) or `restore` (clear its reports and show it again).
- Without the secret, or with a wrong token, the admin routes answer 404, exactly as if they didn't exist. The token is compared in constant time.

## Turn notifications (Web Push): one-time setup by Nat

The code ships dark: until the Worker has VAPID keys, `GET /api/push/key` returns `{"key":null}` and the menu doesn't offer notifications. There's no schema change and no new Durable Object: subscriptions live on the room seat and go when the room expires.

1. On your own machine, run `node scripts/vapid-keys.mjs`. It prints a key pair and writes nothing.
2. Store both keys as Worker secrets, never in the repository or GitHub. Each command prompts for its value:
   ```
   npx wrangler@4 secret put VAPID_PUBLIC_KEY
   npx wrangler@4 secret put VAPID_PRIVATE_KEY
   npx wrangler@4 secret put VAPID_SUBJECT      # optional: mailto:you@example.com
   ```
   Secrets survive Workers Builds deploys. `secret put` itself deploys a new version straight away.
3. Check: `curl https://floating-bridge-rooms.sgbridge.workers.dev/api/push/key` should return `{"key":"B…"}`.
4. On the iPhone, open the home-screen app, join a room, sit down, then choose Menu → Notify me on my turn → Allow.

Cost: none. Push services (Apple, Google, Mozilla) are free, and the Worker sends at most one request per turn, only to a seated player who turned it on and doesn't have the game on screen.
Turning it off: delete the two secrets (`npx wrangler@4 secret delete VAPID_PRIVATE_KEY`, and the same for the public key). The menu option disappears and nothing else changes.
Changing keys: every existing subscription stops working, so players turn notifications on again.

## Automatic deploys (Workers Builds)

Nat connected this repository to Cloudflare **Workers Builds** on 30 Nov 2026. On every push to `master`:

1. Cloudflare checks out the commit and runs the build command, **`npm test`**.
2. If the tests pass, it runs the deploy command, **`npx wrangler deploy`**, using `wrangler.toml`.

What this means in practice:
- **Merging is deploying.** A PR's server changes go live within minutes of the merge. There's no separate step.
- **A failing `npm test` blocks the deploy.** The previous version stays live, and the failed build shows in the Cloudflare dashboard (Workers & Pages → floating-bridge-rooms → Deployments).
- **New Durable Object classes and migrations are applied automatically.** For example, #30's `LimiterDO` and its `v2` migration went live with the first automatic build after it merged.
- **Credentials stay in Cloudflare.** The build runs with the Workers Builds connection, so nothing sensitive is stored in GitHub.

## Manual deploy (fallback)

Use this when Workers Builds is unavailable, or to deploy something other than `master`. It needs `npx wrangler@4 login` on your machine first (step 3 below).

```sh
git checkout master && git pull && npm test && npx wrangler@4 deploy
```

## First deploy (done 30 Nov 2026; kept for reference)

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
6. **Set the URL.** It lives in one place, `DEPLOYED_ROOM_SERVER` in `web/config.js`, and is set to `https://floating-bridge-rooms.sgbridge.workers.dev` (deployed 30 Nov 2026). Pages served from localhost keep using the local Node server.

## Abuse limits

The Worker refuses a client (HTTP 429, with `Retry-After`) when it either:
- creates more than **10 rooms in an hour**, or
- looks up more than **20 unknown room codes in an hour**; after that, every lookup is refused until the hour ends.

Counters live in a second Durable Object class, `LimiterDO`. It is SQLite-backed, which the free plan allows, and keyed by a SHA-256 hash of the client address, so raw IPs are never stored. Counters are deleted when their hour ends. `LimiterDO` and its `v2` migration in `wrangler.toml` are deployed automatically with `master`, so there's no manual step. The client address is hashed with a fixed, non-secret prefix: this is enough not to store raw IPs, but it isn't a secret salt. The limits are set in `server/limiter.js`.

## Allowed origins

Only pages served from the origins listed in `wrangler.toml` can create or join rooms:

```toml
ALLOWED_ORIGINS = "https://bridge.natwong.dev,http://localhost:8080"
```

To test from another address, such as a Vercel preview URL, add it there and merge the change: the automatic deploy applies it. Or use a manual deploy for a quick test.

## Later

| Task | Command |
| --- | --- |
| Update after new code is merged | Nothing to do: Workers Builds deploys `master`. Manual fallback: `git pull && npm test && npx wrangler@4 deploy` |
| See build and deploy history | Cloudflare dashboard → Workers & Pages → floating-bridge-rooms → Deployments |
| Watch live logs | `npx wrangler@4 tail` |
| Take it down completely | `npx wrangler@4 delete` |

## Static site (Vercel)

`web/index.html` loads `../engine/*.js` directly, so Vercel must serve the **repository root** as static files:

- Framework: **Other**
- Build command: none
- Output directory: `.`

The root `index.html` redirects to `web/`.

The installable app needs nothing extra from Vercel. `web/sw.js` is a plain static file, and its scope is `/web/`. It caches only same-origin files, and never `/api/` or the Worker origin. Its `VERSION` is a hash of every precached file. After changing anything under `web/` or `engine/`, run `node scripts/sw-version.mjs`; `npm test` fails until you do. Installed copies then download the new version in the background and show **Update ready** in the menu. They reload only when the player taps it, never mid-hand by themselves. Invite links look like `https://bridge.natwong.dev/web/?room=K7PQM`.

## Local development (no Cloudflare needed)

```sh
npm start        # http://localhost:8080 — local play and online rooms, in memory
```

Open two browsers, or a normal and a private window, to play each other. `node scripts/e2e-online.cjs` runs a two-player browser test if Playwright is installed.
