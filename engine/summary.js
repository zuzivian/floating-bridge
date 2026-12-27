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

/**
 * Whose partner the seat marked 'partner' is, for its label: "Your partner" when you declare, otherwise
 * "West's partner", since "Partner" alone reads as yours when you're defending. A long name would crowd a
 * phone's seat, so it gives way to "Declarer's partner".
 */
export function partnerLabel(view, me, nameOf) {
  if (view.declarer === me) return 'Your partner';
  const name = nameOf(view.declarer);
  return name.length <= 7 ? `${name}'s partner` : "Declarer's partner";
}

/**
 * The word on a seat during the play that says whose side it's on, for the player at `me`, or null:
 *   { kind: 'partner', text }  the declarer's partner, once this player may know (see partnerLabel)
 *   { kind: 'side', text }     your fellow defender, known at the same moment
 *   { kind: 'unknown', text }  not known to you yet
 * It reads only the player's own view, so it can't give a hidden partner away. The declarer has their own
 * label, and your own seat needs none unless you're the partner. Watchers have no side.
 */
export function sideLabel(view, me, seat, nameOf) {
  if (!view || (view.phase !== 'play' && view.phase !== 'done') || seat === view.declarer) return null;
  if (seat === view.partner) return { kind: 'partner', text: partnerLabel(view, me, nameOf) };
  if (me === null || seat === me) return null;
  if (view.partner === null || view.partner === undefined) return { kind: 'unknown', text: 'Side unknown' };
  return me !== view.declarer && me !== view.partner ? { kind: 'side', text: 'Your side' } : null;
}

/** One seat's role, shown once: 'declarer' | 'partner' | null (during bidding, nobody has a role yet). */
export function seatRole(view, seat) {
  if (!view || view.phase === 'bidding') return null;
  if (view.declarer === seat) return 'declarer';
  if (view.partner === seat) return 'partner';
  return null;
}

/**
 * The hand, trick by trick, for the end-of-hand recap. Reads a finished view (everything is public
 * by then). Returns null before the hand is over. Otherwise:
 *   tricks:  [{ n, leader, plays: [{ player, card }], winner, side: 'declarer' | 'defenders', notes }]
 *            notes are small facts about that trick, in order:
 *              { kind: 'partner', player }   the called card was played: the partner showed
 *              { kind: 'trumpsIn', player }  the first trump of the hand (someone ruffed or led one)
 *              { kind: 'decided', made }     the trick that settled the contract
 *   decidedAt: the number of the trick that settled it
 *   bestRun:   the longest run of tricks in a row won by one side, { side, from, to }
 */
export function handRecap(view) {
  if (!view || view.phase !== 'done' || !view.result) return null;
  const r = view.result;
  const declSide = new Set(r.declarerSide);
  let decl = 0;
  let def = 0;
  let decidedAt = null;
  let trumpsSeen = false;
  const tricks = view.tricks.map((t, i) => {
    const n = i + 1;
    const side = declSide.has(t.winner) ? 'declarer' : 'defenders';
    if (side === 'declarer') decl++;
    else def++;
    const notes = [];
    const pc = t.cards.find((p) => p.card === view.partnerCard);
    if (pc && r.declarerSide.length === 2) notes.push({ kind: 'partner', player: pc.player });
    if (view.trump && !trumpsSeen) {
      const first = t.cards.find((p) => p.card[p.card.length - 1] === view.trump);
      if (first) {
        trumpsSeen = true;
        notes.push({ kind: 'trumpsIn', player: first.player });
      }
    }
    if (decidedAt === null && (decl >= r.needed || def >= r.defendersNeeded)) {
      decidedAt = n;
      notes.push({ kind: 'decided', made: decl >= r.needed });
    }
    return { n, leader: t.leader, plays: t.cards, winner: t.winner, side, notes };
  });
  let best = null;
  let run = null;
  for (const t of tricks) {
    run = run && run.side === t.side ? { ...run, to: t.n } : { side: t.side, from: t.n, to: t.n };
    if (!best || run.to - run.from > best.to - best.from) best = run;
  }
  return { tricks, decidedAt, bestRun: best };
}

/**
 * Everyone else's rating change after a rated hand, for the result card: [{ seat, delta, text }].
 * `changes` is the server's per-seat list (null for a seat that isn't rated: a bot, or someone who
 * sat down after the deal). Your own change is shown on its own line, so it's left out here.
 */
export function othersRatingChanges(changes, me) {
  if (!Array.isArray(changes)) return [];
  return changes
    .map((delta, seat) => ({ seat, delta }))
    .filter(({ seat, delta }) => seat !== me && Number.isFinite(delta))
    .map(({ seat, delta }) => ({ seat, delta, text: delta > 0 ? `+${delta}` : delta < 0 ? `−${-delta}` : '±0' }));
}

/** Levels of bids shown at once in the bid panel: enough for nearly every auction, and your hand stays on screen. */
export const BID_LEVELS_SHOWN = 3;

/**
 * The levels the bid panel shows, { from, to, more }: the lowest level still open and the two above it, or
 * everything from there up when `all` is asked for. `more` says whether higher levels are being held back.
 */
export function bidLevels(legal, all = false) {
  const lowest = legal.length ? Math.min(...legal.map((b) => Number(b[0]))) : 7;
  const from = Math.min(lowest, 8 - BID_LEVELS_SHOWN);
  const short = from + BID_LEVELS_SHOWN - 1;
  return { from, to: all ? 7 : short, more: short < 7 };
}
