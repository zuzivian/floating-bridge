# Roadmap

Direction from Nat (30 Nov 2026, relayed by Sinny):
- **The web app ships now.**
- **An iOS app comes later.** (12 Dec 2026: Nat decided web-only. iPhone players use the installable web app; see Phase 3.)
- **Online multiplayer stays a long-run requirement.**

This document sets out the phases. It is a plan, not a commitment of accounts or spend: each phase notes what needs Nat's approval. The UI and art stay original throughout.

Status key: ✅ done on `master` · 🟡 built, not yet live · ⬜ not started

---

## Phase 1: Web, now

**Goal:** a static table at **bridge.natwong.dev**, playable by anyone with a browser, with nothing to install and no account.

| Item | Status | Notes |
| --- | --- | --- |
| Rules engine: bidding, partner call, trick play, wash, scoring, house-rule settings | ✅ | `engine/`, 160 tests, including the 49-case rules catalogue |
| Play against three bots | ✅ | Tournament-tuned bidding; play heuristics from research. Dec 2026: cautious high bids, honour-keeping discards, and a paired A/B harness (`scripts/bot-ab.mjs`). |
| Leaderboard and Report | ✅ | Opt-in nicknames, established ratings only; Report queue with auto-hide at 3 reporters. Review needs an `ADMIN_TOKEN` secret (Nat). No migration. |
| Rating-aware quick match | ✅ | Joins only tables within a rating window (±150, +20 a second of waiting, anyone by about 43 s; provisional players get +200). |
| Practice hands and "Ready to play people?" | ✅ | 3 practice hands with tips after the guided hand, Hint brings its why, then a plain-words card about online play built from the game's own constants; Invite a friend uses the room link. Device-only counters. |
| Coached first hand | ✅ | First visit offers a guided hand against the bots (fixed seed, standard rules) with one sentence of why at every move; falls back to plain hints if it can't explain; "Coach tips" setting for later hands. Device-only flag. |
| Rematch vote | ✅ | At a match's end, "Rematch" is a vote; the next match starts when everyone here says yes. Seats are rechecked at the start; Deal still works; votes are by token. |
| Your play (personal stats) | ✅ | My profile: made as declarer, won as partner, beaten as defender, average change, best hand, from the device's own history; counts not percentages under 10 hands; bot-played hands counted apart. |
| Turn clock | ✅ | 45 s per move (friend rooms: 30/45/90/off); the bot makes a timed-out move, labelled for everyone; twice in a row and it plays the seat until "I'm back". Never double-acts with the disconnect timer. |
| This week's leaderboard | ✅ | Rating gained since Monday (UTC) for opted-in players, 5+ hands; last week's top three. Only listed players' weekly totals are stored, two weeks at most; held hands don't count. |
| Quick reactions | ✅ | Six fixed reactions by index, between hands only (no signalling), rate-limited, never stored; a bubble at the seat, read out; mutable per device. |
| Quick-match anti-abuse | ✅ | Opening tables capped per player as well as per network; seats on one network aren't rated against each other; one-way rating flow between a pair is held after 150 a day. Hashed identifiers only, short-lived. No migration. |
| Why a rating moved | ✅ | One line on the result card: side averages, the declarers' make chance and the margin multiplier, from the same `explainHand` that computes the change. Unrated hands say so plainly. No migration. |
| Abandoned seats reopen | ✅ | A seat whose owner has been gone the abandon time can be taken by someone else between hands; the newcomer inherits the seat's match score (with a note), and the leaver comes back as a spectator. The lobby and quick match offer these seats. No migration. |
| Lobby and quick match | ✅ | Open tables plus "Find a game" (nearest rating, auto-deal after a minute with bots). Adds `LobbyDO`: **Worker schema change, migration v4**. |
| Match history | ✅ | "This match" in the score panel: one line per hand (bid, side, made or down, tricks against the target, who scored), local and online. |
| End-of-hand recap | ✅ | "How the hand went" on the result card: every trick, the partner reveal, the first trump, and the trick that settled it. |
| How-to-play, hints, keyboard and screen-reader play, four-colour suits | ✅ | WCAG AA contrast; live-region announcements |
| Static hosting at bridge.natwong.dev | 🟡 | Since 20 Dec (#80), Vercel git builds from this repo: `vercel.json` runs `scripts/build-site.mjs`, which publishes only `index.html`, `web/` and `engine/`, with cache and security headers. It goes live once Nat connects the Vercel project "bridge" to this repo (DEPLOY.md, "Static site"). Until then the site serves the build from before 17 Dec. |
| **Local hot-seat play** (2–4 people sharing one device) | ✅ | PR #29. Earlier plan: Needs a "pass the device" screen between turns that hides the previous hand, a seat picker (which seats are human), and per-seat partner knowledge shown only to the player at the screen. About one PR, all client-side, reusing `playerView` for each seat in turn. |
| Learn in 3 hands | 🟡 | #78, #79: three lessons against the bots on fixed deals: bidding, calling a partner, then trick play as a defender. Each has a short intro and the coach's one-sentence why at every move. The home banner offers "Learn in 3 hands" or "Play now with bots"; progress is kept on the device. Built; live once Vercel is connected. |
| Public ladder page | 🟡 | #74: `web/ladder.html` (or `/ladder`) shows the opt-in leaderboard read-only, all time and this week, with no profile or account. Reporting stays in My profile. Built; live once Vercel is connected. |
| Quick match in one tap | 🟡 | #76: Menu → Quick match goes straight to "Find a game" with the name saved on the device. Built; live once Vercel is connected. |
| Everyone's rating change on the result card | 🟡 | #77: "Others: Ana +5" under your own change, after a rated online hand. Bots and late joiners aren't rated; spectators see everyone's. Built; live once Vercel is connected. |
| Installable web app (manifest, icon, offline bots) | ✅ | PR #36: manifest, original icon set, iPhone launch screens, and a service worker so bots and hot-seat play offline. It never caches room-server or API calls, and updates are offered in the menu between hands and wait for a tap. There's also an iOS "Add to Home Screen" hint in the menu. Chromium reports it installable. Still worth doing: a check on a real iPhone. |

**Done when:** the table loads from bridge.natwong.dev on desktop and phone, a hand against bots plays end to end, and hot-seat works for 2–4 people on one device.

**Needs from Nat:** check the Vercel project "bridge" settings listed in DEPLOY.md (git builds from this repo, since 20 Dec).

---

## Phase 2: Online multiplayer

**Goal:** friends play together from their own devices using a room link. The server holds the only full state, and each device only ever sees its own hand.

Live since 30 Nov 2026: the Worker deploys from `master` (DEPLOY.md), and Nat's two-browser smoke test passed.

| Item | Status | Notes |
| --- | --- | --- |
| Rooms by 5-character code and share link (`?room=CODE`) | ✅ | Built and tested, including a two-browser end-to-end test |
| Hidden hands enforced server-side (`playerView` per socket) | ✅ | Leak test over full hands, mutation-checked |
| Reconnect with a seat token; same seat, same hand | ✅ | Exponential backoff; several tabs per seat |
| Bot takes a dropped seat after 90 s; owner reclaims it on return | ✅ | Covered in the help dialog too |
| Spectators (no hands shown) | ✅ | Watch from the lobby (#75): full tables with a hand on are listed with Watch, which shows the table as a spectator and doesn't sit you down. The page part is live once Vercel is connected. |
| Abuse limits per connection: 20 msg/s, 4 KB per message, 24 connections per room, cleaned names, whitelisted config, Origin allow-list | ✅ | |
| Idle rooms deleted after 24 h | ✅ | Durable Object alarm |
| **First real deploy** of the Worker | ✅ | Nat deployed it on 30 Nov 2026, to `floating-bridge-rooms.sgbridge.workers.dev` |
| **Automatic deploys** | ✅ | Cloudflare Workers Builds deploys every merge to `master`. `npm test` must pass first, or the deploy is blocked. A manual `npx wrangler@4 deploy` is kept as a fallback (DEPLOY.md). |
| Worker URL in `web/config.js` | ✅ | PR #31. localhost keeps the local server. |
| **Room-creation rate limit per IP** | ✅ | PR #30: 10 per client per hour, via a free-plan `LimiterDO`. Deployed automatically with `master`. |
| Room-code guessing | ✅ | PR #30: 20 unknown codes per client per hour; then every lookup is refused until the hour ends. |
| **Live smoke test** | ✅ | Passed on 30 Nov 2026: Nat played online on bridge.natwong.dev across two browsers. Phase 2 is live. |
| Name moderation | ✅ | `engine/names.js`, enforced by the server. It strips invisible and bidi characters, folds look-alikes, and shows a small English and Singlish blocklist as "Player". The page warns before joining, and Menu → Hide name hides a name on this device only. **Report** is built too: see Leaderboard and Report above. |
| Sessions (matches) | ✅ | Matches of 4 or 8 scored hands, or a running tally; washes don't count, the highest total wins, and ties share (case 49). Local and online, with a redesigned end-of-hand card. |
| **Player ratings** | ✅ | Approved by Nat (3 Dec): Elo-style, rewarding bigger contracts and wider margins. An anonymous player ID per device and a rating on the room server, with no accounts. Only online hands with at least two humans count; bots have fixed ratings. `engine/rating.js` holds the maths; a new `RatingsDO` stores the ratings (**Worker schema change: migration v3**, merged in #40). |
| Load and soak test, 20 rooms | ✅ | #73: `scripts/soak-rooms.mjs` plays 20 rooms of four phones that drop, background and reconnect, checking seats, hands and errors from the phones' side, with move latency. It ran against the local server; the `wrangler dev` run is documented in DEPLOY.md but hasn't been done yet. |
| Host controls | ⬜ | Deliberately left out (DECISIONS.md). Revisit only if griefing shows up. |

**Done when:** a room created on bridge.natwong.dev can be joined from a second device, a full hand completes, and a dropped player rejoins mid-hand, all on the live Worker.

**Needs from Nat:** the Cloudflare signup and deploy (already approved). No new accounts. The free plan refuses requests over its limits rather than billing.

---

## Phase 3: iPhone, as the installable web app

**Decided 12 Dec 2026 (Nat): web-only.** There will be no Capacitor wrapper, native app or App Store listing. iPhone players use the installable web app.

**Goal:** Floating Bridge on iPhone, playing the bots offline and joining the same online rooms as the web, with nothing to install from a store.

| Item | Status | Notes |
| --- | --- | --- |
| Installable web app (manifest, icon, launch screens, offline bots) | ✅ | PR #36. Added from Safari via Share → Add to Home Screen. Updates are offered between hands and wait for a tap. |
| iOS polish | ✅ | Landscape and short screens, Dynamic Type, touch handling, screen wake lock, small-phone layout (#71). |
| Turn notifications (Web Push) | 🟡 | Built. It switches on once Nat sets the VAPID keys as Worker secrets (DEPLOY.md, "Turn notifications"). iOS 16.4+ only, for home-screen apps, after a tap to allow. |
| Check on a real iPhone | ⬜ | [docs/IPHONE-CHECKLIST.md](docs/IPHONE-CHECKLIST.md): VoiceOver, Dynamic Type, notifications. This can't be done from the build sandbox. |

Game Center is not used: our own rooms keep web and iPhone players at the same tables.

---

## Sources (Phase 3, read 30 Nov 2026)
- Apple: [Sending web push notifications in web apps and browsers](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)
- Web Push on iOS, third-party summaries: [progressivewebapps.com](https://progressivewebapps.com/background/ios-web-push/), [OpenPWA](https://openpwa.net/reference/notifications/ios-safari-push/)
