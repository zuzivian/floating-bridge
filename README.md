# Floating Bridge

Singaporean (floating) bridge in the browser. Four players, a 52-card deck, a secret partner.

**Status:** slice 1 — a tested rules engine and a local table where you play against three bots.
Online multiplayer rooms are next (design doc first).

## Play locally

Needs Node 20+. No install step, no dependencies.

```sh
npm start          # serves the repo at http://localhost:8080/
```

Open <http://localhost:8080/>. (Any static server works, e.g. `python3 -m http.server`, then open `/web/`.
Opening `web/index.html` straight from disk won't work because browsers block ES modules on `file://`.)

## Test

```sh
npm test
```

## Rules implemented

- **Deal:** 13 cards each from a seeded shuffle, so any hand can be replayed from its seed (set one under *Rules*).
- **Bidding:** levels 1–7, clubs < diamonds < hearts < spades < no-trump. Pass any time; three passes after a bid end the auction. Four passes with no bid redeal.
- **Partner:** the winning bidder names a card; whoever holds it is their secret partner, revealed when that card is played.
- **Play:** follow suit if you can. In a suit contract the player left of the declarer leads; in no-trump the declarer leads. Trumps can't be led until broken unless you hold only trumps.
- **Result:** the declarer's side needs 6 + bid level tricks; the other side needs 8 − level.

House-rule toggles (the *Rules* button):

| Toggle | Default |
| --- | --- |
| Wash on a hand of ≤ 4 points (A4 K3 Q2 J1, +1 per card over 4 in a suit): optional / automatic / off | optional |
| Trumps must be broken before being led | on |
| Declarer may call their own card and play alone | off |

## Layout

```
engine/   cards.js, rng.js, rules.js (pure rules engine), bots.js
web/      index.html, style.css, app.js (local table)
test/     node:test suites
scripts/  serve.js (zero-dependency static server)
legacy/   the original 2019 Expo prototype, kept for reference
```

See [DECISIONS.md](DECISIONS.md) for rule interpretations and tradeoffs.
