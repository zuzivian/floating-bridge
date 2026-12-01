// What the table shows at a glance, derived from a playerView. Pure: no DOM, so it is unit-tested.
//
// Every function here reads only what the view already exposes. In particular, while the partner
// is secret to this viewer, nothing combines the declarer's tricks with anyone else's: a "side
// total" would give the partner away.

/**
 * Progress towards the contract, for the meter.
 * Returns null before the play starts. Otherwise:
 *   need          tricks the declarer's side needs (6 + level)
 *   defendersNeed tricks the defenders need to beat it (8 − level)
 *   declarer      tricks the declarer has taken
 *   partnerKnown  whether this viewer may see the partner (or the declarer is playing alone)
 *   side          the declarer side's total, or null while the partner is secret
 *   defenders     the defenders' total, or null while the partner is secret
 *   played        tricks completed so far
 */
export function contractProgress(view) {
  if (!view?.contract || (view.phase !== 'play' && view.phase !== 'done')) return null;
  const level = view.contract.level;
  const d = view.declarer;
  const won = view.tricksWon;
  const played = won.reduce((a, b) => a + b, 0);
  const partnerKnown = view.partner !== null && view.partner !== undefined;
  let side = null;
  let defenders = null;
  if (partnerKnown) {
    side = view.partner === d ? won[d] : won[d] + won[view.partner];
    defenders = played - side;
  }
  return { need: 6 + level, defendersNeed: 8 - level, declarer: won[d], partnerKnown, side, defenders, played };
}

/**
 * The status strip: one compact line of facts that used to be repeated in a table under the felt.
 * Items, in order (each only when it applies):
 *   { kind: 'highBid', bid, by }                       during bidding, once someone has bid
 *   { kind: 'contract', bid, by }                      from the partner call on
 *   { kind: 'trumps', suit, broken }                   suit is null in no-trump; broken is null when it doesn't matter
 *   { kind: 'partner', card, who }                     who is null while secret
 */
export function statusItems(view) {
  if (!view) return [];
  const items = [];
  if (view.phase === 'bidding') {
    if (view.highBid) items.push({ kind: 'highBid', bid: view.highBid, by: view.declarer });
    return items;
  }
  if (view.contract) {
    items.push({ kind: 'contract', bid: view.contract.bid, by: view.declarer });
    const tracksBreak = !!view.trump && !!view.config?.trumpMustBeBroken && view.phase === 'play';
    items.push({ kind: 'trumps', suit: view.trump || null, broken: tracksBreak ? !!view.trumpBroken : null });
  }
  if (view.partnerCard) items.push({ kind: 'partner', card: view.partnerCard, who: view.partner ?? null });
  return items;
}

/** One seat's role, shown once: 'declarer' | 'partner' | null (during bidding, nobody has a role yet). */
export function seatRole(view, seat) {
  if (!view || view.phase === 'bidding') return null;
  if (view.declarer === seat) return 'declarer';
  if (view.partner === seat) return 'partner';
  return null;
}
