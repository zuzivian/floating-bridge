# Roadmap

Direction from Nat (30 Nov 2026, relayed by Sinny):
- **The web app ships now.**
- **An iOS app comes later.**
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
| Static hosting at bridge.natwong.dev | ✅ | Live: Vercel serves the repo root with no build step (DEPLOY.md, "Static site") and deploys `master` |
| **Local hot-seat play** (2–4 people sharing one device) | ✅ | PR #29. Earlier plan: Needs a "pass the device" screen between turns that hides the previous hand, a seat picker (which seats are human), and per-seat partner knowledge shown only to the player at the screen. About one PR, all client-side, reusing `playerView` for each seat in turn. |
| Installable web app (manifest, icon, offline bots) | ✅ | PR #36: manifest, original icon set, iPhone launch screens, and a service worker so bots and hot-seat play offline. It never caches room-server or API calls, and updates are offered in the menu between hands and wait for a tap. There's also an iOS "Add to Home Screen" hint in the menu. Chromium reports it installable. Still worth doing: a check on a real iPhone. |

**Done when:** the table loads from bridge.natwong.dev on desktop and phone, a hand against bots plays end to end, and hot-seat works for 2–4 people on one device.

**Needs from Nat:** nothing new. The Vercel side is already approved and handled by ops-bus.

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
| Spectators (no hands shown) | ✅ | |
| Abuse limits per connection: 20 msg/s, 4 KB per message, 24 connections per room, cleaned names, whitelisted config, Origin allow-list | ✅ | |
| Idle rooms deleted after 24 h | ✅ | Durable Object alarm |
| **First real deploy** of the Worker | ✅ | Nat deployed it on 30 Nov 2026, to `floating-bridge-rooms.sgbridge.workers.dev` |
| **Automatic deploys** | ✅ | Cloudflare Workers Builds deploys every merge to `master`. `npm test` must pass first, or the deploy is blocked. A manual `npx wrangler@4 deploy` is kept as a fallback (DEPLOY.md). |
| Worker URL in `web/config.js` | ✅ | PR #31. localhost keeps the local server. |
| **Room-creation rate limit per IP** | ✅ | PR #30: 10 per client per hour, via a free-plan `LimiterDO`. Deployed automatically with `master`. |
| Room-code guessing | ✅ | PR #30: 20 unknown codes per client per hour; then every lookup is refused until the hour ends. |
| **Live smoke test** | ✅ | Passed on 30 Nov 2026: Nat played online on bridge.natwong.dev across two browsers. Phase 2 is live. |
| Name moderation | ✅ | `engine/names.js`, enforced by the server. It strips invisible and bidi characters, folds look-alikes, and shows a small English and Singlish blocklist as "Player". The page warns before joining, and Menu → Hide name hides a name on this device only. **Report** is still to do: it needs somewhere to send reports, so it's left for the App Store work (Phase 3). |
| Sessions (matches) | ✅ | Matches of 4 or 8 scored hands, or a running tally; washes don't count, the highest total wins, and ties share (case 49). Local and online, with a redesigned end-of-hand card. |
| **Player ratings** | ✅ | Approved by Nat (3 Dec): Elo-style, rewarding bigger contracts and wider margins. An anonymous player ID per device and a rating on the room server, with no accounts. Only online hands with at least two humans count; bots have fixed ratings. `engine/rating.js` holds the maths; a new `RatingsDO` stores the ratings (**Worker schema change: migration v3**, merged in #40). |
| Host controls | ⬜ | Deliberately left out (DECISIONS.md). Revisit only if griefing shows up. |

**Done when:** a room created on bridge.natwong.dev can be joined from a second device, a full hand completes, and a dropped player rejoins mid-hand, all on the live Worker.

**Needs from Nat:** the Cloudflare signup and deploy (already approved). No new accounts. The free plan refuses requests over its limits rather than billing.

---

## Phase 3: iOS app (downstream)

**Goal:** Floating Bridge on iPhone, playing against bots offline and joining the same online rooms as the web.

### Options compared

| | A. Installable web app (PWA) | B. Capacitor wrapper of `web/` | C. Native SwiftUI |
| --- | --- | --- | --- |
| What it is | The current site, with a manifest and service worker. Added from Safari via Share → Add to Home Screen. | `web/` and `engine/` bundled inside a native shell (WKWebView), shipped through the App Store | A new native UI. Rules either run from the existing JS engine via JavaScriptCore or are ported to Swift. |
| Code reuse | ~100% | ~95%: same files, plus a small native shell and plugins | UI rewritten. The engine is shared via JavaScriptCore, or duplicated if ported. |
| Effort | Small: about one PR | Medium: shell, icons and splash, store assets, native push plugin, review cycle | Large: a full second client to maintain |
| App Store listing | No | Yes | Yes |
| Apple Developer Program | **Not needed** | Needed: **99 USD/year** | Needed: 99 USD/year |
| Turn notifications | Web Push works on iOS 16.4+, but only for apps added to the Home Screen and only after a user taps to allow. Standard VAPID keys; Apple says no developer account is needed. | Native push via APNs, which needs an APNs key (a secret) on the server | Native APNs |
| Review risk | None (no review) | Moderate: guideline 4.2 (minimum functionality) rejects apps that are "a repackaged website". Bundling the files locally, offline play against bots and native touches lower the risk, but it's a judgement call. | Low |
| Accessibility | ARIA labels and live region carry over. VoiceOver reads the web view; needs testing on devices. | Same as A. Native extras such as haptics and Dynamic Type are possible via plugins. | Best: native VoiceOver, Dynamic Type, rotor. But all of our a11y work would need redoing. |
| Offline play against bots | Yes, with a service worker cache | Yes, files bundled | Yes |
| Same online rooms as web | Yes | Yes (needs the app's origin added to `ALLOWED_ORIGINS`) | Yes, via a Swift WebSocket client and the same protocol |

### App Store requirements that would apply (options B and C)
These are to be checked against Apple's current guidelines before starting. I have not verified them against Apple's own pages.
- **Apple Developer Program membership** (99 USD/year; enrolling is Nat's decision and Nat's spend). Third-party guides say apps leave the store if membership lapses.
- **Privacy:** a privacy policy URL and App Store privacy "nutrition label" answers. Today we collect no personal data: display names live only in a room, and seat tokens are random and anonymous. Keep it that way.
- **User-generated content:** room display names count as UGC. Apple's rules for UGC apps typically expect a way to filter, report and block. Friends-only private rooms reduce this but may not remove it. This ties back to Phase 2's "name moderation".
- **Age rating:** answer the content questionnaire honestly. There is no real money and no gambling mechanics.
- **Sign in with Apple** is only required if we add third-party logins. We have no accounts, so it doesn't apply.
- **Original assets:** an app icon, launch screen and screenshots made for this project, with no imitation of other card apps.

### Push for turn notifications: do we need it?
Play is real-time, and a bot takes a seat after 90 s, so "it's your turn" alerts mainly help a player who switched apps mid-hand. That's useful but not essential. If it's wanted:
- Web Push (option A) needs VAPID keys stored as a Worker secret.
- APNs (options B and C) needs an APNs auth key stored as a Worker secret.

Either is a new secret, which needs Nat's approval. Every push must show a notification (Safari revokes permission otherwise), so the server would send only real "your turn" events.

### Game Center vs our own rooms
Game Center offers matchmaking, turn-based matches, leaderboards and achievements, but only for Apple players. Using it for multiplayer would split players between iOS and the web. **Keep our own rooms** so web and iOS players share tables. Game Center leaderboards or achievements could be added later as an iOS-only extra, but aren't needed.

### Recommendation: start with **A (PWA)**, and move to **B (Capacitor)** only if an App Store listing is wanted
1. **A first:**
   - It costs nothing and needs no account.
   - It reuses everything, including our accessibility work.
   - It gives iPhone users a home-screen app with offline bots and optional Web Push.
   - It's a small PR on top of Phase 1, so we learn whether people actually play on phones before paying for the store.
   - Status: A is built (PR #36). Web Push is built too (turn notifications, opt-in from the menu). It switches on once Nat sets the VAPID keys as Worker secrets (DEPLOY.md, "Turn notifications"). A check on a real iPhone is still to do: [docs/IPHONE-CHECKLIST.md](docs/IPHONE-CHECKLIST.md).
2. **B when the store matters (Nat's call: it needs the $99/year Apple Developer account):**
   - The same code, bundled, so it can work offline and has a better chance under guideline 4.2.
   - Native push via APNs.
   - All a11y and rules work carries over.
3. **C is not recommended for now.** It duplicates the UI, throws away the accessibility work, and buys polish we don't need yet. Revisit only if web-view performance or VoiceOver on real devices proves inadequate.

### What has to be true before starting Phase 3
- [x] Phase 1 is live at bridge.natwong.dev.
- [x] Phase 2 is live on the deployed Worker, and real two-device games have been played.
- [x] Original app icon and art exist (`web/art/icon.svg`, `web/icons/`).
- [x] **For A:** nothing else. It needs no accounts and no spend. Built in PR #36; iOS polish followed it (landscape and short screens, Dynamic Type, touch handling, screen wake lock).
- [ ] **For B:**
  - Nat approves enrolling in the Apple Developer Program (99 USD/year).
  - A privacy policy page exists.
  - A decision has been made on name moderation and report/block.
  - If push is wanted, Nat approves an APNs key as a Worker secret.
  - The app's origin is added to `ALLOWED_ORIGINS`.
- [ ] VoiceOver and Dynamic Type have been tested on at least one real iPhone. This can't be done from the build sandbox.

---

## Sources (Phase 3, read 30 Nov 2026 via web search; verify against Apple before acting)
- Apple: [Sending web push notifications in web apps and browsers](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers); [Apple Developer Program enrollment](https://developer.apple.com/programs/enroll/); [What's included](https://developer.apple.com/programs/whats-included/); [Enrollment help](https://developer.apple.com/help/account/membership/program-enrollment/)
- Web Push on iOS, third-party summaries: [progressivewebapps.com](https://progressivewebapps.com/background/ios-web-push/), [OpenPWA](https://openpwa.net/reference/notifications/ios-safari-push/), [MagicBell](https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide)
- Guideline 4.2 and web wrappers, vendor blogs with commercial interests and differing views: [Capgo](https://capgo.app/blog/how-to-pass-app-store-review-2026/), [MobiLoud](https://www.mobiloud.com/blog/app-store-review-guidelines-webview-wrapper/), [AcceptMyApp](https://acceptmy.app/guides/web-app-to-ios-app-store-requirements)
- Not verified: the exact text of guideline 1.2 (UGC) and the privacy label requirements. Check [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) before Phase 3.
