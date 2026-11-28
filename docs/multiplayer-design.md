# Online multiplayer: design

Status: **approved 27 Nov 2026** (Cloudflare; see "Decisions" below). Implemented in slice 3.

Builds on slice 1 (PR #20): `engine/rules.js` is a pure `applyAction(state, action) → state` engine, and `playerView(state, seat)` returns what one seat may see.

## Goals

1. **Rooms by shareable code.** One player creates a room and gets a short code and link, e.g. `…/r/K7PQM`. Friends open it and take seats. Bots fill empty seats.
2. **Hidden hands are enforced on the server.** The server holds the only full state. Each socket only ever receives `playerView(state, itsSeat)`. Clients never get the seed, other hands or the partner's seat before it is revealed.
3. **Reconnect.** If you refresh, lose wifi or switch from phone to laptop, you get your seat back mid-hand.
4. **Spectators (later).** They watch with `playerView(state, null)`, which shows no hands.
5. **Free, small, maintainable.** A hobby game for a few tables at a time. No accounts for players and no personal data stored.

Not goals for now: matchmaking with strangers, ratings, chat moderation, native apps.

## Architecture

```
browser (web/, no build)  ──WebSocket──►  Room server  (one instance per room code)
  renders playerView                         • full game state (engine/rules.js, same file)
  sends {type:'action', …}                   • seats: token → seat, names, connected?
                                             • bots for empty / abandoned seats
                                             • persists state after every action
```

- **One authoritative instance per room.** Every action is validated by the same engine the local table uses. The server applies it, saves it, then sends each connection its own view. Clients never trust or compute state themselves.
- **The client stays build-free.** `web/` gains a "Play online" mode that swaps the local `act()` for a socket send and renders whatever view arrives. The local vs-bots mode stays as it is.
- **Bots run on the server** for online rooms, so a room with 2 humans and 2 bots works the same as 4 humans.

### Protocol (JSON over one WebSocket per tab)

Client → server

| message | when |
| --- | --- |
| `{t:'hello', room, token?, name}` | on connect. With `token` it is a reconnect. |
| `{t:'sit', seat}` / `{t:'stand'}` | in the lobby, between hands |
| `{t:'action', action}` | any engine action (`bid`, `pass`, `wash`, `callPartner`, `play`). `player` is filled in by the server from the token, never from the client. |
| `{t:'start'}` / `{t:'config', config}` | host only, between hands |

Server → client

| message | contents |
| --- | --- |
| `{t:'welcome', token, seat}` | `token` is a random 128-bit seat credential. The client keeps it in `localStorage` for this room. |
| `{t:'view', view, seq}` | `playerView(state, seat)` plus a monotonic `seq` so stale frames can be dropped |
| `{t:'roster', seats:[{name, connected, bot}]}` | lobby and seat status |
| `{t:'error', message}` | rejected action. The `RulesError` text is shown to that client only. |

### Room codes and identity

- Codes are 5 characters from a 28-letter alphabet with no lookalikes (`0/O`, `1/I/L`), giving 17 M combinations. Rooms are created on demand, so a random collision would only seat you in a stranger's lobby. The server retries if a code is taken, and joins are rate-limited per IP.
- There are no logins. Your identity is the seat token issued on first join. A display name (≤ 20 chars, rendered with `textContent`) is the only player-supplied data. Nothing is kept once the room expires.
- The room creator is the host and can change house-rule toggles and start hands. If the host leaves, the role passes to the next seated human.

### Hidden information

- `playerView` already strips other hands, `seed` and `dealNumber`. It shows `partner` only after the reveal, or to the partner themself. The server never sends raw state.
- Events in `state.events` carry no hidden fields (unit-tested in slice 1). A test will assert that no card from another seat's hand appears in the serialised view sent to a socket.
- Spectators get `playerView(state, null)`. An optional "delay spectators by one trick" toggle will come later, to discourage a player watching their own table from a second tab.

### Reconnect and abandonment

- State is written to durable storage after each action, so a server restart or eviction loses nothing.
- The client reconnects with exponential backoff (0.5 s → 8 s). Presenting the token re-binds the seat, and the server immediately sends the current view.
- A seat whose socket has been gone for **90 s** mid-hand is played by a bot until its owner returns (host toggle: bot takes over, or wait). The owner can reclaim the seat at any time.
- One token can have several sockets (phone and laptop). The newest one acts and all of them get views.
- Idle rooms expire after 24 h with no connections (a storage alarm deletes them).

### Abuse limits

- Every action goes through the engine, so illegal moves are impossible.
- Per-connection limits: 20 messages/s and 4 KB per message. A room holds at most 4 seats and 20 spectators.
- No secrets ship to the client. The deploy credential lives only in CI or Nat's machine (see below).

### Testing

- Room logic (seating, tokens, reconnect, bot takeover, the "never leak another hand" property) lives in a plain module tested with `node:test` and a fake socket, with no cloud needed.
- End-to-end: a local dev server (`wrangler dev` for option A) plus a Playwright script that opens 4 browser contexts, plays a hand and kills one tab mid-trick.

## Hosting options

Rough load: one hand is about 10 bids and 52 plays, so roughly **65 client messages and 260 server→client view frames**. 100 hands a day is about 6.5 k inbound and 26 k outbound messages.

### A. Cloudflare Workers + Durable Objects (recommended)

One Durable Object per room code (`idFromName(code)`) is exactly the authoritative instance described above. It has built-in SQLite storage, and **WebSocket Hibernation** means an idle room costs nothing while keeping its sockets open. PartyKit's successor, the open-source `partyserver` library, is a thin rooms/connections layer on top of this and is optional.

- **Free plan (Workers Free):**
  - Durable Objects have been available on the free plan since April 2025, SQLite-backed only.
  - SQL storage: 5 GB total and 1 GB per object. Rows read: 5 M/day. Rows written: 100 k/day. These are from Cloudflare's docs.
  - Requests: about 100 k/day. Duration: about 13 k GB-s/day. These two figures come from third-party summaries. I couldn't load Cloudflare's pricing page from this sandbox, so confirm them there.
  - When a limit is exceeded on the free plan, requests are refused; you are not billed. Our load is two or more orders of magnitude below these limits.
- **Pros:** the authoritative-room model is native. Hidden hands are trivial. The engine file is imported unchanged. The static client can be served from the same Worker or from GitHub Pages. No servers to patch and no sleep or cold-start problem.
- **Cons:** server code needs `wrangler`, a bundler step for the server only. There is some vendor-specific API (DO and Hibernation). Local dev needs wrangler/Miniflare.
- **What Nat would create:** a free **Cloudflare account**. It should need no card for the Workers Free plan; please confirm at signup. It comes with a `*.workers.dev` subdomain. To deploy from CI, add a scoped **API token** (Workers edit only) and the account ID as GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Alternatively, Nat runs `npx wrangler deploy` locally and no secret goes into GitHub.

### B. Supabase Realtime (+ Edge Functions + Postgres)

Supabase Realtime is pub/sub (Broadcast, Presence, Postgres Changes). It is not a place to run room logic.

- **The catch:** to keep hands hidden, the authority would have to be an Edge Function that validates each action, writes state to Postgres, and publishes a separate view per seat on per-seat private channels guarded by RLS. That is three moving parts instead of one, plus RLS policies that must be exactly right. Reconnect works through Presence and a re-fetch.
- **Free plan:**
  - About 200 concurrent Realtime connections and 2 M messages/month. These are third-party figures. Messages are counted per delivery, so one hand is about 260–330 metered messages, giving roughly 6–7 k hands/month.
  - Supabase's own pricing page says **free projects pause after 1 week of inactivity**. For a game played every few weeks, that means the first visitor finds it down until someone un-pauses it in the dashboard.
  - Over quota, the project is restricted rather than billed.
- **What Nat would create:** a Supabase account and project, with an anon key and a service-role key as secrets.
- **Verdict:** possible, but more code, more security surface, and inactivity pausing works against a casual game.

### C. Plain Node WebSocket server (`ws`) on a small host

The room server would be about 200 lines on top of `scripts/serve.js`, using in-memory rooms with a JSON file or SQLite for persistence. It is the most portable and has no vendor API.

- **Hosting:** someone has to run a long-lived process. The options are:
  - free tiers that sleep when idle, which means a cold start of tens of seconds and dropped sockets
  - hosts that ask for a card
  - a machine Nat already owns
- **Verdict:** best as a fallback or for local LAN play. Hosting it reliably for free is the hard part.

### Note on PartyKit

The hosted PartyKit platform (`*.partykit.dev`, `npx partykit deploy`) has shut down. Its docs report that deploys stopped on 16 Oct 2026 and the service ended on 23 Oct 2026. Its successor is `partyserver` running in your own Cloudflare account, so "PartyKit" now amounts to option A with a helper library.

### Comparison

| | A. Cloudflare DO | B. Supabase | C. Node + ws |
| --- | --- | --- | --- |
| Authoritative room per code | native | Edge Function + DB | native |
| Hidden hands | simple | per-seat channels + RLS | simple |
| Idle cost / sleep | hibernates, no cold-start issue | **pauses after 7 days idle** | depends on host; free tiers sleep |
| Free headroom vs our load | ~100× | ~10–50× | host-dependent |
| Overage behaviour on free | refused, not billed | restricted, not billed | host-dependent |
| New account for Nat | Cloudflare (free) | Supabase (free) | a host, often needs a card |
| Secrets | 1 API token (or none if deploying by hand) | 2 keys | host-dependent |
| Engine reuse | import as-is | port into Deno Edge Function | import as-is |

## Recommendation

Go with **A: Cloudflare Workers + Durable Objects**, using plain DO APIs or the small `partyserver` helper. Serve the static client from the same Worker so there is one URL, e.g. `floating-bridge.<nat>.workers.dev`.

## Decisions (Nat, 27 Nov 2026)

- Free Cloudflare account: yes, Nat signs up. Deploy by hand with `npx wrangler deploy`; no Cloudflare secrets in GitHub.
- URL: the static table is on Vercel at bridge.natwong.dev, and the room server is on `*.workers.dev`, set in `web/config.js`.
- Dropped seat: a bot takes over after 90 s, and reconnecting reclaims the seat.
- Changed while building: there is no host role. Any seated player can deal and pick rules between hands, and anyone can take an empty (bot) seat at any time.

### Original questions

1. **Approve creating a free Cloudflare account** (Workers Free plan; no paid add-ons).
2. **Deploy method:** (a) GitHub Actions with a scoped API token stored as a repo secret, or (b) Nat runs `wrangler deploy` by hand with no secret in GitHub. I suggest (a) once the code is stable, and (b) until then.
3. **URL:** a free `*.workers.dev` subdomain for now (a custom domain can come later).
4. **Abandoned-seat default:** bot takes over after 90 s (proposed), or the table waits.

## Slice 3 plan (after approval)

1. `server/room.js`: pure room logic (seats, tokens, views, bots, abandonment) with `node:test` tests and a fake socket, including the no-leak property test.
2. A `server/worker.js` Durable Object wrapper with hibernation, storage and alarms, plus `wrangler.toml`. Local `wrangler dev`.
3. Client "Play online": create/join by code, lobby, seat picker, reconnect banner.
4. A Playwright 4-player end-to-end test, including a dropped and reconnected tab.
5. First deploy by Nat (or CI once the secret is added). Each step is a draft PR for Sinny to review.

## Sources

- Cloudflare Durable Objects [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [FAQ](https://developers.cloudflare.com/durable-objects/reference/faq/), [free-plan changelog (Apr 2025)](https://developers.cloudflare.com/changelog/post/2025-04-07-durable-objects-free-tier/); third-party summary: [freetier.wiki](https://freetier.wiki/services/cloudflare-durable-objects/)
- Supabase [pricing](https://supabase.com/pricing), [Realtime limits](https://supabase.com/docs/guides/realtime/limits), [Realtime pricing](https://supabase.com/docs/guides/realtime/pricing)
- PartyKit [migrate to PartyServer](https://docs.partykit.io/guides/migrate-to-partyserver/), [deploy to your own Cloudflare account](https://docs.partykit.io/guides/deploy-to-cloudflare/), [cloudflare/partykit](https://github.com/cloudflare/partykit)

These figures came through web search as of 28 Nov 2026. The sandbox could not open the vendors' pages directly, so re-check the numbers before committing to a host.
