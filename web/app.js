// Local table: you (seat 0, South) against three bots.
// The UI only ever renders playerView(state, 0), so it cannot show hidden cards by accident.

import {
  newGame,
  applyAction,
  playerView,
  legalPlays,
  legalBids,
  canWash,
  callableCards,
  ALL_BIDS,
  RulesError,
} from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { SUIT_SYMBOL, rankOf, suitOf, cardLabel, handPoints, RANKS } from '../engine/cards.js';

const ME = 0;
const SEAT_NAMES = ['You', 'West', 'North', 'East'];
const BOT_DELAY = 650;
const TRICK_PAUSE = 1300;

const $ = (sel) => document.querySelector(sel);
const el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) n.append(c);
  return n;
};

let state = null;
let dealer = 3;
let handsPlayed = 0;
const tally = [0, 0, 0, 0]; // hands won per seat
let pendingTimer = null;
let showLastTrick = false;
let partnerSuit = 'S';
let message = '';

const isRed = (c) => suitOf(c) === 'H' || suitOf(c) === 'D';

function cardEl(card, { onclick, disabled, small } = {}) {
  const r = rankOf(card) === 'T' ? '10' : rankOf(card);
  const s = SUIT_SYMBOL[suitOf(card)];
  const tag = onclick ? 'button' : 'div';
  return el(
    tag,
    {
      class: `card ${isRed(card) ? 'red' : 'black'}${small ? ' small' : ''}${disabled ? ' disabled' : ''}`,
      type: onclick ? 'button' : null,
      disabled: onclick && disabled ? true : null,
      'aria-label': cardLabel(card),
      onclick,
    },
    el('span', { class: 'corner' }, r, el('br'), s),
    el('span', { class: 'pip' }, s),
  );
}

function bidLabel(bid) {
  if (bid === null) return 'Pass';
  const level = bid[0];
  const strain = bid.slice(1);
  return el('span', { class: `bid ${strain === 'H' || strain === 'D' ? 'red' : ''}` }, level, SUIT_SYMBOL[strain]);
}

function readConfig() {
  return {
    washRule: $('#opt-wash').value,
    trumpMustBeBroken: $('#opt-trump').checked,
    allowCallOwnCard: $('#opt-self').checked,
  };
}

function startHand() {
  clearTimeout(pendingTimer);
  dealer = (dealer + 1) % 4;
  const seedText = $('#opt-seed').value.trim();
  const seed = seedText || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  state = newGame({ seed, dealer, config: readConfig() });
  showLastTrick = false;
  message = '';
  render();
  schedule();
}

function act(action) {
  try {
    const before = state;
    state = applyAction(state, action);
    message = '';
    if (state.phase === 'play' || state.phase === 'done') {
      showLastTrick = state.tricks.length > before.tricks.length;
    }
    const washed = state.dealNumber !== before.dealNumber;
    if (washed) {
      const last = state.events.findLast((e) => e.type === 'wash' || e.type === 'passedOut');
      message =
        last?.type === 'wash'
          ? `${SEAT_NAMES[last.player]} called a wash (${last.points} pts). Reshuffled.`
          : 'Everyone passed. Reshuffled.';
    }
  } catch (e) {
    if (!(e instanceof RulesError)) throw e;
    message = e.message;
  }
  render();
  schedule();
}

/** Run the next bot move after a short delay. */
function schedule() {
  clearTimeout(pendingTimer);
  if (state.phase === 'done') {
    pendingTimer = setTimeout(finishHand, TRICK_PAUSE);
    return;
  }
  const delay = showLastTrick ? TRICK_PAUSE : BOT_DELAY;
  // Bots may call a wash out of turn during bidding.
  const seats = state.phase === 'bidding' ? [1, 2, 3] : state.turn === ME ? [] : [state.turn ?? -1];
  for (const p of seats) {
    if (p === ME || p < 0) continue;
    const a = botAction(playerView(state, p));
    if (a && (a.type === 'wash' || p === state.turn || state.phase === 'partner')) {
      pendingTimer = setTimeout(() => act(a), delay);
      return;
    }
  }
  if (showLastTrick) {
    pendingTimer = setTimeout(() => {
      showLastTrick = false;
      render();
    }, delay);
  }
}

