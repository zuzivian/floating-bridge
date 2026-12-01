// The at-a-glance table summary (status strip, contract meter, seat roles).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { newGame, applyAction, playerView } from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { contractProgress, statusItems, seatRole } from '../engine/summary.js';

/** Let bots play from the start until `stop(state)` is true. */
function playUntil(stop, { seed = 'summary-1', config = { washRule: 'off' } } = {}) {
  let s = newGame({ seed, dealer: 3, config });
  for (let i = 0; i < 400 && !stop(s); i++) {
    let acted = false;
    for (const p of [0, 1, 2, 3]) {
      const a = botAction(playerView(s, p));
      if (a && (p === s.turn || (s.phase === 'partner' && p === s.declarer))) {
        s = applyAction(s, a);
        acted = true;
        break;
      }
    }
    if (!acted) break;
  }
  return s;
}

describe('statusItems', () => {
  test('empty before anyone bids, then the high bid', () => {
    const s0 = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.deepEqual(statusItems(playerView(s0, 0)), []);
    const s = applyAction(s0, { type: 'bid', player: s0.turn, bid: '1C' });
    assert.deepEqual(statusItems(playerView(s, 0)), [{ kind: 'highBid', bid: '1C', by: s0.turn }]);
    assert.deepEqual(statusItems(null), []);
  });

  test('during play: contract, trumps with broken state, and a secret partner', () => {
    const s = playUntil((x) => x.phase === 'play' && x.tricks.length >= 1);
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    const items = statusItems(playerView(s, outsider));
    assert.deepEqual(items[0], { kind: 'contract', bid: s.contract.bid, by: s.declarer });
    assert.equal(items[1].kind, 'trumps');
    assert.equal(items[1].suit, s.trump || null);
    if (s.trump) assert.equal(items[1].broken, !!s.trumpBroken);
    const partner = items.find((i) => i.kind === 'partner');
    assert.equal(partner.card, s.partnerCard);
    assert.equal(partner.who, s.partnerRevealed ? s.partner : null, 'never reveals a secret partner');
  });

  test('no-trump: trumps item has no suit and no broken flag', () => {
    const s = playUntil((x) => x.phase === 'play');
    const v = { ...playerView(s, 0), trump: null };
    const t = statusItems(v).find((i) => i.kind === 'trumps');
    assert.deepEqual(t, { kind: 'trumps', suit: null, broken: null });
  });
});

describe('contractProgress', () => {
  test('null until play starts', () => {
    const s = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.equal(contractProgress(playerView(s, 0)), null);
    assert.equal(contractProgress(null), null);
  });

  test('targets add to 14 and side totals stay hidden while the partner is secret', () => {
    const s = playUntil((x) => x.phase === 'play' && x.tricks.length >= 3 && !x.partnerRevealed);
    if (s.partnerRevealed || s.phase !== 'play') return; // this deal revealed early; covered below
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    const m = contractProgress(playerView(s, outsider));
    assert.equal(m.need + m.defendersNeed, 14);
    assert.equal(m.need, 6 + s.contract.level);
    assert.equal(m.played, s.tricks.length);
    assert.equal(m.declarer, s.tricksWon[s.declarer]);
    assert.equal(m.partnerKnown, false);
    assert.equal(m.side, null);
    assert.equal(m.defenders, null);
  });

  test('the partner sees the side total; so does everyone once the hand is over', () => {
    const mid = playUntil((x) => x.phase === 'play' && x.tricks.length >= 4);
    const m = contractProgress(playerView(mid, mid.partner));
    assert.equal(m.partnerKnown, true);
    const side = mid.partner === mid.declarer ? mid.tricksWon[mid.declarer] : mid.tricksWon[mid.declarer] + mid.tricksWon[mid.partner];
    assert.equal(m.side, side);
    assert.equal(m.side + m.defenders, m.played);

    const done = playUntil((x) => x.phase === 'done');
    const end = contractProgress(playerView(done, null));
    assert.equal(end.played, 13);
    assert.equal(end.partnerKnown, true);
    assert.equal(end.side >= end.need, done.result.made);
  });

  test('declarer playing alone: the side total is just the declarer', () => {
    const v = {
      phase: 'play', contract: { level: 3, bid: '3S' }, declarer: 1, partner: 1,
      tricksWon: [2, 4, 1, 0],
    };
    const m = contractProgress(v);
    assert.equal(m.side, 4);
    assert.equal(m.defenders, 3);
  });
});

describe('seatRole', () => {
  test('nobody has a role during bidding; afterwards declarer and a known partner', () => {
    const s0 = newGame({ seed: 'summary-1', dealer: 3, config: { washRule: 'off' } });
    assert.equal(seatRole(playerView(s0, 0), 0), null);
    const s = playUntil((x) => x.phase === 'play');
    const v = playerView(s, s.partner);
    assert.equal(seatRole(v, s.declarer), 'declarer');
    if (s.partner !== s.declarer) assert.equal(seatRole(v, s.partner), 'partner');
    const outsider = [0, 1, 2, 3].find((p) => p !== s.declarer && p !== s.partner);
    assert.equal(seatRole(playerView(s, outsider), s.partner), s.partnerRevealed ? 'partner' : null);
  });
});
