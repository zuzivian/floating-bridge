# Floating Bridge

Singaporean (floating) bridge in the browser. Four players, a 52-card deck, a secret partner.

**Status:** live at bridge.natwong.dev. A tested rules engine; online rooms; and, as a backup, a local table against three bots or 2–4 people on one device.

**Play with friends** is the way in: one tap makes a room, the table shows its code, a Share button and a QR code, and the hand deals itself 5 seconds after the fourth person sits (anyone seated can tap Wait). A friend opens the link (or types the code) and is seated. With two or three, "Start with bots" fills the seats. "Find a game" (Menu) matches by rating instead. Online play adds:

<img src="docs/start/start-375.png" width="180" alt="Start screen"> <img src="docs/start/waiting-375.png" width="180" alt="Waiting room with code, Share and QR code"> <img src="docs/start/countdown-375.png" width="180" alt="Countdown to the deal">

- Elo-style ratings: no accounts, one anonymous ID per device. The result card explains each change.
- An opt-in leaderboard (all time and this week), with Report.
- Your own stats in My profile, kept on your device only.
- Quick reactions between hands.
- A rematch vote at the end of a match.
- A turn clock, so one idle player can't stall a table.
- Guards against rating farming.

## Play locally

Needs Node 22+. No install step, no dependencies.

```sh
npm start          # http://localhost:8080/ — local play plus online rooms (in memory)
```

Open <http://localhost:8080/>. New to the game? Tap **Learn** on the start screen for three short lessons that teach on the table itself: a glowing move, a small picture and a few words, with the full sentence behind **?** (also under *Menu → Learn in 3 hands*). To share one device between 2–4 people, pick **People at this device** under *Menu → Rules and display*. Tap **Play with friends**, then open the invite link in another browser
to play each other. (Opening `web/index.html` straight from disk won't work because browsers block ES modules on `file://`.)

Production hosting of rooms (Cloudflare Workers + Durable Objects) is in [DEPLOY.md](DEPLOY.md).

## Accessibility

Playable by keyboard alone: Tab between areas, arrow keys inside your hand, the bid grid and the partner-card picker, Enter or Space to choose. Shortcuts: H reads your hand, T describes the table, I gives a hint, P passes, ? opens help. Optional four-colour suits and tap-twice-to-play under *Menu → Rules and display*. Screen readers hear every bid, card played and trick won, plus when it's your turn. Text contrast meets WCAG AA, and motion is reduced when the OS asks for it. On iPhone, add it from Safari (Share → *Add to Home Screen*) to get a home-screen app that plays the bots offline; online rooms still need a connection. **Menu → How to play** explains the rules and this table's house rules.

## Test

```sh
npm test                          # unit tests, plus a parse check of every script and a conflict-marker scan
node scripts/e2e-online.cjs       # browser checks need the bundled Playwright Chromium; see scripts/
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
| Match length: 4 hands / 8 hands / a running tally | 4 hands |
| Time per move, online: 20 / 30 / 45 / 90 seconds / no limit (quick tables always 20). It starts once a finished trick has shown; the last 5 seconds turn red. When it runs out the bot makes that move, labelled "timed out" | 20 seconds |

## Layout

```
engine/   rules.js (pure rules engine), cards.js, rng.js, bots.js, match.js, rating.js (Elo maths),
          matchmaking.js, names.js (name moderation), reactions.js, table.js (table timings), hotseat.js, summary.js
web/      index.html, style.css, app.js (table UI, local + online), start.js + start.css (start screen,
          waiting room, countdown), qr.js (the invite QR code), profile.js (history and stats),
          autosit.js, coach.js (the coach and guided hand), lessons.js, cue.js and pictures.js (what a lesson shows at each move), practice.js, install.js, sw.js (offline),
          config.js (room server URL)
server/   room.js (online room logic), ratings.js (ratings, leaderboard, reports), lobby.js,
          limiter.js (rate limits and salted keys), sha256.js, webpush.js,
          local.js (Node dev server), websocket.js, worker.js (Cloudflare)
test/     node:test suites; source-guard.test.js also checks every script parses
scripts/  browser checks (e2e-online, keyboard, offline, online, invite, lobby, board, push,
          reactions, clock, rematch, guide, layout, contrast,
          table: four people and a whole match; friends: taps from
          opening the site to the first deal; rooms: switching, slow links, house rules), bot tools (bot-tourney, bot-ab, calibrate-ratings)
docs/     multiplayer-design.md, IPHONE-CHECKLIST.md, screenshots from the browser checks
legacy/   the original 2019 Expo prototype, kept for reference
```

See [DECISIONS.md](DECISIONS.md) for rule interpretations and tradeoffs. The plan from here (web now, online rooms, iOS later) is in [ROADMAP.md](ROADMAP.md).