function finishHand() {
  const r = state.result;
  handsPlayed++;
  for (const p of r.winners) tally[p]++;
  const youWon = r.winners.includes(ME);
  const side = r.declarerSide.map((p) => SEAT_NAMES[p]).join(' + ');
  const body = $('#result-body');
  body.replaceChildren(
    el('h2', {}, youWon ? 'You win this hand' : 'You lose this hand'),
    el(
      'p',
      {},
      `${side} bid `,
      bidLabel(r.bid),
      ` and needed ${r.needed} tricks. They took ${r.declarerTricks}: contract ${r.made ? 'made' : 'defeated'}.`,
    ),
    el('p', { class: 'muted' }, `Partner card was ${cardLabel(state.partnerCard)} (${SEAT_NAMES[state.partner]}).`),
  );
  $('#result-dialog').showModal();
  renderInfo(playerView(state, ME));
}

// ---------- rendering ----------

function render() {
  const v = playerView(state, ME);
  renderSeats(v);
  renderTrick(v);
  renderHand(v);
  renderPanel(v);
  renderStatus(v);
  renderInfo(v);
}

function seatBadge(v, p) {
  const tags = [];
  if (v.declarer === p && v.phase !== 'bidding') tags.push(el('span', { class: 'tag tag-decl' }, 'Declarer'));
  if (v.partner === p && v.phase !== 'bidding') tags.push(el('span', { class: 'tag tag-partner' }, 'Partner'));
  if (v.dealer === p) tags.push(el('span', { class: 'tag' }, 'Dealer'));
  return tags;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function seatMeta(v, p) {
  const parts = [];
  if (v.phase === 'play' || v.phase === 'done') parts.push(plural(v.tricksWon[p], 'trick'));
  if (p !== ME) parts.push(plural(v.handCounts[p], 'card'));
  return parts.join(' · ');
}

function renderSeats(v) {
  for (const node of document.querySelectorAll('.seat')) {
    const p = Number(node.dataset.seat);
    const lastBid = v.phase === 'bidding' ? v.auction.findLast((a) => a.player === p) : null;
    node.classList.toggle('active', v.turn === p && v.phase !== 'done');
    node.replaceChildren(
      el('div', { class: 'seat-name' }, SEAT_NAMES[p], ...seatBadge(v, p)),
      el('div', { class: 'seat-meta' }, seatMeta(v, p)),
      lastBid ? el('div', { class: 'seat-bid' }, bidLabel(lastBid.bid)) : '',
    );
  }
}

function renderTrick(v) {
  let plays = v.trick;
  if (plays.length === 0 && showLastTrick && v.tricks.length) plays = v.tricks[v.tricks.length - 1].cards;
  const winner = plays.length === 4 && v.trick.length === 0 ? v.tricks[v.tricks.length - 1].winner : null;
  for (const slot of document.querySelectorAll('.slot')) {
    const p = Number(slot.dataset.seat);
    const play = plays.find((t) => t.player === p);
    slot.replaceChildren(play ? cardEl(play.card) : '');
    slot.classList.toggle('won', winner === p);
  }
}

function renderHand(v) {
  const legal = new Set(legalPlays(v, ME));
  const myTurnToPlay = v.phase === 'play' && v.turn === ME && !showLastTrick;
  $('#hand').replaceChildren(
    ...v.hand.map((c) =>
      cardEl(c, {
        onclick: () => myTurnToPlay && act({ type: 'play', player: ME, card: c }),
        disabled: v.phase === 'play' && (!myTurnToPlay || !legal.has(c)),
      }),
    ),
  );
  $('#hand').classList.toggle('your-turn', myTurnToPlay);
}

function renderPanel(v) {
  const panel = $('#panel');
  panel.replaceChildren();
  panel.hidden = true;

  if (v.phase === 'bidding' && (v.turn === ME || canWash(state, ME))) {
    panel.hidden = false;
    const legal = new Set(legalBids(v));
    const yourTurn = v.turn === ME;
    const grid = el(
      'div',
      { class: 'bid-grid' },
      ALL_BIDS.map((b) =>
        el(
          'button',
          {
            type: 'button',
            class: 'bid-btn',
            disabled: !yourTurn || !legal.has(b),
            onclick: () => act({ type: 'bid', player: ME, bid: b }),
          },
          bidLabel(b),
        ),
      ),
    );
    panel.append(
      el('h3', {}, yourTurn ? 'Your bid' : 'Waiting to bid'),
      grid,
      el(
        'div',
        { class: 'panel-actions' },
        el(
          'button',
          { type: 'button', disabled: !yourTurn, onclick: () => act({ type: 'pass', player: ME }) },
          'Pass',
        ),
        canWash(state, ME)
          ? el(
              'button',
              { type: 'button', class: 'wash', onclick: () => act({ type: 'wash', player: ME }) },
              `Wash (${handPoints(v.hand)} pts)`,
            )
          : '',
      ),
    );
  }

  if (v.phase === 'partner' && v.declarer === ME) {
    panel.hidden = false;
    const allowed = new Set(callableCards(state));
    const tabs = el(
      'div',
      { class: 'suit-tabs', role: 'tablist' },
      ['S', 'H', 'D', 'C'].map((s) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(partnerSuit === s),
            class: `suit-tab ${s === 'H' || s === 'D' ? 'red' : ''}`,
            onclick: () => {
              partnerSuit = s;
              render();
            },
          },
          SUIT_SYMBOL[s],
        ),
      ),
    );
    const cards = el(
      'div',
      { class: 'partner-cards' },
      [...RANKS].reverse().map((r) => {
        const c = r + partnerSuit;
        return cardEl(c, {
          small: true,
          disabled: !allowed.has(c),
          onclick: () => act({ type: 'callPartner', player: ME, card: c }),
        });
      }),
    );
    panel.append(el('h3', {}, 'Call your partner card'), tabs, cards);
  }
}

