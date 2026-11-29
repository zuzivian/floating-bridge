# Decisions

One line per real tradeoff. Newest at the bottom.

- 2026-11-28 · Moved the 2019 Expo/React Native app to `legacy/expo-app/` instead of reviving it: Expo SDK 35 is long unsupported and the brief asks for plain web with no build step.
- 2026-11-28 · Plain ES modules + `node --test`, zero npm dependencies: the same engine file runs in the browser and (later) on a server; costs us TypeScript and a test framework's niceties.
- 2026-11-28 · Engine is pure and immutable (`applyAction(state, action) → state`) at the cost of some copying: makes server authority, replay and tests trivial.
- 2026-11-28 · Cards are 2-char strings (`"TD"`, `"AS"`) rather than objects: cheap equality, compact over the wire, readable in tests.
- 2026-11-28 · Deals come from a seeded PRNG (mulberry32 over an FNV hash of `seed|dealNumber`); `playerView` strips the seed so clients can't rebuild hands.
- 2026-11-28 · Player left of the dealer bids first; dealer rotates each hand in the local table.
- 2026-11-28 · All four passing with no bid redeals with the same dealer (common house rule; alternative is forcing the dealer to bid).
- 2026-11-28 · Opening lead: player left of the declarer in a suit contract, the declarer in no-trump (the most common SG convention).
- 2026-11-28 · Wash is a 3-way toggle (optional / auto / off), threshold ≤ 4 points; optional washes may be called by any eligible seat until the first real bid, not only on their turn.
- 2026-11-28 · Calling your own card (playing alone) is a toggle, off by default.
- 2026-11-28 · Always play all 13 tricks rather than stopping once the contract is decided: keeps the partner reveal guaranteed and the engine simpler; can add early-stop later.
- 2026-11-28 · Scoring is win/lose per hand (declarer side needs 6 + level, defenders 8 − level); no point-based match scoring yet since house rules vary widely.
- 2026-11-28 · Bots are simple heuristics that see only `playerView` (no cheating); they under-bid (≈87% of contracts made in a 1000-hand sim) — fine for a first slice.
- 2026-11-28 · Card faces are drawn in CSS with Unicode suit symbols — original look, no image assets.
- 2026-11-28 · Recommend Cloudflare Workers + Durable Objects for online rooms over Supabase Realtime (needs Edge Function + per-seat RLS channels, pauses after 7 idle days) and a plain Node host (free tiers sleep or need a card); pending Nat's approval.
- 2026-11-28 · Online rooms: one transport-agnostic `server/room.js` wrapped by two thin adapters (Node dev server, Cloudflare Durable Object), so all room logic is unit-tested without the cloud.
- 2026-11-28 · npm registry is unreachable from the build sandbox, so no `ws`/`wrangler`: hand-rolled a minimal WebSocket server for local play, and tested the DO adapter against a fake runtime. It hasn't run on real workerd yet; Nat's first `wrangler deploy` is the first real run.
- 2026-11-28 · No host role: any seated player can deal/change rules between hands, and anyone can sit in an empty (bot) seat even mid-hand — simpler for friends; revisit if griefing becomes a problem.
- 2026-11-28 · Identity is an anonymous 128-bit seat token in localStorage per room; no accounts, nothing personal stored, rooms deleted after 24 h idle.
- 2026-11-28 · The room server URL lives in one constant (`web/config.js`); `''` means same origin for local dev.
- 2026-11-28 · Worker checks the browser Origin against an allow-list in wrangler.toml (bridge.natwong.dev, localhost) for both room creation and WebSocket joins.
- 2026-11-28 · DO class uses the `constructor(state, env)` style instead of extending `DurableObject` from `cloudflare:workers`, so it imports cleanly into Node tests.
- 2026-11-28 · Bots bid by estimated tricks (honours, trump length, shortness) plus a flat 4.0 for the unknown partner, tuned by bot-vs-bot tournament (`scripts/bot-tourney.mjs`): +3.5 points of win share (53.5% over 6,000 hands) vs the slice-1 bots at the cost of ~81% contracts made instead of ~87%. Aggression pays because the declaring side wins most hands.
- 2026-11-28 · Unplayable cards use `aria-disabled` (not `disabled`) and a muted face instead of a brightness filter, so keyboard/screen-reader users can still browse the whole hand and text stays ≥ 4.5:1.
- 2026-11-28 · Screen-reader output comes from the engine's event log through one polite live region; the visible status line is no longer a live region to avoid double announcements.
- 2026-11-28 · Card red darkened to #a32b25 (6.7:1 on the card face) for contrast margin.
- 2026-11-29 · Rules reviewed against Minny's public-source research (ops-bus research/bridge/rules-variants.md, d49cc47). There is no official rulebook, so every rule is a house rule; defaults follow the research's "most common" column except where Nat's brief says otherwise.
- 2026-11-29 · Wash threshold stays "4 or fewer" (Nat's brief) though the most common written form is "every hand needs at least 4" (wash at 3 or fewer); both are now a setting.
- 2026-11-29 · Added the common "partner must declare when the defenders are one trick from winning" rule as an option, off by default because Nat's brief keeps the partner secret until the card is played (Sinny's review). When on, at level 7 the partner is known from the first lead.
- 2026-11-29 · Added optional points scoring on the common doubling scale (1…64 by bid level to each of the declaring side; same scale by undertricks to each defender; no overtrick points). Default stays "hands won" because scoring systems vary most between groups.
- 2026-11-29 · No-trump opening lead is now a setting (declarer, the common rule, or left of declarer).
- 2026-11-29 · Not added: high-card-only point count and "draw trumps only once void" — the research marks both as undocumented.
- 2026-11-29 · Tried six heuristics from the bot-strategy research (ops-bus research/bridge/bot-heuristics.md) in bot-vs-bot tournaments: draw trumps, singleton lead, top of sequence, keep unsupported aces, call a short-suit ace, shape/ace evaluation adjustments. None moved win share beyond noise (best combination 50.6% ±0.65 over 6,000 hands; bidding dominates outcomes). Kept the three that make play look natural (draw trumps, singleton lead, top of sequence) behind `TUNING` switches; dropped the rest rather than carry dead code.
- 2026-11-29 · UX from the conventions research (ops-bus research/bridge/ux-conventions.md): added "read my hand"/"describe table" commands and single-key shortcuts (H, T, I, P, ?), plain-language bid meanings, a hint that asks the built-in bot (seeing only your own view), visible Bot tags, a four-colour suit option and an optional tap-twice-to-play guard (both per-viewer, kept in localStorage), and in-app online timing (no time limits; bot after 90 s; rejoin by link).
- 2026-11-29 · Not taken from that research: select-then-confirm on every bid (slows the common case; bids are cheap to read before clicking and illegal ones are disabled), Double/Redouble (not in this game), timers (casual play), friends lists/email invites (needs accounts), landscape lock (layout already fits portrait phones).
- 2026-11-29 · Encoded the 49-case rules test catalogue (ops-bus research/bridge/test-catalogue.md, Binny's draft) as `test/catalogue.test.js`, numbered to match. 48 pass as written; where the catalogue's *proposed* defaults differ from ours (wash below 4 vs our 4-or-fewer; points vs hands-won tally) the case runs under the matching setting and says so. Case 49 (four-deal sessions, shared ties) is a todo: not implemented. No behaviour changed.
