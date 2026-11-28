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