function renderStatus(v) {
  let text = '';
  if (v.phase === 'bidding') {
    text = v.turn === ME ? 'Your turn to bid.' : `${SEAT_NAMES[v.turn]} is bidding…`;
    if (v.highBid) text = `High bid: ${v.highBid.replace('NT', ' NT')} by ${SEAT_NAMES[v.declarer]}. ${text}`;
  } else if (v.phase === 'partner') {
    text = v.declarer === ME ? 'You won the auction.' : `${SEAT_NAMES[v.declarer]} is choosing a partner card…`;
  } else if (v.phase === 'play') {
    if (showLastTrick && v.trick.length === 0) {
      text = `${SEAT_NAMES[v.tricks[v.tricks.length - 1].winner]} won the trick.`;
    } else {
      text = v.turn === ME ? 'Your turn — pick a card.' : `${SEAT_NAMES[v.turn]} to play…`;
    }
  } else if (v.phase === 'done') {
    text = 'Hand over.';
  }
  $('#status').replaceChildren(
    message ? el('div', { class: 'message' }, message) : '',
    el('div', {}, text),
  );
}

function renderInfo(v) {
  const rows = [];
  if (v.contract) {
    rows.push(
      el('div', { class: 'info-row' }, el('span', {}, 'Contract'), el('strong', {}, bidLabel(v.contract.bid), ' · ', SEAT_NAMES[v.declarer])),
    );
    rows.push(
      el('div', { class: 'info-row' }, el('span', {}, 'Trumps'), el('strong', {}, v.trump ? SUIT_SYMBOL[v.trump] : 'None')),
    );
  }
  if (v.partnerCard) {
    const who = v.partner === null ? 'secret' : SEAT_NAMES[v.partner];
    rows.push(el('div', { class: 'info-row' }, el('span', {}, 'Partner card'), el('strong', {}, cardLabel(v.partnerCard), ` (${who})`)));
  }
  if (v.phase === 'play' && v.trump && v.config.trumpMustBeBroken) {
    rows.push(el('div', { class: 'info-row' }, el('span', {}, 'Trumps broken'), el('strong', {}, v.trumpBroken ? 'Yes' : 'No')));
  }
  if (v.contract && (v.phase === 'play' || v.phase === 'done')) {
    const needed = 6 + v.contract.level;
    rows.push(el('div', { class: 'info-row' }, el('span', {}, 'Declarer side needs'), el('strong', {}, `${needed} tricks`)));
  }
  if (v.phase === 'bidding' && v.auction.length) {
    rows.push(
      el('div', { class: 'auction' }, el('span', {}, 'Auction'), el('ol', {}, v.auction.map((a) => el('li', {}, `${SEAT_NAMES[a.player]}: `, bidLabel(a.bid))))),
    );
  }
  rows.push(
    el(
      'div',
      { class: 'info-row tally' },
      el('span', {}, `Hands won (${handsPlayed} played)`),
      el('strong', {}, SEAT_NAMES.map((n, i) => `${n} ${tally[i]}`).join(' · ')),
    ),
  );
  $('#info').replaceChildren(...rows);
}

// ---------- wiring ----------

$('#btn-new').addEventListener('click', startHand);
$('#btn-next').addEventListener('click', () => setTimeout(startHand, 0));
$('#btn-settings').addEventListener('click', (e) => {
  const s = $('#settings');
  s.hidden = !s.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!s.hidden));
});

startHand();
