# Floating Bridge

Singaporean (floating) bridge in the browser. Four players, a 52-card deck, a secret partner.

**Status:** a tested rules engine, a local table against three bots, and online rooms (share a 5-letter code; bots fill empty seats).

## Play locally

Needs Node 22+. No install step, no dependencies.

```sh
npm start          # http://localhost:8080/ — local play plus online rooms (in memory)
```

Open <http://localhost:8080/>. To share one device between 2–4 people, pick **People at this device** under *Menu → Rules and display*. Choose **Menu → Play online** to create a room, then open the invite link in another browser
to play each other. (Opening `web/index.html` straight from disk won't work because browsers block ES modules on `file://`.)

Production hosting of rooms (Cloudflare Workers + Durable Objects) is in [DEPLOY.md](DEPLOY.md).

## Accessibility

Playable by keyboard alone: Tab between areas, arrow keys inside your hand, the bid grid and the partner-card picker, Enter or Space to choose. Shortcuts: H reads your hand, T describes the table, I gives a hint, P passes, ? opens help. Optional four-colour suits and tap-twice-to-play under *Menu → Rules and display*. Screen readers hear every bid, card played and trick won, plus when it's your turn. Text contrast meets WCAG AA, and motion is reduced when the OS asks for it. On iPhone, add it from Safari (Share → *Add to Home Screen*) to get a home-screen app that plays the bots offline; online rooms still need a connection. **Menu → How to play** explains the rules and this table's house rules.

## Test

```sh
npm test
```

## Rules implemented

- **Deal:** 13 cards each from a seeded shuffle, so any hand can be replayed from its seed (set one under *Menu → Rules and display*).
- **Bidding:** levels 1–7, clubs < diamonds < hearts < spades < no-trump. Pass any time; three passes after a bid end the auction. Four passes with no bid redeal.
- **Partner:** the winning bidder names a card; whoever holds it is their secret partner, revealed when that card is played.
- **Play:** follow suit if you can. In a suit contract the player left of the declarer leads; in no-trump the declarer leads. Trumps can't be led until broken unless you hold only trumps.
- **Result:** the declarer's side needs 6 + bid level tricks; the other side needs 8 − level.

There is no official rulebook for this game, so these are all house rules. The defaults follow Nat's brief, and otherwise the most common form we found. Change them under *Menu → Rules and display*:

| Setting | Default |
| --- | --- |
| Wash (reshuffle) for weak hands: optional / automatic / off | optional |
| Wash threshold (A4 K3 Q2 J1, +1 per card over 4 in a suit): 4 or fewer / 3 or fewer | 4 or fewer |
| Trumps must be broken before being led | on |
| First lead in no-trump: declarer / left of declarer | declarer |
| Reveal the partner once the defenders need one more trick | off |
| Declarer may call their own card and play alone | off |
| Scoring: hands won / points (1, 2, 4 … 64 by bid level; undertricks on the same scale) | hands won |

## Layout

```
engine/   cards.js, rng.js, rules.js (pure rules engine), bots.js
web/      index.html, style.css, app.js (table UI, local + online), config.js (room server URL)
server/   room.js (online room logic), local.js (Node dev server), websocket.js, worker.js (Cloudflare)
test/     node:test suites
scripts/  e2e-online.cjs (optional Playwright two-player test), bot-tourney.mjs (bot-vs-bot strength check)
docs/     multiplayer-design.md
legacy/   the original 2019 Expo prototype, kept for reference
```

See [DECISIONS.md](DECISIONS.md) for rule interpretations and tradeoffs. The plan from here (web now, online rooms, iOS later) is in [ROADMAP.md](ROADMAP.md).
