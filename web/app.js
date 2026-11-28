// Floating Bridge table UI.
//
// Two modes share one renderer:
//   local  — you (seat 0) vs three bots; the engine runs in this tab.
//   online — a room on the server; the server sends only playerView(state, yourSeat).
// The renderer only ever reads a playerView, so it cannot show hidden cards by accident.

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
import { ROOM_SERVER_URL } from './config.js';

const BOT_DELAY = 650;
const TRICK_PAUSE = 1300;
const LOCAL_NAMES = ['You', 'West', 'North', 'East'];
const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;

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
const store = {
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

// ---------- shared UI state ----------

const ui = {
  mode: 'local',
  view: null, // playerView for `me` (null in an online lobby)
  me: 0, // my seat, or null when spectating
  roster: null, // online only
  tally: [0, 0, 0, 0],
  handsPlayed: 0,
  showLastTrick: false,
  message: '',
  partnerSuit: 'S',
};
let lastTrickTimer = null;

const baseSeat = () => ui.me ?? 0;
const seatAtPos = (pos) => (baseSeat() + pos) % 4;

function nameOf(seat) {
  if (ui.mode === 'local') return LOCAL_NAMES[seat];
  if (seat === ui.me) return 'You';
  const r = ui.roster?.[seat];
  if (!r || !r.human) return `Bot ${seat + 1}`;
  return r.bot ? `${r.name} (bot)` : r.name;
}

function send(action) {
  if (ui.mode === 'local') localAct(action);
  else online.send({ t: 'action', action });
}

/** Called whenever a new view arrives, in either mode. */
function setView(view) {
  const prev = ui.view;
  ui.view = view;
  if (view && prev && view.tricks && prev.tricks && view.tricks.length > prev.tricks.length && view.trick.length === 0) {
    ui.showLastTrick = true;
    clearTimeout(lastTrickTimer);
    lastTrickTimer = setTimeout(() => {
      ui.showLastTrick = false;
      render();
    }, TRICK_PAUSE);
  }
  if (!view || view.phase !== 'done') {
    if ($('#result-dialog').open) $('#result-dialog').close();
  }
}

// ---------- local mode ----------

const local = { state: null, dealer: 3, timer: null };

function readConfig() {
  return {
    washRule: $('#opt-wash').value,
    trumpMustBeBroken: $('#opt-trump').checked,
    allowCallOwnCard: $('#opt-self').checked,
  };
}

function startLocalHand() {
  clearTimeout(local.timer);
  local.dealer = (local.dealer + 1) % 4;
  const seedText = $('#opt-seed').value.trim();
  const seed = seedText || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  local.state = newGame({ seed, dealer: local.dealer, config: readConfig() });
  ui.showLastTrick = false;
  ui.message = '';
  ui.view = null;
  setView(playerView(local.state, 0));
  render();
  scheduleLocal();
}

function localAct(action) {
  const before = local.state;
  try {
    local.state = applyAction(local.state, action);
    ui.message = '';
    if (local.state.dealNumber !== before.dealNumber) {
      const last = local.state.events.findLast((e) => e.type === 'wash' || e.type === 'passedOut');
      ui.message =
        last?.type === 'wash'
          ? `${nameOf(last.player)} called a wash (${last.points} pts). Reshuffled.`
          : 'Everyone passed. Reshuffled.';
    }
  } catch (e) {
    if (!(e instanceof RulesError)) throw e;
    ui.message = e.message;
  }
  setView(playerView(local.state, 0));
  if (local.state.phase === 'done' && before.phase !== 'done') {
    ui.handsPlayed++;
    for (const p of local.state.result.winners) ui.tally[p]++;
    setTimeout(showResult, TRICK_PAUSE);
  }
  render();
  scheduleLocal();
}

function scheduleLocal() {
  clearTimeout(local.timer);
  const s = local.state;
  if (ui.mode !== 'local' || s.phase === 'done') return;
  const trickJustEnded = s.trick.length === 0 && s.tricks.length > 0 && ui.showLastTrick;
  const delay = trickJustEnded ? TRICK_PAUSE : BOT_DELAY;
  for (const p of [1, 2, 3]) {
    const a = botAction(playerView(s, p));
    if (a && (a.type === 'wash' || p === s.turn)) {
      local.timer = setTimeout(() => localAct(a), delay);
      return;
    }
  }
}

// ---------- online mode ----------

const apiBase = () => (ROOM_SERVER_URL || location.origin).replace(/\/$/, '');

const online = {
  ws: null,
  code: null,
  name: '',
  retry: 0,
  leaving: false,
  lastSeq: -1,
  timer: null,

  send(obj) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
    else {
      ui.message = 'Not connected yet…';
      render();
    }
  },

  async roomExists(code) {
    try {
      const res = await fetch(`${apiBase()}/api/rooms/${code}`);
      return res.status === 200;
    } catch {
      return null; // unknown (network)
    }
  },

  connect() {
    clearTimeout(this.timer);
    const url = `${apiBase().replace(/^http/, 'ws')}/api/rooms/${this.code}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      setConn('');
      ws.send(JSON.stringify({ t: 'hello', name: this.name, token: store.get(`fb-token-${this.code}`) || undefined }));
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    ws.onclose = async () => {
      if (this.ws !== ws || this.leaving) return;
      setConn('Connection lost — reconnecting…');
      if (this.retry >= 3 && (await this.roomExists(this.code)) === false) {
        setConn('This room no longer exists.');
        return;
      }
      const wait = Math.min(8000, 500 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), wait);
    };
  },

  onMessage(m) {
    if (m.t === 'welcome') {
      store.set(`fb-token-${this.code}`, m.token);
      this.lastSeq = -1;
      return;
    }
    if (m.t === 'error') {
      ui.message = m.message;
      render();
      return;
    }
    if (m.t !== 'state' || m.seq <= this.lastSeq) return;
    this.lastSeq = m.seq;
    const wasDone = ui.view?.phase === 'done';
    ui.me = m.you;
    ui.roster = m.roster;
    ui.tally = m.tally;
    ui.handsPlayed = m.handNo;
    ui.spectators = m.spectators;
    ui.message = '';
    setView(m.view);
    if (m.view?.phase === 'done' && !wasDone) setTimeout(showResult, TRICK_PAUSE);
    render();
  },
};

function setConn(text) {
  $('#conn-status').textContent = text;
}

async function joinRoom(code, name) {
  clearTimeout(local.timer);
  online.code = code;
  online.name = name;
  online.leaving = false;
  online.retry = 0;
  ui.mode = 'online';
  ui.view = null;
  ui.me = null;
  ui.roster = null;
  ui.tally = [0, 0, 0, 0];
  ui.message = '';
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  history.replaceState(null, '', url);
  $('#room-code').textContent = code;
  setConn('Connecting…');
  render();
  online.connect();
}

function leaveRoom() {
  online.leaving = true;
  clearTimeout(online.timer);
  online.ws?.close();
  online.ws = null;
  const url = new URL(location.href);
  url.searchParams.delete('room');
  history.replaceState(null, '', url);
  ui.mode = 'local';
  ui.me = 0;
  ui.roster = null;
  ui.tally = [0, 0, 0, 0];
  ui.handsPlayed = 0;
  startLocalHand();
}

// ---------- rendering ----------

const isRed = (c) => suitOf(c) === 'H' || suitOf(c) === 'D';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
  const strain = bid.slice(1);
  return el('span', { class: `bid ${strain === 'H' || strain === 'D' ? 'red' : ''}` }, bid[0], SUIT_SYMBOL[strain]);
}

function render() {
  const isOnline = ui.mode === 'online';
  $('#online-bar').hidden = !isOnline;
  $('#btn-online').hidden = isOnline;
  $('#btn-new').hidden = isOnline;
  $('#seed-row').hidden = isOnline;
  $('#btn-stand').hidden = !isOnline || ui.me === null || (ui.view && ui.view.phase !== 'done');
  const v = ui.view;
  renderSeats(v);
  renderTrick(v);
  renderHand(v);
  renderPanel(v);
  renderStatus(v);
  renderInfo(v);
}

function seatTags(v, p) {
  const tags = [];
  if (v && v.declarer === p && v.phase !== 'bidding') tags.push(el('span', { class: 'tag tag-decl' }, 'Declarer'));
  if (v && v.partner === p && v.phase !== 'bidding') tags.push(el('span', { class: 'tag tag-partner' }, 'Partner'));
  if (v && v.dealer === p) tags.push(el('span', { class: 'tag' }, 'Dealer'));
  if (ui.roster?.[p]?.human && !ui.roster[p].connected) tags.push(el('span', { class: 'tag tag-away' }, 'Away'));
  return tags;
}

function seatMeta(v, p) {
  if (!v) return '';
  const parts = [];
  if (v.phase === 'play' || v.phase === 'done') parts.push(plural(v.tricksWon[p], 'trick'));
  if (p !== ui.me) parts.push(plural(v.handCounts[p], 'card'));
  return parts.join(' · ');
}

function renderSeats(v) {
  for (const node of document.querySelectorAll('.seat')) {
    const p = seatAtPos(Number(node.dataset.pos));
    const lastBid = v?.phase === 'bidding' ? v.auction.findLast((a) => a.player === p) : null;
    const canSit = ui.mode === 'online' && ui.me === null && ui.roster && !ui.roster[p].human;
    node.classList.toggle('active', !!v && v.turn === p && v.phase !== 'done');
    node.replaceChildren(
      el('div', { class: 'seat-name' }, nameOf(p), ...seatTags(v, p)),
      el('div', { class: 'seat-meta' }, seatMeta(v, p)),
      lastBid ? el('div', { class: 'seat-bid' }, bidLabel(lastBid.bid)) : '',
      canSit
        ? el('button', { type: 'button', class: 'sit', onclick: () => online.send({ t: 'sit', seat: p, name: online.name }) }, 'Sit here')
        : '',
    );
  }
}

function renderTrick(v) {
  let plays = v ? v.trick : [];
  if (v && plays.length === 0 && ui.showLastTrick && v.tricks.length) plays = v.tricks[v.tricks.length - 1].cards;
  const winner = v && plays.length === 4 && v.trick.length === 0 ? v.tricks[v.tricks.length - 1].winner : null;
  for (const slot of document.querySelectorAll('.slot')) {
    const p = seatAtPos(Number(slot.dataset.pos));
    const play = plays.find((t) => t.player === p);
    slot.replaceChildren(play ? cardEl(play.card) : '');
    slot.classList.toggle('won', winner === p);
  }
}

function renderHand(v) {
  const hand = v ? v.hand : [];
  const legal = new Set(v && ui.me !== null ? legalPlays(v, ui.me) : []);
  const myTurnToPlay = !!v && v.phase === 'play' && v.turn === ui.me && !ui.showLastTrick;
  $('#hand').replaceChildren(
    ...hand.map((c) =>
      cardEl(c, {
        onclick: () => myTurnToPlay && send({ type: 'play', player: ui.me, card: c }),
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
  const me = ui.me;

  // Online: start / next hand.
  if (ui.mode === 'online' && me !== null && (!v || v.phase === 'done')) {
    panel.hidden = false;
    panel.append(
      el('h3', {}, v ? 'Hand over' : 'Ready when you are'),
      el('p', { class: 'muted' }, 'Empty seats are played by bots. Friends can join with the invite link at any time.'),
      el(
        'div',
        { class: 'panel-actions' },
        el('button', { type: 'button', class: 'primary', onclick: () => online.send({ t: 'start', config: readConfig() }) }, v ? 'Deal next hand' : 'Deal'),
      ),
    );
    return;
  }
  if (!v || me === null) return;

  if (v.phase === 'bidding' && (v.turn === me || canWash(v, me))) {
    panel.hidden = false;
    const legal = new Set(legalBids(v));
    const yourTurn = v.turn === me;
    panel.append(
      el('h3', {}, yourTurn ? 'Your bid' : 'Waiting to bid'),
      el(
        'div',
        { class: 'bid-grid' },
        ALL_BIDS.map((b) =>
          el(
            'button',
            { type: 'button', class: 'bid-btn', disabled: !yourTurn || !legal.has(b), onclick: () => send({ type: 'bid', player: me, bid: b }) },
            bidLabel(b),
          ),
        ),
      ),
      el(
        'div',
        { class: 'panel-actions' },
        el('button', { type: 'button', disabled: !yourTurn, onclick: () => send({ type: 'pass', player: me }) }, 'Pass'),
        canWash(v, me)
          ? el('button', { type: 'button', class: 'wash', onclick: () => send({ type: 'wash', player: me }) }, `Wash (${handPoints(v.hand)} pts)`)
          : '',
      ),
    );
  }

  if (v.phase === 'partner' && v.declarer === me) {
    panel.hidden = false;
    const allowed = new Set(callableCards(v));
    const tabs = el(
      'div',
      { class: 'suit-tabs', role: 'tablist' },
      ['S', 'H', 'D', 'C'].map((s) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(ui.partnerSuit === s),
            class: `suit-tab ${s === 'H' || s === 'D' ? 'red' : ''}`,
            onclick: () => {
              ui.partnerSuit = s;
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
        const c = r + ui.partnerSuit;
        return cardEl(c, { small: true, disabled: !allowed.has(c), onclick: () => send({ type: 'callPartner', player: me, card: c }) });
      }),
    );
    panel.append(el('h3', {}, 'Call your partner card'), tabs, cards);
  }
}

function renderStatus(v) {
  let text = '';
  const me = ui.me;
  if (!v) {
    text = me === null ? 'Pick an empty seat to play, or just watch.' : 'Waiting for someone to deal.';
  } else if (v.phase === 'bidding') {
    text = v.turn === me ? 'Your turn to bid.' : `${nameOf(v.turn)} is bidding…`;
    if (v.highBid) text = `High bid: ${v.highBid.replace('NT', ' NT')} by ${nameOf(v.declarer)}. ${text}`;
  } else if (v.phase === 'partner') {
    text = v.declarer === me ? 'You won the auction.' : `${nameOf(v.declarer)} is choosing a partner card…`;
  } else if (v.phase === 'play') {
    if (ui.showLastTrick && v.trick.length === 0) text = `${nameOf(v.tricks[v.tricks.length - 1].winner)} won the trick.`;
    else text = v.turn === me ? 'Your turn — pick a card.' : `${nameOf(v.turn)} to play…`;
  } else if (v.phase === 'done') {
    text = 'Hand over.';
  }
  if (ui.mode === 'online' && me === null && v) text = `Watching. ${text}`;
  $('#status').replaceChildren(ui.message ? el('div', { class: 'message' }, ui.message) : '', el('div', {}, text));
}

function infoRow(label, ...value) {
  return el('div', { class: 'info-row' }, el('span', {}, label), el('strong', {}, ...value));
}

function renderInfo(v) {
  const rows = [];
  if (v?.contract) {
    rows.push(infoRow('Contract', bidLabel(v.contract.bid), ' · ', nameOf(v.declarer)));
    rows.push(infoRow('Trumps', v.trump ? SUIT_SYMBOL[v.trump] : 'None'));
  }
  if (v?.partnerCard) rows.push(infoRow('Partner card', cardLabel(v.partnerCard), ` (${v.partner === null ? 'secret' : nameOf(v.partner)})`));
  if (v?.phase === 'play' && v.trump && v.config.trumpMustBeBroken) rows.push(infoRow('Trumps broken', v.trumpBroken ? 'Yes' : 'No'));
  if (v?.contract && (v.phase === 'play' || v.phase === 'done')) rows.push(infoRow('Declarer side needs', plural(6 + v.contract.level, 'trick')));
  if (v?.phase === 'bidding' && v.auction.length) {
    rows.push(
      el('div', { class: 'auction' }, el('span', {}, 'Auction'), el('ol', {}, v.auction.map((a) => el('li', {}, `${nameOf(a.player)}: `, bidLabel(a.bid))))),
    );
  }
  rows.push(infoRow(`Hands won (${ui.handsPlayed} played)`, [0, 1, 2, 3].map((i) => `${nameOf(i)} ${ui.tally[i]}`).join(' · ')));
  if (ui.mode === 'online' && ui.spectators) rows.push(infoRow('Watching', String(ui.spectators)));
  $('#info').replaceChildren(...rows);
}

function showResult() {
  const v = ui.view;
  if (!v || v.phase !== 'done') return;
  const r = v.result;
  const youWon = ui.me !== null && r.winners.includes(ui.me);
  const side = r.declarerSide.map(nameOf).join(' + ');
  const title = ui.me === null ? `Contract ${r.made ? 'made' : 'defeated'}` : youWon ? 'You win this hand' : 'You lose this hand';
  $('#result-body').replaceChildren(
    el('h2', {}, title),
    el('p', {}, `${side} bid `, bidLabel(r.bid), ` and needed ${r.needed} tricks. They took ${r.declarerTricks}: contract ${r.made ? 'made' : 'defeated'}.`),
    el('p', { class: 'muted' }, `Partner card was ${cardLabel(v.partnerCard)} (${nameOf(v.partner)}).`),
  );
  $('#btn-next').hidden = ui.mode === 'online' && ui.me === null;
  if (!$('#result-dialog').open) $('#result-dialog').showModal();
}

// ---------- wiring ----------

$('#btn-new').addEventListener('click', startLocalHand);
$('#btn-next').addEventListener('click', () => {
  if (ui.mode === 'local') setTimeout(startLocalHand, 0);
  else online.send({ t: 'start', config: readConfig() });
});
$('#btn-settings').addEventListener('click', (e) => {
  const s = $('#settings');
  s.hidden = !s.hidden;
  e.currentTarget.setAttribute('aria-expanded', String(!s.hidden));
});

function openOnlineDialog(code = '') {
  $('#online-name').value = store.get('fb-name') || '';
  $('#online-code').value = code;
  $('#online-error').textContent = '';
  $('#online-dialog').showModal();
}
$('#btn-online').addEventListener('click', () => openOnlineDialog());

$('#online-form').addEventListener('submit', async (e) => {
  const choice = e.submitter?.value;
  if (choice === 'cancel') return;
  e.preventDefault();
  const name = $('#online-name').value.trim().slice(0, 20);
  if (!name) return ($('#online-error').textContent = 'Please enter a name.');
  store.set('fb-name', name);
  const err = (msg) => ($('#online-error').textContent = msg);
  try {
    if (choice === 'create') {
      const res = await fetch(`${apiBase()}/api/rooms`, { method: 'POST' });
      if (!res.ok) return err(`Could not create a room (${res.status}).`);
      const { code } = await res.json();
      $('#online-dialog').close();
      joinRoom(code, name);
    } else {
      const code = $('#online-code').value.trim().toUpperCase();
      if (!CODE_RE.test(code)) return err('Room codes are 5 letters/numbers.');
      const exists = await online.roomExists(code);
      if (exists === false) return err('No room with that code.');
      if (exists === null) return err('Could not reach the room server.');
      $('#online-dialog').close();
      joinRoom(code, name);
    }
  } catch {
    err('Could not reach the room server.');
  }
});

$('#btn-copy').addEventListener('click', async () => {
  const url = new URL(location.href);
  url.search = `?room=${online.code}`;
  try {
    await navigator.clipboard.writeText(url.toString());
    setConn('Invite link copied.');
  } catch {
    prompt('Copy this invite link:', url.toString());
  }
});
$('#btn-stand').addEventListener('click', () => online.send({ t: 'stand' }));
$('#btn-leave').addEventListener('click', leaveRoom);

// Start: join a room from the URL, or play locally.
const roomParam = (new URL(location.href).searchParams.get('room') || '').toUpperCase();
startLocalHand();
if (CODE_RE.test(roomParam)) {
  const name = store.get('fb-name');
  if (name) joinRoom(roomParam, name);
  else openOnlineDialog(roomParam);
}
