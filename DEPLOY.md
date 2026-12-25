# Deploying the room server (Cloudflare)

The online rooms run as one Cloudflare Worker with a Durable Object per room. **It deploys automatically: every merge to `master` is built and deployed by Cloudflare Workers Builds** (see "Automatic deploys" below), and a manual `npx wrangler@4 deploy` remains as a fallback. No Cloudflare secrets go into GitHub. The free plan can't bill: if a limit is hit, requests fail until 00:00 UTC.

The static table (`web/`) is hosted separately on Vercel at bridge.natwong.dev. See "Static site" below.

## Nat's checklist (Thursday): all optional

Nothing is required: everything below adds or checks something, and the game runs without any of it. All commands run from a checkout of this repository on your own machine. Secrets are typed at a prompt and never go into GitHub.

1. **Check the live Worker** (this week's changes deployed by themselves):
   ```
   curl https://floating-bridge-rooms.sgbridge.workers.dev/api/lobby          # {"tables":[...]}
   curl https://floating-bridge-rooms.sgbridge.workers.dev/api/leaderboard    # {"board":[...],"weekly":{"since":...,"board":[...],"lastWeek":[...]}}
   ```
   If `weekly` is missing from the second answer, the latest `master` hasn't deployed: see Cloudflare → Workers & Pages → floating-bridge-rooms → Deployments.
2. **Turn notifications:** VAPID keys, see "Turn notifications (Web Push)" below. About 5 minutes.
3. **Reviewing reports:** `ADMIN_TOKEN`, see "Leaderboard reports" below. About 2 minutes.
4. **Rate-limit secret `LIMITER_SALT` (approved 12 Dec; required once the salted-limiter PR merges).** Each client's rate-limit counter is named by an HMAC of its address under this secret. Without it, the Worker **refuses every rate-limited request** (creating, finding and joining rooms, reports, profile) with a clear 503, rather than fall back to a guessable name. **Set it before merging that PR**, because the merge deploys at once, and the current code ignores the secret, so setting it early is harmless:
   ```
   npx wrangler@4 secret put LIMITER_SALT
   ```
   That's `wrangler secret put LIMITER_SALT`. At the prompt, paste a long random value of at least 16 characters, for example the output of `openssl rand -hex 32`. Never put it in the repository or GitHub. Changing it later only resets the hour's counters.
5. **iPhone:** [docs/IPHONE-CHECKLIST.md](docs/IPHONE-CHECKLIST.md). It covers Add to Home Screen, VoiceOver, Dynamic Type, and notifications once step 2 is done.

## This week's changes (6–9 Dec 2026): no migrations, nothing to run

Each of these deployed automatically when it merged. None adds a Durable Object class, a migration or a secret. New data lives under new keys in existing objects.

| Change | Where its data lives | Kept for |
| --- | --- | --- |
| Abandoned seats reopen between hands (#58) | Room state (`lostSeats`: up to 8 tokens of players whose seat was given away) | The room's life |
| "Why did my rating move?" (#59) | Nothing stored: the explanation rides on the rating answer (RatingsDO `/rateHand`, internal only) | — |
| Table cap per player (#60) | `LimiterDO` named by the hashed player key (`createPlayer`: 6 an hour) | The hour |
| Same-network guard (#60) | Room storage `netSalts` (32 random bytes per UTC day, made by the room); seat `net` = HMAC-SHA256(salt, address), 8 bytes | Salt: today and yesterday. Keys: the room's life |
| One-way rating flow guard (#60) | RatingsDO `pairs`: `{ hash of two player keys: { start, flow } }`, capped at 5,000 | 24 hours |
| Reporter keys (#61) | RatingsDO `reporterSalts` (rotated daily); each report's `by` = HMAC keys, never an address. Old plain-hash `by` fields are deleted the first time the queue is read | Salt: today and yesterday. Reports: until reviewed |
| Quick reactions (#62) | Nothing stored: broadcast once | — |
| This week's leaderboard (#63) | RatingsDO `weekly`: `{ week: { player key: { gain, hands } } }`, **listed players only**. Leaving the board deletes the entries | This week and last |
| Turn clock (#65) | Room state (`clock`, `botMoves`, seat `timeouts`/`idleAway`); the room's `turnSecs` setting | The hand |
| Salted limiter names (12 Dec) | Nothing new stored: `LimiterDO` names become HMAC(`LIMITER_SALT`, address). Old plain-named counters expire within their hour | The hour |
| Rematch vote | Room state (`rematch`: the tokens of seated players who said yes) | Until the next hand is dealt |
| Your play, personal stats (#66) | **The player's device only** (its rating history gains `role` and `bot`). Nothing on the server | Until site data is cleared |

Rolling any of these back is an ordinary revert, because no migration is involved. Leftover keys (`pairs`, `weekly`, `reporterSalts`, `netSalts`) are harmless and can be left alone.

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
- **Without anyone reviewing**, a nickname reported by 3 different clients within 48 hours leaves the board automatically and can't be taken by anyone else. Reporters are told apart by HMAC keys under a secret, daily-rotated salt kept in `RatingsDO`. Addresses are never stored (#61).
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

The Worker refuses a request (HTTP 429, with `Retry-After`) when, within an hour:
- a client (network address) **creates more than 10 rooms**, counting "Create a room" and the new tables "Find a game" opens;
- a player (device ID) **opens more than 6 tables**, on any network (#60);
- a client **looks up more than 20 unknown room codes**; after that, every lookup is refused until the hour ends;
- a client **sends more than 10 leaderboard reports**, or makes **more than 120 profile requests**.

Counters live in `LimiterDO` (SQLite-backed, fine on the free plan) and are deleted when their hour ends. The limits are set in `server/limiter.js`.

**How clients are named.** A per-address `LimiterDO` is named by HMAC-SHA256(`LIMITER_SALT`, address), and a per-player one by the hashed player key. `LIMITER_SALT` is a Worker secret, item 4 of Nat's checklist above. **If it's missing or shorter than 16 characters, the Worker fails closed.** Every rate-limited route answers 503 ("The server is missing its rate-limit secret (LIMITER_SALT)…") and nothing is counted, while routes without a limit, such as `/api/lobby` and `/api/leaderboard`, keep working. A plain hash of an IPv4 address could be reversed by trying all 2^32 of them; under the secret it can't. Everything kept in storage about a network is salted too: room seats (`netKey`) and report authors (`reporterKeys`) use HMAC under random salts the Durable Objects make and keep themselves (#60, #61). The local dev server keeps its counters in memory only and needs no secret.

**Rating farming** is dampened rather than banned (#60). Two seats on the same network aren't rated against each other. Once 150 rating points have moved one way between two people in 24 hours, further hands in that direction are held at ±0 for them.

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

## Static site (Vercel git builds)

The web front (bridge.natwong.dev) deploys through Vercel's own git integration. GitHub Actions isn't involved. `vercel.json` in this repo holds the build and the headers. `scripts/build-site.mjs` copies only what the browser loads into `dist/`: the root redirect `index.html`, `web/` and `engine/`, at the same paths, because `web/` imports `../engine/*.js`. It publishes no server code, tests, scripts or notes. It has no dependencies and makes no network calls.

**For Nat to check in the Vercel project "bridge"** (Settings). Nothing here is a secret, and the repo holds no tokens or project IDs:

| Setting | Value |
|---|---|
| Git repository | `zuzivian/floating-bridge` |
| Production branch | `master` |
| Root directory | the repository root (leave blank) |
| Framework preset | Other |
| Build command | leave the override off, so `vercel.json`'s `node scripts/build-site.mjs dist` is used |
| Output directory | leave the override off, so `vercel.json`'s `dist` is used |
| Install command | default (there are no dependencies) |
| Domain | `bridge.natwong.dev` assigned to Production |

- Every merge to `master` then deploys by itself, and each PR gets a preview URL. Neither uses GitHub Actions minutes.
- Keep ops-bus's `deploy-bridge` workflow disabled, so there's only one deployer.
- To check a deploy, open `https://bridge.natwong.dev/web/`. A first visit shows "Learn it in 3 short hands", and `https://bridge.natwong.dev/web/ladder.html` (or `/ladder`) shows the ladder.

Headers (in `vercel.json`):
- `web/sw.js` is served `no-cache` with `Service-Worker-Allowed: /web/`. The app's own HTML, JS, CSS and manifest are `no-cache` too. They're revalidated, not re-downloaded, and the service worker's versioned cache is what makes them fast. Fonts, icons and art are cached for a day.
- Every response gets `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=()` and `Strict-Transport-Security: max-age=31536000`, matching the old deploy-bridge workflow plus `X-Frame-Options`. `no-referrer` is safe because the room server checks `Origin`, which browsers still send, and nothing reads the referrer.
- Redirects: `/` → `/web/`, `/web` → `/web/` and `/ladder` → `/web/ladder.html`. All are temporary. The root `index.html` stays as a fallback that redirects the same way.

**Rollback:** in Vercel, Deployments, pick the last good production deployment and choose Promote (Instant Rollback). In git, revert the commit on `master`.

The installable app needs nothing else from Vercel. `web/sw.js` is a plain static file and its scope is `/web/`. It caches only same-origin files, and never `/api/` or the Worker origin. Its `VERSION` is a hash of every precached file. After changing anything under `web/` or `engine/`, run `node scripts/sw-version.mjs`; `npm test` fails until you do. Installed copies then download the new version in the background, and the next page load uses it. A page nobody has touched yet reloads itself to show it; one being played, or at an online table, is never reloaded, and shows **Update ready** in the menu between hands. `node scripts/update-check.mjs` tests this against real old builds. Invite links look like `https://bridge.natwong.dev/web/?room=K7PQM`. `test/site-build.test.js` checks that every precached file is in the build.

## Local development (no Cloudflare needed)

```sh
npm start        # http://localhost:8080 — local play and online rooms, in memory
```

Open two browsers, or a normal and a private window, to play each other. `node scripts/e2e-online.cjs` runs a two-player browser test if Playwright is installed.

## Load and soak test (local only)

`scripts/soak-rooms.mjs` opens 20 rooms at once with four simulated phones each. The phones drop, lock their screens and come back, so bots cover and hand seats back. It fails if any room stops finishing hands, any phone loses its seat, the four phones in a room disagree after a quiet moment, or the server sends an error a well-behaved client shouldn't get. It also prints how long a move took to answer (p50, p95 and max).

```sh
node scripts/soak-rooms.mjs                      # against the local Node server, started in-process
npx wrangler@4 dev --port 8787                   # in another terminal: the real Worker and Durable Objects, locally
node scripts/soak-rooms.mjs --url http://127.0.0.1:8787 --rooms 20 --hands 2
```

- `wrangler dev` runs everything on your machine. It needs no Cloudflare login and deploys nothing. Its Durable Object data lives in `.wrangler/`, which git ignores.
- Never point `--url` at the production Worker.
- Room creation is limited to 10 an hour per address. The script opens each room from its own loopback address (127.0.1.N) and sends a matching `CF-Connecting-IP`. If wrangler dev still answers 429, restart it (its limits reset) or use `--rooms 10`.
- The Worker refuses limited requests without `LIMITER_SALT`, so for wrangler dev put a throwaway line `LIMITER_SALT=<any 32+ characters>` in `.dev.vars`. git ignores that file. Never use the real secret.
