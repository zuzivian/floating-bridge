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
  legalPlays, trickWinnerIndex,
  legalBids,
  canWash,
  callableCards,
  ALL_BIDS,
  RulesError,
  DEFAULT_CONFIG,
} from '../engine/rules.js';
import { botAction } from '../engine/bots.js';
import { needsHandoff, nextViewer, humanSeats } from '../engine/hotseat.js';
import { SUIT_SYMBOL, rankOf, suitOf, cardLabel, cardName, bidName, strainName, handPoints, RANKS } from '../engine/cards.js';
import { contractProgress, statusItems, seatRole, handRecap, othersRatingChanges, bidLevels, sideLabel } from '../engine/summary.js';
import { newMatch, recordHand, matchOver, matchWinners, standings, cleanMatchLength } from '../engine/match.js';
import { tidyName, isBlockedName, FALLBACK_NAME } from '../engine/names.js';
import { PROVISIONAL_GAMES, WEEKLY_MIN_HANDS } from '../engine/rating.js';
import { matchWindow } from '../engine/matchmaking.js';
import { TURN_SECS_DEFAULT } from '../engine/table.js';
import { REACTIONS, REACTION_SHOW_MS } from '../engine/reactions.js';
import { coach, pointsByCard, GUIDED } from './coach.js';
import { lessonCue, longestSuit, lockedCards, answerOf } from './cue.js';
import { picture, mark, progressMarks } from './pictures.js';
import { LESSONS, LESSONS_KEY, lessonState, lessonLabel, quizView, COURSE } from './lessons.js';
import { PRACTICE_KEY, READY_SEEN_KEY, practiceState, practiceLabel, readyLines } from './practice.js';

import { shouldAutoSit, chooseSeat, afterSeatTaken, isFree, joinedText, LOST_SEAT_TEXT } from './autosit.js';
import { HISTORY_KEY, readHistory, addHand, summarize, sparkline, whyText, notRatedText, stats, countText, roleIn, botPlayedFor } from './profile.js';
import { ROOM_SERVER_URL } from './config.js';
import * as start from './start.js';
import { shouldShowInstallHint, shouldKeepAwake, watchForUpdate } from './install.js';

const BOT_DELAY = 650;
const TRICK_PAUSE = 1300;
const OLD_SERVER_SECS = 45; // a room server that doesn't say its time per move gives this
const WARN_MS = 5000; // the clock's last seconds: a clear warning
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
const updates = { ready: false, announced: false }; // a new version has taken over since this page loaded
const wake = { lock: null, pending: false }; // screen wake lock, held while a hand is in play

const COMPASS = ['South', 'West', 'North', 'East'];
// While the device is being handed over, nobody's hand is shown but the table keeps its orientation.
const baseSeat = () => ui.me ?? ui.anchor ?? 0;
const hotSeat = () => ui.mode === 'local' && local.humans.length > 1;
const seatAtPos = (pos) => (baseSeat() + pos) % 4;

// Names this device has chosen not to see (Menu → Hide name). Kept on this device only: the
// other player isn't told, and their name still reaches everyone else.
const HIDDEN_KEY = 'fb-hidden-names';
const HIDDEN_MAX = 100;
const hiddenNames = new Set(
  (() => {
    try {
      const a = JSON.parse(store.get(HIDDEN_KEY) || '[]');
      return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(-HIDDEN_MAX) : [];
    } catch {
      return [];
    }
  })(),
);
function setNameHidden(name, hide) {
  if (hide) hiddenNames.add(name);
  else hiddenNames.delete(name);
  store.set(HIDDEN_KEY, JSON.stringify([...hiddenNames].slice(-HIDDEN_MAX)));
}
const canHide = (r) => r?.human && r.name && r.name !== FALLBACK_NAME;

// This device's anonymous player ID: random, made once, sent only to the room server (never shown or
// shared). Whoever holds it owns the rating, so it isn't in the invite link or anywhere else.
function playerId() {
  let id = store.get('fb-player-id');
  if (!/^[0-9a-f]{32}$/.test(id || '')) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
    store.set('fb-player-id', id);
  }
  return id;
}

/** "1234", or "1200?" while provisional. */
function ratingText(r) {
  return r ? `${r.rating}${r.games < PROVISIONAL_GAMES ? '?' : ''}` : '';
}

function nameOf(seat) {
  if (ui.mode === 'local') return hotSeat() ? COMPASS[seat] : LOCAL_NAMES[seat];
  if (seat === ui.me) return 'You';
  const r = ui.roster?.[seat];
  if (!r || !r.human) return `Bot ${seat + 1}`;
  const name = hiddenNames.has(r.name) ? COMPASS[(seat - baseSeat() + 4) % 4] : r.name;
  return r.bot ? `${name} (bot)` : name;
}

function send(action) {
  dismissGuideOffer(); // playing a move of your own is choosing to just play
  if (ui.quiz) return answerQuiz(action);
  if (ui.mode === 'local') {
    local.acted = true; // a hand worth keeping (see saveLocal)
    return localAct(action);
  }
  // One move at a time: on a slow connection a second, impatient tap could otherwise land as the lead to
  // the next trick. If no answer comes at all, the socket may be dead: check it.
  if (online.sending) return;
  if (online.ws?.readyState === WebSocket.OPEN) {
    const sending = { events: ui.view?.events.length ?? 0, slow: false };
    online.sending = sending;
    setTimeout(() => {
      if (online.sending !== sending) return;
      sending.slow = true;
      render();
    }, 800);
    setTimeout(() => online.sending === sending && checkConnection(), 4000);
  }
  online.send({ t: 'action', action });
  render();
}

/** Called whenever a new view arrives, in either mode. */
function setView(view) {
  const prev = ui.view;
  ui.view = view;
  ui.hint = null;
  ui.selected = null;
  ui.allBids = false;
  // Calling a partner starts at the trump suit: that's where the card to call usually is.
  if (view?.phase === 'partner' && prev?.phase !== 'partner') ui.partnerSuit = view.trump || 'S';
  if (view && prev && view.tricks && prev.tricks && view.tricks.length > prev.tricks.length && view.trick.length === 0) {
    ui.showLastTrick = true;
    clearTimeout(lastTrickTimer);
    lastTrickTimer = setTimeout(() => {
      ui.showLastTrick = false;
      render();
    }, TRICK_PAUSE);
  }
  if (!view || view.phase !== 'done') {
    const card = $('#result-dialog');
    // Someone else dealt while you're reading the card: it stays until you close it, or you're needed.
    const needed = isMyTurn(view) || (view && ui.me !== null && canWash(view, ui.me));
    if (card.open && ui.mode === 'online' && view && !needed) $('#btn-next').textContent = 'Back to the table';
    else if (card.open) card.close();
  }
  if (ui.mode === 'online' && isMyTurn(view) && !isMyTurn(prev)) turnCue();
}

const isMyTurn = (v) => !!v && ui.me !== null && v.turn === ui.me && ['bidding', 'partner', 'play'].includes(v.phase);

// "Your turn" cue for online play while the game is on screen (notifications cover the rest):
// a short two-note chime and, where the phone supports it, a tap of vibration. Browsers only let
// a page make sound after the person has touched it, so the audio is unlocked on the first tap.
const cue = { ctx: null };
function unlockAudio() {
  try {
    // "ambient" audio obeys the phone's silent switch and mixes with other sound (Safari 16.4+;
    // older iOS treats Web Audio as ambient already). Pages can't read the silent switch, so this
    // is how the chime respects it.
    if (navigator.audioSession) navigator.audioSession.type = 'ambient';
    cue.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (cue.ctx.state === 'suspended') cue.ctx.resume();
  } catch {
    /* no audio: the cue is just skipped */
  }
}
addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
addEventListener('keydown', unlockAudio, { capture: true });
function turnCue() {
  if (!prefs.turnCue || document.hidden) return;
  // Before the first tap browsers refuse both (and Chrome logs an error for vibrate), so skip them.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  // Vibration counts as motion: skip it for people who ask for reduced motion. Only Android has
  // the API (iOS Safari has no navigator.vibrate), hence the optional call.
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.(40);
  const ctx = cue.ctx;
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  for (const [i, freq] of [660, 880].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t + i * 0.12);
    gain.gain.exponentialRampToValueAtTime(0.12, t + i * 0.12 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.12 + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t + i * 0.12);
    osc.stop(t + i * 0.12 + 0.2);
  }
  cue.played = (cue.played || 0) + 1; // for the browser checks
}

/** The last five seconds of your own clock: three short low beeps (and a buzz), if turn cues are on. */
function warnCue() {
  if (!prefs.turnCue || document.hidden) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.([60, 60, 60]);
  cue.warned = (cue.warned || 0) + 1;
  const ctx = cue.ctx;
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  for (let i = 0; i < 3; i++) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 440;
    gain.gain.setValueAtTime(0.0001, t + i * 0.16);
    gain.gain.exponentialRampToValueAtTime(0.14, t + i * 0.16 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.1);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t + i * 0.16);
    osc.stop(t + i * 0.16 + 0.12);
  }
}

// ---------- local mode ----------

const local = { state: null, dealer: 3, timer: null, humans: [0], handoffTimer: null };

function readConfig() {
  return {
    washRule: $('#opt-wash').value,
    trumpMustBeBroken: $('#opt-trump').checked,
    allowCallOwnCard: $('#opt-self').checked,
    washThreshold: Number($('#opt-threshold').value),
    noTrumpLeader: $('#opt-ntlead').value,
    revealWhenDefendersNeedOne: $('#opt-reveal').checked,
    scoring: $('#opt-scoring').value,
    matchLength: cleanMatchLength($('#opt-match').value),
    turnSecs: Number($('#opt-turn').value),
  };
}

// The rules form shows this table's own rules while you're in a room, and goes back to yours when you
// leave. Dealing sends them only if you changed them here (or made the room): otherwise whoever tapped
// "Next hand" quietly put their own device's rules on everyone, in the middle of a match.
const RULE_FIELDS = { washRule: '#opt-wash', washThreshold: '#opt-threshold', trumpMustBeBroken: '#opt-trump', noTrumpLeader: '#opt-ntlead', revealWhenDefendersNeedOne: '#opt-reveal', scoring: '#opt-scoring', matchLength: '#opt-match', turnSecs: '#opt-turn', allowCallOwnCard: '#opt-self' };
const roomRules = { mine: null, changed: false, handNo: 0 };
function writeConfig(cfg) {
  for (const [k, sel] of Object.entries(RULE_FIELDS)) {
    if (cfg[k] === undefined) continue;
    if ($(sel).type === 'checkbox') $(sel).checked = cfg[k];
    else $(sel).value = String(cfg[k]);
  }
}
for (const sel of Object.values(RULE_FIELDS)) $(sel).addEventListener('change', () => (roomRules.changed = true));
function syncRoomRules(m) {
  if (m.handNo !== roomRules.handNo) roomRules.changed = false; // dealt: the changes went in, or someone else dealt first
  roomRules.handNo = m.handNo;
  if (!roomRules.changed) writeConfig({ ...m.config, turnSecs: m.table?.turnSecs ?? m.config?.turnSecs ?? OLD_SERVER_SECS, matchLength: m.match?.length });
}
/** Deal the next hand in a room. */
const dealOnline = () => online.send({ t: 'start', ...(roomRules.changed ? { config: readConfig() } : {}) });

/** Local play: start a new match on the first hand, or once the last one finished. */
function ensureLocalMatch() {
  if (!local.match || matchOver(local.match)) local.match = newMatch(readConfig().matchLength);
  syncMatch(local.match);
}

/** The match as the UI shows it, from local play or from the room server. */
function syncMatch(m) {
  ui.match = { length: m.length, hands: m.hands, tally: [...m.tally], over: m.over ?? matchOver(m), winners: m.winners ?? matchWinners(m), history: m.history || [] };
  ui.tally = ui.match.tally;
  ui.handsPlayed = ui.match.hands;
}

function startLocalHand(opts = {}) {
  clearTimeout(local.timer);
  ensureLocalMatch();
  local.dealer = opts.dealer ?? (local.dealer + 1) % 4;
  const seedText = $('#opt-seed').value.trim();
  const seed = opts.seed ?? (seedText || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const { matchLength, ...rules } = readConfig(); // the match length is a table setting, not a rule
  // The guided hand is dealt under the standard rules, so its teaching moments come up as planned.
  local.state = newGame({ seed, dealer: local.dealer, config: opts.rules ?? rules });
  local.humans = opts.humans ?? humanSeats($('#opt-humans').value);
  local.acted = false;
  ui.showLastTrick = false;
  ui.message = '';
  ui.view = null;
  ui.quiz = null;
  if (hotSeat()) {
    // Hand the device to whoever acts first (or the first human, if a bot opens the bidding).
    ui.me = null;
    ui.anchor = 0;
    const first = nextViewer(local.state, local.humans, local.humans[0]);
    beginHandoff(first, 0);
  } else {
    hideHandoff();
    ui.me = 0;
    setView(playerView(local.state, 0));
  }
  render();
  scheduleLocal();
}

// ---------- a bot hand in progress is kept, so the start screen can offer it again ----------

/** Worth keeping: you've made a move in this hand, or the match is under way. Lessons aren't kept. */
const handInProgress = () => !ui.guided && !!local.state && (local.acted || (local.match?.hands ?? 0) > 0) && !local.match?.over && !matchOver(local.match ?? newMatch(0));

function saveLocal() {
  if (ui.mode !== 'local' || !handInProgress()) return;
  store.set(start.HAND_KEY, JSON.stringify({ state: local.state, match: local.match, dealer: local.dealer, humans: local.humans }));
}

/** "Continue": the hand still in this page, or the one saved on this device. */
function continueLocal() {
  const saved = handInProgress() || ui.guided ? null : start.savedHand();
  if (saved) {
    local.match = saved.match;
    syncMatch(local.match);
    local.state = saved.state;
    local.dealer = saved.dealer;
    local.humans = saved.humans;
    local.acted = true;
    ui.view = null;
    if (hotSeat()) {
      ui.me = null;
      ui.anchor = 0;
      beginHandoff(nextViewer(local.state, local.humans, local.humans[0]), 0);
    } else {
      ui.me = 0;
      setView(playerView(local.state, 0));
    }
  }
  start.close();
  // Left on a finished hand: the match carries on with the next one.
  if (local.state.phase === 'done' && !ui.guided) return startLocalHand();
  render();
  scheduleLocal();
}

// ---------- hot-seat: pass the device between people ----------

/** While the hand-over screen is up, nothing behind it can be focused or read. */
function setBackgroundInert(on) {
  for (const n of document.body.children) if (n.id !== 'handoff' && n.id !== 'announcer') n.inert = on;
}

function hideHandoff() {
  clearTimeout(local.handoffTimer);
  ui.handoffTo = null;
  $('#handoff').hidden = true;
  setBackgroundInert(false);
}

/** Hide every hand now; after `delay` ms (to let a finished trick be seen) ask for the device to be passed. */
function beginHandoff(seat, delay) {
  clearTimeout(local.handoffTimer);
  ui.anchor = ui.me ?? ui.anchor ?? seat;
  ui.me = null;
  ui.handoffTo = seat;
  setView(playerView(local.state, null));
  local.handoffTimer = setTimeout(() => {
    $('#handoff-title').textContent = `Pass the device to ${COMPASS[seat]}`;
    $('#handoff-msg').textContent = `Everyone else, look away. ${COMPASS[seat]}: your cards stay hidden until you tap below.`;
    $('#btn-handoff').textContent = `I'm ${COMPASS[seat]}: show my cards`;
    $('#handoff').hidden = false;
    setBackgroundInert(true);
    $('#btn-handoff').focus();
    announce(`Pass the device to ${COMPASS[seat]}.`);
  }, delay);
}

function takeSeat() {
  const seat = ui.handoffTo;
  if (seat === null || seat === undefined) return;
  hideHandoff();
  ui.me = seat;
  ui.view = null; // a different player's view: don't treat it as a continuation
  setView(playerView(local.state, seat));
  render();
  announce(`${COMPASS[seat]}, it's your turn. Your cards are showing.`);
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
    announce(e.message);
  }
  const trickEnded = local.state.tricks.length > before.tricks.length;
  if (!hotSeat()) setView(playerView(local.state, 0));
  else if (local.state.phase === 'done') setView(playerView(local.state, null));
  else if (needsHandoff(local.state, local.humans, ui.me)) beginHandoff(nextViewer(local.state, local.humans, ui.me), trickEnded ? TRICK_PAUSE : 0);
  else if (ui.me !== null) setView(playerView(local.state, ui.me));
  if (local.state.phase === 'done' && before.phase !== 'done') {
    // A lesson is practice: it doesn't count towards the match being played at this table.
    if (!ui.guided) {
      local.match = recordHand(local.match, local.state);
      syncMatch(local.match);
    }
    setTimeout(showResult, TRICK_PAUSE);
    if (ui.match?.over && !ui.guided) start.clearHand(); // the match is finished: nothing to continue
  }
  saveLocal();
  render();
  scheduleLocal();
}

function scheduleLocal() {
  clearTimeout(local.timer);
  const s = local.state;
  if (ui.mode !== 'local' || s.phase === 'done') return;
  // Someone choosing where to start: the bots wait until they have (or make a move).
  if (!$('#guide-offer').hidden) return;
  const trickJustEnded = s.trick.length === 0 && s.tricks.length > 0 && ui.showLastTrick;
  const delay = trickJustEnded ? TRICK_PAUSE : BOT_DELAY;
  for (const p of [0, 1, 2, 3]) {
    if (local.humans.includes(p)) continue;
    const a = botAction(playerView(s, p));
    if (a && (a.type === 'wash' || p === s.turn || (s.phase === 'partner' && p === s.declarer))) {
      local.timer = setTimeout(() => localAct(a), delay);
      return;
    }
  }
}

// ---------- online mode ----------

const apiBase = () => (ROOM_SERVER_URL || location.origin).replace(/\/$/, '');

// ---------- "your turn" notifications (Web Push) ----------
// Opt-in per device from the menu, for online rooms. The browser subscription is sent to the room
// for this seat only; the server sends a nudge when it's your turn and the game isn't on screen.
// iPhone and iPad support it only in the installed (home-screen) app, where PushManager exists.
const notify = {
  supported: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  key: undefined, // undefined: not fetched yet; null: the server has no keys (push off)
  resent: false,
  wanted: () => store.get('fb-push') === '1',

  async fetchKey() {
    if (!this.supported || this.key !== undefined) return;
    try {
      const res = await fetch(`${apiBase()}/api/push/key`);
      this.key = res.ok ? (await res.json()).key || null : null;
    } catch {
      return; // offline: try again on the next join
    }
    render();
  },

  async subscription(create) {
    const reg = await navigator.serviceWorker.ready;
    const have = await reg.pushManager.getSubscription();
    if (have || !create) return have;
    const raw = atob(this.key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (this.key.length % 4)) % 4));
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
  },

  /** Menu tap: turn notifications on or off for this seat. */
  async toggle() {
    if (ui.pushOn) {
      store.set('fb-push', '0');
      online.send({ t: 'push', sub: null });
      return;
    }
    // Ask first, straight from the tap: browsers only show the prompt in response to a gesture.
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      ui.message = perm === 'denied' ? 'Notifications are blocked for this site. You can allow them in your browser or system settings.' : 'Notifications were not turned on.';
      return render();
    }
    try {
      const sub = await this.subscription(true);
      store.set('fb-push', '1');
      online.send({ t: 'push', sub: sub.toJSON() });
    } catch {
      ui.message = 'Could not turn on notifications on this device.';
      render();
    }
  },

  /** Joining (or rejoining) a room: if this device wants notifications, hand the seat its subscription. */
  async resend() {
    // An existing subscription means permission was given; no need to read Notification.permission.
    if (this.resent || !this.supported || !this.wanted()) return;
    this.resent = true;
    try {
      const sub = await this.subscription(false);
      if (sub) online.send({ t: 'push', sub: sub.toJSON() });
    } catch {
      /* the menu still offers it */
    }
  },
};
document.addEventListener('visibilitychange', () => {
  if (ui.mode === 'online' && online.ws?.readyState === WebSocket.OPEN) online.ws.send(JSON.stringify({ t: 'visible', visible: !document.hidden }));
});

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

  /** true / false, null if the server can't be reached, or { limited: message } if rate-limited. */
  async roomExists(code) {
    try {
      const res = await fetch(`${apiBase()}/api/rooms/${code}`);
      if (res.status === 429) return { limited: (await res.json().catch(() => ({}))).error || 'Too many attempts. Try again later.' };
      return res.status === 200;
    } catch {
      return null; // unknown (network)
    }
  },

  connect() {
    clearTimeout(this.timer);
    const url = `${apiBase().replace(/^http/, 'ws')}/api/rooms/${this.code}/ws`;
    const ws = new WebSocket(url);
    // One socket at a time. A second one left open kept this seat looking present after Leave, and fed
    // the old room's state into the new one.
    const old = this.ws;
    this.ws = ws;
    this.sending = null;
    if (old && old.readyState <= WebSocket.OPEN) old.close();
    ws.onopen = () => {
      if (this.ws !== ws) return ws.close();
      this.retry = 0;
      ws.send(JSON.stringify({ t: 'hello', name: this.name, pid: playerId(), token: store.get(`fb-token-${this.code}`) || undefined }));
      ws.send(JSON.stringify({ t: 'visible', visible: !document.hidden }));
      notify.resent = false;
      setConn('', { lost: false });
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.lastMessageAt = Date.now();
      this.onMessage(JSON.parse(e.data));
    };
    ws.onclose = async () => {
      if (this.ws !== ws || this.leaving) return;
      this.sending = null; // whatever was on its way may be lost: the next state says where the hand is
      if (!navigator.onLine) {
        // Wait for the browser's "online" event instead of retrying into nothing.
        setConn("You're offline. We'll reconnect when you're back.", { lost: true });
        return;
      }
      setConn(`Connection lost: reconnecting… Your seat is kept for ${seatKeptFor()}.`, { lost: true });
      if (this.retry >= 3 && (await this.roomExists(this.code)) === false) {
        setConn('This room no longer exists.', { lost: true });
        return;
      }
      if (this.ws !== ws || this.leaving) return; // left while we were asking
      const wait = Math.min(8000, 500 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), wait);
    };
  },

  onMessage(m) {
    if (m.t === 'pong') {
      // Only a pong proves the socket is alive now: frames the server sent before the link died can
      // still arrive late (a frozen page, or the OS's buffer, delivers them on resume) and must not
      // count. See checkConnection.
      this.lastPongAt = Date.now();
      // The server answers in order, so whatever it had to say about our last move has come already.
      if (this.sending?.slow) {
        this.sending = null;
        render();
      }
      if (ui.connLost) setConn('', { lost: false });
      return;
    }
    if (m.t === 'welcome') {
      store.set(`fb-token-${this.code}`, m.token);
      start.rememberRoom(this.code);
      this.lastSeq = -1;
      // Our seat went to someone else while we were away: say so until we sit again.
      // Don't quietly seat them elsewhere either: let them read that, and choose.
      if (m.lostSeat) {
        online.lostSeat = true;
        online.autoSitDone = true;
      }
      return;
    }
    if (m.t === 'react') {
      if (start.onReact(m.seat, m.i)) return; // "Wait", in the waiting room
      showReaction(m.seat, m.i);
      return;
    }
    if (m.t === 'error') {
      this.sending = null;
      // Two people tapped "Next hand" (or the last yes to a rematch) together: the hand is on, all is well.
      if (['A hand is in progress', 'The match is not over'].includes(m.message)) return;
      // Two friends grabbed the same seat at once: quietly try the next free one (a few times at most).
      if (m.message === 'Seat taken' && online.autoSitTries) {
        if (afterSeatTaken(online.autoSitTries) === 'retry') {
          // Try the next free seat now, from the last state: it already shows the seat gone. Waiting for
          // another state could mean waiting for good, since nothing else need happen in the room.
          online.autoSitDone = false;
          autoSit(online.lastState);
          return;
        }
        online.autoSitGaveUp = true; // third refusal: stop, and say so where it stays visible
      }
      ui.message = m.message;
      render();
      announce(m.message);
      return;
    }
    if (m.t !== 'state' || m.seq <= this.lastSeq) return;
    this.lastSeq = m.seq;
    this.lastState = m;
    if (this.sending && (m.view?.turn !== m.you || m.view.events.length > this.sending.events)) this.sending = null;
    const wasDone = ui.view?.phase === 'done';
    ui.me = m.you;
    ui.roster = m.roster;
    // The server says how long until a bot plays for each dropped seat; count down from now.
    ui.awayUntil = m.roster.map((r) => (r.botInMs == null ? null : Date.now() + r.botInMs));
    if (m.you !== null) {
      online.autoSitTries = 0; // seated: any later auto-sit starts its count afresh
      online.lostSeat = false;
    }
    ui.joined = m.joined ?? null;
    // The turn clock (everyone sees it) and which moves the bot made for someone this hand.
    ui.clock = m.clock ? { seat: m.clock.seat, at: Date.now() + m.clock.inMs, secs: m.clock.secs } : null;
    ui.botMoves = m.botMoves ?? null;
    const rematchWas = ui.rematch;
    ui.rematch = m.rematch ?? null; // { in: [seats], of: [seats] } once a match has ended
    if (ui.rematch && ui.rematch.of.length > 1 && ui.rematch.in.length === ui.rematch.of.length - 1 && rematchWas?.in.length !== ui.rematch.in.length && !ui.rematch.in.includes(m.you) && m.you !== null)
      announce('Everyone else is in for a rematch.');
    ui.table = m.table ?? null;
    ui.autoDealAt = m.table?.autoDealInMs == null ? null : Date.now() + m.table.autoDealInMs;
    ui.lookingSince = m.table?.lookingForMs == null ? null : Date.now() - m.table.lookingForMs;
    autoSit(m);
    ui.pushOn = !!m.pushOn;
    if (m.you !== null && !m.pushOn) notify.resend();
    const ratingArrived = !!m.ratingChange && !ui.ratingChange;
    ui.ratingChange = m.ratingChange ?? null;
    ui.ratingWhy = m.ratingWhy ?? null;
    ui.rated = m.rated ?? null;
    ui.notRated = m.notRated ?? null;
    // A held change (farming guard) counted no game on the server, so it isn't a rated hand here either.
    if (m.ratingChange && m.you !== null && m.ratingChange[m.you] != null && !m.ratingWhy?.held?.[m.you]) recordRatedHand(m);
    if (m.match) syncMatch({ ...m.match, tally: m.tally });
    else {
      ui.match = null;
      ui.tally = m.tally;
      ui.handsPlayed = m.handNo;
    }
    ui.spectators = m.spectators;
    ui.config = m.config;
    syncRoomRules(m);
    ui.message = '';
    setView(m.view);
    start.onState(m);
    if (m.view?.phase === 'done' && !wasDone) setTimeout(showResult, TRICK_PAUSE);
    else if (ratingArrived && $('#result-dialog').open) showResult(); // ratings can land just after the card opens
    render();
  },
};

function setConn(text, { lost = ui.connLost } = {}) {
  $('#conn-status').textContent = text;
  // While the room connection is down the table can't act: say so over it, and hold input.
  ui.connLost = lost;
  document.body.classList.toggle('conn-lost', lost && ui.mode === 'online');
  const banner = $('#conn-banner');
  banner.hidden = !(lost && ui.mode === 'online');
  $('#conn-banner-text').textContent = text;
  $('#conn-banner-retry').hidden = !(online.retry >= 2 && navigator.onLine);
}

// Phones freeze a page in the background; its socket can look open when it is long dead. When the
// page comes back, check: reconnect at once if it's closed, or ping and reconnect if no answer.
const heartbeat = { timer: null };
function checkConnection() {
  if (ui.mode !== 'online' || online.leaving) return;
  const ws = online.ws;
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    online.retry = 0;
    setConn('Reconnecting…', { lost: true });
    online.connect();
    return;
  }
  if (ws.readyState !== WebSocket.OPEN) return;
  const asked = Date.now();
  ws.send(JSON.stringify({ t: 'ping' }));
  clearTimeout(heartbeat.timer);
  heartbeat.timer = setTimeout(() => {
    if (online.ws === ws && !(online.lastPongAt >= asked)) ws.close(); // no pong to this ping: dead; onclose reconnects
  }, 4000);
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkConnection());
addEventListener('pageshow', (e) => e.persisted && checkConnection());

async function joinRoom(code, name, { created = false } = {}) {
  if (ui.mode === 'online') leaveSocket(); // from one room to another
  else roomRules.mine = readConfig();
  roomRules.changed = created; // the room you make starts with the rules you'd set
  roomRules.handNo = 0;
  clearTimeout(local.timer);
  hideHandoff();
  ui.guided = null; // leaving a lesson for a room: its result card and progress stay behind
  ui.quiz = null;
  ui.anchor = null;
  online.code = code;
  online.name = name;
  online.autoSitDone = false;
  online.autoSitTries = 0; // a fresh join gets its own few tries at a free seat
  online.autoSitGaveUp = false;
  online.lostSeat = false;
  ui.joined = null;
  ui.reactions = [null, null, null, null];
  ui.reactOpen = false;
  ui.quickNote = ''; // set again just after, when this join came from Find a game
  online.leaving = false;
  online.retry = 0;
  ui.mode = 'online';
  ui.view = null;
  ui.me = null;
  ui.roster = null;
  ui.ratingChange = null;
  ui.ratingWhy = null;
  ui.rated = null;
  ui.notRated = null;
  ui.tally = [0, 0, 0, 0];
  ui.match = null;
  ui.message = '';
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  history.replaceState(null, '', url);
  $('#room-code').textContent = code;
  notify.fetchKey();
  setConn('Connecting…', { lost: false });
  start.close();
  start.newRoom();
  render();
  online.connect();
}

/** Leave the table on purpose: give up the seat, so a bot plays on at once and nobody waits 90 seconds. */
function leaveSocket() {
  online.leaving = true;
  clearTimeout(online.timer);
  if (ui.me !== null && online.ws?.readyState === WebSocket.OPEN) online.ws.send(JSON.stringify({ t: 'stand' }));
  online.ws?.close();
  online.ws = null;
  online.sending = null;
}

function leaveRoom() {
  leaveSocket();
  start.newRoom();
  ui.quickNote = '';
  if (roomRules.mine) writeConfig(roomRules.mine);
  const url = new URL(location.href);
  url.searchParams.delete('room');
  history.replaceState(null, '', url);
  ui.mode = 'local';
  ui.me = 0;
  ui.roster = null;
  ui.ratingChange = null;
  ui.ratingWhy = null;
  ui.rated = null;
  ui.notRated = null;
  ui.tally = [0, 0, 0, 0];
  ui.handsPlayed = 0;
  local.match = null; // back to the table: a fresh local match
  startLocalHand();
}

// ---------- rendering ----------

const isRed = (c) => suitOf(c) === 'H' || suitOf(c) === 'D';
const plural = (n, word, many) => `${n} ${n === 1 ? word : many || `${word}s`}`;

/**
 * A card. Interactive cards are buttons that stay focusable when unplayable (aria-disabled),
 * so keyboard and screen-reader users can still browse them.
 */
function cardEl(card, { onclick, disabled, small, key, label, points } = {}) {
  const r = rankOf(card) === 'T' ? '10' : rankOf(card);
  const s = SUIT_SYMBOL[suitOf(card)];
  const interactive = !!onclick;
  return el(
    interactive ? 'button' : 'div',
    {
      class: `card ${isRed(card) ? 'red' : 'black'} suit-${suitOf(card)}${small ? ' small' : ''}${disabled ? ' unplayable' : ''}${ui.selected === card ? ' selected' : ''}`,
      type: interactive ? 'button' : null,
      role: interactive ? null : 'img',
      'aria-disabled': interactive && disabled ? 'true' : null,
      'aria-label': label || cardName(card) + (interactive && disabled ? ', cannot be played now' : ''),
      'data-key': key || null,
      tabindex: interactive ? '-1' : null,
      onclick: interactive ? () => !disabled && onclick() : null,
    },
    el('span', { class: 'corner', 'aria-hidden': 'true' }, r, el('br'), s),
    el('span', { class: 'pip', 'aria-hidden': 'true' }, s),
    points ? el('span', { class: 'points', 'aria-hidden': 'true' }, `+${points}`) : '',
  );
}

function bidLabel(bid) {
  if (bid === null) return 'Pass';
  const strain = bid.slice(1);
  return el(
    'span',
    { class: `bid strain-${strain} ${strain === 'H' || strain === 'D' ? 'red' : ''}` },
    el('span', { 'aria-hidden': 'true' }, bid[0], SUIT_SYMBOL[strain]),
    el('span', { class: 'sr-only' }, bidName(bid)),
  );
}

// ---------- keyboard: roving focus inside groups, focus kept across re-renders ----------

/** Arrow keys move between [data-key] buttons inside a [data-roving] container. */
document.addEventListener('keydown', (e) => {
  const group = e.target.closest?.('[data-roving]');
  if (!group || !e.target.dataset.key) return;
  const items = [...group.querySelectorAll('[data-key]')];
  const i = items.indexOf(e.target);
  const cols = Number(group.dataset.cols) || items.length;
  const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, Home: -Infinity, End: Infinity };
  if (!(e.key in moves)) return;
  e.preventDefault();
  const j = Math.max(0, Math.min(items.length - 1, i + moves[e.key]));
  focusItem(items, j);
});

function focusItem(items, j) {
  items.forEach((n, k) => n.setAttribute('tabindex', k === j ? '0' : '-1'));
  items[j]?.focus({ preventScroll: false });
}

/** Give each roving group exactly one tab stop: the first enabled item, or the first item. */
function initRoving(group) {
  const items = [...group.querySelectorAll('[data-key]')];
  if (!items.length) return;
  const j = Math.max(0, items.findIndex((n) => n.getAttribute('aria-disabled') !== 'true' && !n.disabled));
  items.forEach((n, k) => n.setAttribute('tabindex', k === j ? '0' : '-1'));
}

function captureFocus() {
  const a = document.activeElement;
  if (!a || !a.dataset?.key) return null;
  const group = a.closest('[data-roving]');
  const items = group ? [...group.querySelectorAll('[data-key]')] : [];
  return { key: a.dataset.key, group: group?.id || null, index: items.indexOf(a) };
}

function restoreFocus(saved) {
  if (!saved) return;
  const same = document.querySelector(`[data-key="${CSS.escape(saved.key)}"]`);
  if (same) return focusAndMark(same);
  // The focused item went away (e.g. the card was played): stay in the same group.
  const group = saved.group && document.getElementById(saved.group);
  const items = group ? [...group.querySelectorAll('[data-key]')] : [];
  if (items.length) focusItem(items, Math.min(saved.index, items.length - 1));
}

function focusAndMark(node) {
  const group = node.closest('[data-roving]');
  if (group) group.querySelectorAll('[data-key]').forEach((n) => n.setAttribute('tabindex', n === node ? '0' : '-1'));
  node.focus({ preventScroll: true });
}

// ---------- screen-reader announcements ----------

let lastEventCount = 0;
let lastAnnouncedTurn = null;

function announce(text) {
  if (!text) return;
  const box = $('#announcer');
  box.textContent = '';
  // A fresh text node after a tick makes screen readers read repeated messages too.
  setTimeout(() => (box.textContent = text), 30);
}

const subject = (seat) => (seat === ui.me ? 'You' : nameOf(seat));
const verb = (seat, you, other) => `${subject(seat)} ${seat === ui.me ? you : other}`;

/** "…, played by the bot (timed out)" for a move the bot made on someone's behalf (server botMoves). */
function botNote(eventIndex) {
  const why = ui.mode === 'online' ? ui.botMoves?.[eventIndex] : null;
  return why === 'timeout' ? 'played by the bot (timed out)' : why === 'bot' ? 'played by the bot (away)' : '';
}
const withBotNote = (text, i) => (text && botNote(i) ? `${text}, ${botNote(i)}` : text);
/** Index of the event for this auction entry (bids and passes since the last reshuffle), or -1. */
function auctionEventIndex(events, k) {
  let start = 0;
  events.forEach((e, i) => {
    if (e.type === 'wash' || e.type === 'passedOut') start = i + 1;
  });
  let n = -1;
  for (let i = start; i < events.length; i++) {
    if (events[i].type === 'bid' || events[i].type === 'pass') n++;
    if (n === k) return i;
  }
  return -1;
}
const playEventIndex = (events, card) => events.findLastIndex((e) => e.type === 'play' && e.card === card);

function describeEvent(e) {
  switch (e.type) {
    case 'bid':
      return verb(e.player, `bid ${bidName(e.bid)}`, `bids ${bidName(e.bid)}`);
    case 'pass':
      return verb(e.player, 'pass', 'passes');
    case 'wash':
      return `${verb(e.player, 'called', 'called')} a wash with ${e.points} points. Cards reshuffled`;
    case 'passedOut':
      return 'Everyone passed. Cards reshuffled';
    case 'auctionWon':
      return `${verb(e.player, 'win', 'wins')} the auction at ${bidName(e.bid)}`;
    case 'partnerCalled':
      return `The partner card is the ${cardName(e.card)}`;
    case 'play':
      return verb(e.player, `play the ${cardName(e.card)}`, `plays the ${cardName(e.card)}`);
    case 'partnerRevealed':
      if (e.forced) {
        return e.player === ui.me
          ? 'The defenders need one more trick, so you are revealed as the partner'
          : `The defenders need one more trick, so ${nameOf(e.player)} is revealed as the partner`;
      }
      return e.player === ui.me ? 'You are revealed as the partner' : `${nameOf(e.player)} is the partner`;
    case 'trickWon':
      return `${verb(e.player, 'win', 'wins')} the trick`;
    case 'handOver':
      return e.made ? 'Hand over: the bid was made' : 'Hand over: the bid failed';
    default:
      return '';
  }
}

function announceNewEvents(view) {
  if (!view || start.isOpen()) {
    lastEventCount = 0;
    return;
  }
  const events = view.events || [];
  if (events.length < lastEventCount) lastEventCount = 0; // new hand
  const from = lastEventCount;
  const fresh = events.slice(from);
  lastEventCount = events.length;
  const parts = fresh.map((e, k) => withBotNote(describeEvent(e), from + k)).filter(Boolean);
  const turnKey = `${view.phase}:${view.turn}:${events.length}`;
  if (view.turn === ui.me && view.phase !== 'done' && lastAnnouncedTurn !== turnKey) {
    lastAnnouncedTurn = turnKey;
    parts.push(
      view.phase === 'bidding' ? 'Your turn to bid' : view.phase === 'partner' ? 'Your turn to call a partner card' : 'Your turn to play',
    );
    // With the coach on, the why comes straight after "Your turn" in the same read-out.
    const tip = coachOn() ? coach(view, ui.me, LOCAL_NAMES)?.text : '';
    if (tip) parts.push(tip.replace(/[.!?]$/, ''));
  }
  if (parts.length) {
    // A lesson starts straight on the table, so what it used to say first is read with its first move.
    const intro = ui.guided?.say ? `${ui.guided.say} ` : '';
    if (ui.guided) ui.guided.say = '';
    announce(intro + parts.join('. ') + '.');
  }
}

function render() {
  const isOnline = ui.mode === 'online';
  if (!isOnline) {
    $('#conn-banner').hidden = true;
    document.body.classList.remove('conn-lost');
  }
  const canNotify = isOnline && ui.me !== null && notify.supported && !!notify.key;
  $('#btn-push').hidden = !canNotify;
  $('#btn-mute-reactions').hidden = !isOnline;
  $('#btn-mute-reactions').textContent = reactionsMuted() ? 'Show reactions' : 'Mute reactions';
  $('#btn-mute-reactions').setAttribute('aria-pressed', String(reactionsMuted()));
  $('#btn-push').textContent = ui.pushOn ? 'Turn notifications off' : 'Notify me on my turn';
  $('#btn-push').setAttribute('aria-pressed', String(!!ui.pushOn));
  $('#online-bar').hidden = !isOnline;
  document.body.classList.toggle('waiting', start.isWaiting());
  $('#btn-home').hidden = isOnline;
  $('#btn-online').hidden = isOnline;
  $('#btn-quickmatch').hidden = isOnline; // leave this table first
  $('#btn-new').hidden = isOnline;
  $('#seed-row').hidden = isOnline;
  $('#btn-stand').hidden = !isOnline || ui.me === null || (ui.view && ui.view.phase !== 'done');
  const watching = isOnline && ui.me === null && !!ui.roster;
  $('#spectator-note').hidden = !watching;
  if (watching) {
    const full = !ui.roster.some(isFree);
    $('#spectator-note').textContent = online.lostSeat
      ? `${LOST_SEAT_TEXT} ${full ? "Every seat is taken just now, so you're watching." : 'Tap Sit here on a free seat to play.'}`
      : full
      ? "All four seats are taken, so you're watching. You'll see every trick but nobody's cards."
      : online.autoSitGaveUp
        ? 'Seat taken: someone else sat down at the same moment. Tap Sit here on a free seat to play.'
        : ui.view && ui.view.phase !== 'done'
        ? "You're watching this hand. Tap Sit here on a free seat to play."
        : "You're watching. Tap Sit here on a free seat to play.";
  }
  const v = ui.view;
  const focus = captureFocus();
  renderSeats(v);
  renderTrick(v);
  renderHand(v);
  renderPanel(v);
  renderStatus(v);
  renderCoach(v);
  renderBoard(v);
  renderLedger(v);
  renderUpdate();
  renderMenuPlayers();
  syncWakeLock();
  document.querySelectorAll('[data-roving]').forEach(initRoving);
  if (ui.hint) keyNode(ui.hint)?.classList.add('hinted');
  renderLessonMarks(v);
  restoreFocus(focus);
  if (!ui.quiz) announceNewEvents(v); // a question is read out as it's asked (startQuiz)
}

const keyNode = (key) => document.querySelector(`[data-key="${CSS.escape(key)}"]`);
const inLesson = () => ui.mode === 'local' && !!ui.guided && !hotSeat();

/** What a lesson marks on the table itself: the move to make, the suit to look at, the locked trumps. */
function renderLessonMarks(v) {
  document.body.classList.toggle('lesson', inLesson());
  if (!inLesson() || !v) return;
  if (ui.quiz) {
    const a = ui.quiz.answer;
    if (!a) return;
    const node = keyNode(a.key);
    node?.classList.add(a.right ? 'right' : 'wrong');
    node?.append(mark(a.right ? 'tick' : 'cross'));
    return;
  }
  if (v.phase === 'bidding' && ui.me !== null) {
    const long = longestSuit(v.hand);
    for (const c of v.hand) if (suitOf(c) === long) keyNode(`hand:${c}`)?.classList.add('lift');
  }
  for (const c of lockedCards(v)) if (v.turn === ui.me && !ui.showLastTrick) keyNode(`hand:${c}`)?.append(mark('lock'));
  const cue = !ui.showLastTrick && ui.guided.cue?.at === v.events.length ? ui.guided.cue : null;
  if (cue) keyNode(cue.glow)?.classList.add('cue-glow');
}

/** Menu entries to hide (or show again) another player's name on this device. */
function renderMenuPlayers() {
  const box = $('#menu-players');
  const items = [];
  if (ui.mode === 'online') {
    for (let p = 0; p < 4; p++) {
      const r = ui.roster?.[p];
      if (p === ui.me || !canHide(r)) continue;
      const hidden = hiddenNames.has(r.name);
      items.push(
        el(
          'button',
          { type: 'button', 'data-key': `hide:${p}`, onclick: () => (setNameHidden(r.name, !hidden), render()) },
          hidden ? `Show ${COMPASS[(p - baseSeat() + 4) % 4]}'s name` : `Hide name “${r.name}”`,
        ),
      );
    }
  } else if (hiddenNames.size) {
    items.push(el('button', { type: 'button', onclick: () => (hiddenNames.forEach((n) => setNameHidden(n, false)), render()) }, `Show ${plural(hiddenNames.size, 'hidden name')} again`));
  }
  box.replaceChildren(...items);
  box.hidden = !items.length;
}

const BOT_GLYPH =
  '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="2.5" y="4.5" width="11" height="9" rx="2.5"/><path d="M8 4.5V2"/><circle cx="8" cy="1.6" r="1"/><circle cx="5.8" cy="9" r="1.1"/><circle cx="10.2" cy="9" r="1.1"/></svg>';

const mmss = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
/** "Away", or "Away · 1:12" (until a bot plays for them) while a dropped player still has their seat. */
function awayText(p) {
  const until = ui.awayUntil?.[p];
  if (until == null) return 'Away';
  const left = until - Date.now();
  return left > 0 ? `Away · ${mmss(left)}` : 'Away · bot';
}
const awayTitle = (p) => (ui.awayUntil?.[p] == null ? 'Disconnected' : 'Disconnected: a bot plays for them when this reaches 0:00');
/** "Dealing in 0:45" on a quick-match table (it deals by itself; anyone can deal sooner). */
function autoDealText() {
  if (ui.autoDealAt == null) return 'Quick match: this table deals by itself a minute after someone sits down.';
  const left = ui.autoDealAt - Date.now();
  return left > 0 ? `Quick match: dealing in ${mmss(left)}, or tap Deal now.` : 'Quick match: dealing…';
}
/**
 * While a quick table has free seats, say who it's looking for and how wide the net is now:
 * "Looking for players near 1450 (±230)… widening", the same window the lobby matches with.
 */
function lookingText() {
  if (ui.lookingSince == null) return '';
  const rated = (ui.roster || []).filter((r) => r.human).map((r) => r.rating?.rating).filter(Number.isFinite);
  const near = rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length) : 1200;
  const w = matchWindow(Date.now() - ui.lookingSince);
  return w === Infinity ? 'Looking for anyone to join: the range is fully open now.' : `Looking for players near ${near} (±${Math.round(w)})… widening.`;
}
/** Milliseconds left on the turn clock, never more than the full time (it waits for a finished trick). */
const clockLeft = () => Math.max(0, Math.min((ui.clock?.at ?? 0) - Date.now(), (ui.clock?.secs ?? 0) * 1000));
/** The turn clock on the active seat: seconds left, red with an emptying ring for the last five. */
function clockEl() {
  const left = clockLeft();
  const urgent = left <= WARN_MS;
  return el(
    'span',
    { class: `turn-clock${urgent ? ' urgent' : ''}`, 'data-clock': '', title: 'Time to move; then the bot moves for them', style: `--left:${Math.min(1, left / WARN_MS).toFixed(3)}` },
    el('span', { class: 'sr-only' }, ', time left '),
    mmss(left),
  );
}
function tickClock() {
  for (const tag of document.querySelectorAll('[data-clock]')) {
    const next = clockEl();
    if (next.textContent !== tag.textContent || next.className !== tag.className) tag.replaceWith(next);
  }
  const mine = ui.mode === 'online' && !!ui.clock && ui.clock.seat === ui.me && ui.view?.phase !== 'done';
  const hurry = mine && clockLeft() <= WARN_MS && clockLeft() > 0;
  document.body.classList.toggle('hurry', hurry);
  // Said (and sounded) once, to the person whose move it is.
  if (hurry && ui.clockWarned !== ui.clock.at) {
    ui.clockWarned = ui.clock.at;
    announce('5 seconds to make your move');
    warnCue();
  }
}
setInterval(tickClock, 250);

// Tick the countdowns once a second, touching only those tags.
setInterval(() => {
  for (const p of document.querySelectorAll('[data-looking]')) p.textContent = lookingText();
  for (const p of document.querySelectorAll('[data-autodeal]')) p.textContent = autoDealText();
  for (const tag of document.querySelectorAll('[data-away]')) tag.textContent = awayText(Number(tag.dataset.away));
}, 1000);

/**
 * Joining a room (by invite link, code or creating it) takes a seat straight away, if one is free and
 * no hand is being played: one tap fewer for every friend. Once per join; standing up stops it, so
 * anyone can still just watch. Seats fill opposite the first person, then beside: friends spread round.
 */
function autoSit(m) {
  const watching = store.get(`fb-watching-${online.code}`) === '1';
  if (!shouldAutoSit({ you: m.you, roster: m.roster, view: m.view, done: online.autoSitDone, watching })) return;
  online.autoSitDone = true;
  // Only an empty seat, never anyone's: with none free we watch (the note in the room bar says why).
  const seat = chooseSeat(m.roster);
  if (seat === undefined) return;
  online.autoSitTries = (online.autoSitTries || 0) + 1;
  online.send({ t: 'sit', seat, name: online.name });
}

/** How long the server keeps your seat if you drop out: longer with notifications on. */
const seatKeptFor = () => (ui.pushOn ? '5 minutes' : '90 seconds');

function isBotSeat(p) {
  return ui.mode === 'local' ? !local.humans.includes(p) : !!ui.roster?.[p]?.bot;
}

// ---------- quick reactions ----------
// A fixed set (engine/reactions.js), between hands only; the server sends { t: 'react', seat, i }.
// Shown for a moment at the sender's seat and read out; Menu → Mute reactions turns them off here,
// and a hidden name's reactions are never shown.

const MUTE_KEY = 'fb-mute-reactions';
const reactionsMuted = () => store.get(MUTE_KEY) === '1';
// Original glyphs, one per reaction, drawn on a 16-unit grid in currentColor.
const REACTION_GLYPHS = [
  '<path d="M8 1.8l1.8 4 4.3.4-3.3 2.9 1 4.2L8 11.1l-3.8 2.2 1-4.2L1.9 6.2l4.3-.4z"/>', // Nice!: a star
  '<path d="M2.5 8.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>', // Well played: a tick
  '<path d="M7 2h2l-.4 7.5h-1.2zM8 11.4a1.3 1.3 0 110 2.6 1.3 1.3 0 010-2.6z"/>', // Oops: a mark
  '<path d="M8 14S1.5 9.8 1.5 5.6A3.2 3.2 0 018 4a3.2 3.2 0 016.5 1.6C14.5 9.8 8 14 8 14z"/>', // Thanks: a heart
  '<path d="M3 10.5c1.5-1.8 3.2-2.7 5-2.7s3.5.9 5 2.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="5" cy="5" r="1.2"/><circle cx="11" cy="5" r="1.2"/>', // Sorry: a frown
  '<circle cx="8" cy="4.6" r="2.6"/><circle cx="8" cy="11.4" r="2.6"/><circle cx="4.6" cy="8" r="2.6"/><circle cx="11.4" cy="8" r="2.6"/>', // Good luck: a four-leaf clover
];
function reactionGlyph(i) {
  const g = el('span', { class: 'react-glyph', 'aria-hidden': 'true' });
  g.innerHTML = `<svg viewBox="0 0 16 16" focusable="false" fill="currentColor">${REACTION_GLYPHS[i]}</svg>`;
  return g;
}

function showReaction(seat, i) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3 || !REACTIONS[i]) return;
  const r = ui.roster?.[seat];
  if (reactionsMuted() || (r?.name && hiddenNames.has(r.name))) return;
  ui.reactions ??= [null, null, null, null];
  const until = Date.now() + REACTION_SHOW_MS;
  ui.reactions[seat] = { i, until };
  announce(`${seat === ui.me ? 'You' : nameOf(seat)}: ${REACTIONS[i]}`);
  setTimeout(() => {
    if (ui.reactions?.[seat]?.until === until) {
      ui.reactions[seat] = null;
      render();
    }
  }, REACTION_SHOW_MS + 20);
  render();
}

/** "React" and the fixed row, for the between-hands panel. */
function reactionsEl() {
  if (reactionsMuted()) return '';
  const open = !!ui.reactOpen;
  return el(
    'div',
    { class: 'reactions' },
    el('button', { type: 'button', class: 'react-toggle', 'data-key': 'react', 'aria-expanded': String(open), onclick: () => ((ui.reactOpen = !open), render()) }, 'React'),
    open
      ? el(
          'div',
          { class: 'react-row', role: 'group', 'aria-label': 'Reactions' },
          REACTIONS.map((label, i) =>
            el('button', { type: 'button', class: 'react-btn', 'data-key': `react:${i}`, onclick: () => ((ui.reactOpen = false), online.send({ t: 'react', i })) }, reactionGlyph(i), label),
          ),
        )
      : '',
  );
}

/** A seat shows each fact once: name, a bot glyph if a bot plays it, its role, dealer disc, tricks as pips. */
function renderSeats(v) {
  for (const node of document.querySelectorAll('.seat')) {
    const p = seatAtPos(Number(node.dataset.pos));
    const lastBid = v?.phase === 'bidding' ? v.auction.findLast((a) => a.player === p) : null;
    const canSit = ui.mode === 'online' && ui.me === null && ui.roster && isFree(ui.roster[p]);
    const active = !!v && v.turn === p && v.phase !== 'done';
    // In the waiting room an empty seat is a gap to fill, not a bot.
    const gap = start.isWaiting() && !ui.roster[p].human;
    node.classList.toggle('empty', gap);
    if (gap) {
      node.classList.remove('active', 'is-me');
      node.removeAttribute('aria-current');
      node.replaceChildren(
        el('div', { class: 'seat-name' }, el('span', { class: 'empty-mark', 'aria-hidden': 'true' }, '+'), el('span', { class: 'sr-only' }, 'Empty seat')),
        canSit
          ? el('button', { type: 'button', class: 'sit', 'data-key': `sit:${p}`, onclick: () => (store.set(`fb-watching-${online.code}`, '0'), online.send({ t: 'sit', seat: p, name: online.name })) }, 'Sit here')
          : '',
      );
      continue;
    }
    const declarer = seatRole(v, p) === 'declarer';
    const side = sideLabel(v, ui.me, p, nameOf);
    const bot = isBotSeat(p);
    const tricks = v && (v.phase === 'play' || v.phase === 'done') ? v.tricksWon[p] : null;
    const cards = v && p !== ui.me ? v.handCounts[p] : null;
    const glyph = bot ? el('span', { class: 'bot-glyph', title: 'Played by the computer' }) : '';
    if (glyph) glyph.innerHTML = BOT_GLYPH;
    node.classList.toggle('active', active);
    node.classList.toggle('is-me', p === ui.me);
    if (active) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
    // In a lesson the secret partner's plate turns over when the called card shows them.
    const showed = ui.showLastTrick && !!v?.tricks?.at(-1)?.cards.some((t) => t.card === v.partnerCard);
    node.classList.toggle('flip', inLesson() && showed && v.partner === p && p !== v.declarer);
    const facts = [bot ? 'bot' : '', declarer ? 'declarer' : side?.text ?? '', v?.dealer === p ? 'dealer' : '', tricks !== null ? plural(tricks, 'trick') : '', cards !== null ? plural(cards, 'card') : '']
      .filter(Boolean)
      .join(', ');
    node.replaceChildren(
      cards ? el('div', { class: 'fan', 'aria-hidden': 'true', style: `--n:${cards}` }, Array.from({ length: Math.min(cards, 13) }, () => el('i'))) : '',
      el(
        'div',
        { class: 'seat-name' },
        el('span', { class: 'who' }, nameOf(p)),
        ui.mode === 'online' && ui.roster?.[p]?.rating && !isBotSeat(p)
          ? el('span', { class: 'rating', title: 'Rating' }, el('span', { class: 'sr-only' }, ', rating '), ratingText(ui.roster[p].rating))
          : '',
        glyph,
        declarer ? el('span', { class: 'role role-declarer', 'aria-hidden': 'true' }, 'Declarer') : '',
        side ? el('span', { class: `role role-${side.kind}${side.kind === 'partner' && v.declarer !== ui.me ? ' with-declarer' : ''}`, 'aria-hidden': 'true' }, side.text) : '',
        v?.dealer === p ? el('span', { class: 'dealer', title: 'Dealer', 'aria-hidden': 'true' }, 'D') : '',
        ui.roster?.[p]?.human && !ui.roster[p].connected ? el('span', { class: 'tag tag-away', 'data-away': String(p), title: awayTitle(p) }, awayText(p)) : '',
        ui.roster?.[p]?.idle && ui.roster[p].connected ? el('span', { class: 'tag tag-away', title: 'Timed out twice: the bot plays until they are back' }, 'Away · bot') : '',
        ui.mode === 'online' && ui.clock?.seat === p ? clockEl() : '',
        el('span', { class: 'sr-only' }, `${facts ? `, ${facts}` : ''}${active ? ', to act' : ''}`),
      ),
      tricks ? el('div', { class: 'pips', 'aria-hidden': 'true' }, Array.from({ length: tricks }, () => el('i'))) : '',
      p === ui.me && inLesson() && v?.phase === 'bidding' && (!ui.quiz || ui.quiz.answer)
        ? el('div', { class: 'seat-total' }, `${handPoints(v.hand)} pts`)
        : '',
      lastBid ? el('div', { class: 'seat-bid' }, bidLabel(lastBid.bid)) : '',
      ui.mode === 'online' && ui.reactions?.[p] && ui.reactions[p].until > Date.now()
        ? el('div', { class: 'react-bubble', 'data-reaction': String(p), 'aria-hidden': 'true' }, reactionGlyph(ui.reactions[p].i), REACTIONS[ui.reactions[p].i])
        : '',
      canSit
        ? el('button', { type: 'button', class: 'sit', 'data-key': `sit:${p}`, onclick: () => (store.set(`fb-watching-${online.code}`, '0'), online.send({ t: 'sit', seat: p, name: online.name })) }, 'Sit here')
        : '',
    );
  }
}

function renderTrick(v) {
  let plays = v ? v.trick : [];
  if (v && plays.length === 0 && ui.showLastTrick && v.tricks.length) plays = v.tricks[v.tricks.length - 1].cards;
  const winner = v && plays.length === 4 && v.trick.length === 0 ? v.tricks[v.tricks.length - 1].winner : null;
  // Lessons: a crown on whoever is winning, and the suit that was led.
  const teach = inLesson() && (!ui.quiz || !!ui.quiz.answer) && plays.length > 0;
  const leader = teach ? (winner ?? plays[trickWinnerIndex(plays.map((t) => t.card), v.trump)].player) : null;
  const led = inLesson() && plays.length ? suitOf(plays[0].card) : null;
  $('#trick .led')?.remove();
  if (led) $('#trick').append(el('span', { class: `led ${led === 'H' || led === 'D' ? 'red' : ''}`, role: 'img', 'aria-label': `${strainName(led)} led` }, SUIT_SYMBOL[led]));
  for (const slot of document.querySelectorAll('.slot')) {
    slot.classList.remove('slide');
    const p = seatAtPos(Number(slot.dataset.pos));
    const play = plays.find((t) => t.player === p);
    const note = play ? botNote(playEventIndex(v.events || [], play.card)) : '';
    slot.replaceChildren(
      play ? cardEl(play.card, { label: `${subject(p)}: ${cardName(play.card)}${winner === p || leader === p ? ', winning' : ''}${note ? `, ${note}` : ''}` }) : '',
      play && leader === p ? mark('crown') : '',
      note ? el('span', { class: 'tag tag-bot slot-bot', 'data-bot-move': '', 'aria-hidden': 'true' }, note.includes('timed out') ? 'bot · timed out' : 'bot · away') : '',
    );
    slot.classList.toggle('won', winner === p);
  }
  if (teach && winner !== null) slideTrick(winner);
}

/** A finished trick slides to whoever won it (not with "reduce motion": the crown says it). */
function slideTrick(winner) {
  const slots = [...document.querySelectorAll('.slot')];
  const to = slots.find((n) => seatAtPos(Number(n.dataset.pos)) === winner);
  const [dx, dy] = [[0, 46], [-60, 0], [0, -46], [60, 0]][Number(to.dataset.pos)];
  const end = to.getBoundingClientRect();
  for (const slot of slots) {
    const at = slot.getBoundingClientRect();
    slot.style.setProperty('--dx', `${Math.round(end.left - at.left) + dx}px`);
    slot.style.setProperty('--dy', `${Math.round(end.top - at.top) + dy}px`);
    slot.classList.add('slide');
  }
}

function renderHand(v) {
  const hand = v ? v.hand : [];
  const legal = new Set(v && ui.me !== null ? legalPlays(v, ui.me) : []);
  // While you bid with the coach (or have asked for a hint), your cards show the points it's counting.
  const counting = !!v && v.phase === 'bidding' && ui.me !== null && (ui.quiz ? !!ui.quiz.answer : coachOn() || ui.whyAt === v.events.length);
  const points = counting ? pointsByCard(hand) : {};
  $('#points-key').hidden = !counting; // the one place points are explained: with the numbers themselves
  const myTurnToPlay = !!v && v.phase === 'play' && v.turn === ui.me && !ui.showLastTrick && !(ui.mode === 'online' && online.sending);
  $('#hand').replaceChildren(
    ...hand.map((c) =>
      cardEl(c, {
        key: `hand:${c}`,
        points: points[c],
        onclick: () => {
          if (prefs.confirmPlay && ui.selected !== c) {
            ui.selected = c;
            render();
            announce(`${cardName(c)} selected. Press again to play it.`);
            return;
          }
          ui.selected = null;
          send({ type: 'play', player: ui.me, card: c });
        },
        disabled: !myTurnToPlay || !legal.has(c),
        label: v.phase === 'play' && myTurnToPlay && !legal.has(c) ? `${cardName(c)}, cannot be played now` : `${cardName(c)}${points[c] ? `, ${plural(points[c], 'point')}` : ''}`,
      }),
    ),
  );
  $('#hand').setAttribute('aria-label', myTurnToPlay ? `Your hand, ${hand.length} cards. Your turn: choose a card` : `Your hand, ${hand.length} cards`);
  $('#hand').classList.toggle('your-turn', myTurnToPlay);
  $('#hand').classList.toggle('in-play', !!v && v.phase === 'play');
}

function renderPanel(v) {
  const panel = $('#panel');
  panel.replaceChildren();
  panel.hidden = true;
  const me = ui.me;
  panel.classList.toggle('waitroom', start.isWaiting());

  // Before the first deal of a room: the waiting room (web/start.js).
  if (start.isWaiting()) {
    panel.hidden = false;
    panel.append(start.waitingRoom());
    return;
  }

  // Timed out twice: the bot is playing for you until you say you're back.
  if (ui.mode === 'online' && me !== null && ui.roster?.[me]?.idle) {
    panel.hidden = false;
    panel.append(
      el('h3', {}, 'The bot is playing for you'),
      el('p', { class: 'muted' }, 'You missed two moves in a row. Your seat and rating are yours; tap to take over again.'),
      el('div', { class: 'panel-actions' }, el('button', { type: 'button', class: 'primary', 'data-key': 'back', onclick: () => online.send({ t: 'back' }) }, "I'm back")),
    );
    return;
  }

  // Online: start / next hand.
  if (ui.mode === 'online' && me !== null && (!v || v.phase === 'done')) {
    panel.hidden = false;
    panel.append(
      el('h3', {}, v ? 'Hand over' : 'Ready when you are'),
      el('p', { class: 'muted' }, 'Empty seats are played by bots. Friends can join with the invite link at any time.'),
      ui.table?.quick && ui.quickNote ? el('p', { class: 'muted quick-note' }, ui.quickNote) : '',
      ui.joined ? el('p', { class: 'muted joined-note', 'data-joined': '' }, joinedText(ui.joined, ui.config?.scoring === 'points' ? 'points' : 'hands')) : '',
      ui.table?.quick ? el('p', { class: 'looking', 'data-looking': '' }, lookingText()) : '',
      ui.table?.quick ? el('p', { class: 'autodeal', 'data-autodeal': '' }, autoDealText()) : '',
      el(
        'div',
        { class: 'panel-actions' },
        ui.rematch && !ui.rematch.in.includes(me)
          ? el('button', { type: 'button', class: 'primary', 'data-key': 'rematch', onclick: () => online.send({ t: 'rematch' }) }, 'Play again')
          : '',
        ui.rematch && ui.rematch.in.includes(me) ? el('button', { type: 'button', 'data-key': 'unrematch', onclick: () => online.send({ t: 'rematch', yes: false }) }, 'Not this time') : '',
        el(
          'button',
          { type: 'button', class: ui.rematch ? '' : 'primary', 'data-key': 'deal', onclick: () => dealOnline() },
          ui.rematch ? 'Start now' : v ? 'Deal next hand' : 'Deal',
        ),
      ),
      ui.rematch ? el('p', { class: 'rematch-status', 'data-rematch': '', role: 'status' }, rematchText()) : '',
      reactionsEl(),
    );
    return;
  }
  if (!v || me === null) return;

  if (v.phase === 'bidding' && (v.turn === me || canWash(v, me))) {
    panel.hidden = false;
    const yourTurn = v.turn === me;
    const legal = new Set(yourTurn ? legalBids(v) : []);
    const levels = bidLevels([...legal], ui.allBids);
    panel.append(
      el(
        'div',
        { class: 'panel-actions bid-actions' },
        el('h3', {}, yourTurn ? 'Your bid' : 'Waiting to bid'),
        yourTurn ? el('button', { type: 'button', 'data-key': 'pass', onclick: () => send({ type: 'pass', player: me }) }, 'Pass') : '',
        canWash(v, me)
          ? el('button', { type: 'button', class: 'wash', 'data-key': 'wash', onclick: () => send({ type: 'wash', player: me }) }, `Wash (${handPoints(v.hand)} pts)`)
          : '',
        yourTurn && levels.more
          ? el('button', { type: 'button', 'data-key': 'more-bids', 'aria-expanded': String(!!ui.allBids), 'aria-controls': 'bid-grid', onclick: () => ((ui.allBids = !ui.allBids), render()) }, ui.allBids ? 'Fewer bids' : 'Higher bids')
          : '',
      ),
    );
    if (yourTurn) {
      panel.append(
        el(
          'div',
          { class: 'bid-grid', id: 'bid-grid', 'data-roving': '', 'data-cols': '5', role: 'group', 'aria-label': `Bids, from ${bidName(`${levels.from}C`)} to ${bidName(`${levels.to}NT`)}` },
          ALL_BIDS.filter((b) => Number(b[0]) >= levels.from && Number(b[0]) <= levels.to).map((b) => {
            const off = !legal.has(b);
            return el(
              'button',
              {
                type: 'button',
                class: 'bid-btn',
                'data-key': `bid:${b}`,
                'aria-disabled': off ? 'true' : null,
                title: bidMeaning(b),
                'aria-description': bidMeaning(b),
                onclick: () => !off && send({ type: 'bid', player: me, bid: b }),
              },
              bidLabel(b),
            );
          }),
        ),
      );
    }
  }

  if (v.phase === 'partner' && v.declarer === me) {
    panel.hidden = false;
    const allowed = new Set(callableCards(v));
    const tabs = el(
      'div',
      { class: 'suit-tabs', role: 'tablist', id: 'suit-tabs', 'data-roving': '', 'aria-label': 'Suit' },
      ['S', 'H', 'D', 'C'].map((s) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(ui.partnerSuit === s),
            'aria-label': strainName(s),
            'data-key': `suit:${s}`,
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
      { class: 'partner-cards', id: 'partner-cards', 'data-roving': '', role: 'group', 'aria-label': `Cards in ${strainName(ui.partnerSuit)}` },
      [...RANKS].reverse().map((r) => {
        const c = r + ui.partnerSuit;
        const own = !allowed.has(c);
        return cardEl(c, {
          small: true,
          key: `call:${c}`,
          disabled: own,
          label: `${cardName(c)}${own ? ', in your hand' : ''}`,
          onclick: () => send({ type: 'callPartner', player: me, card: c }),
        });
      }),
    );
    panel.append(el('h3', {}, 'Call your partner card'), tabs, cards);
  }
}

/**
 * One short line under the trick, only when it adds something the table doesn't already show.
 * (Whose turn it is is shown by the lit seat plate, and the bid panel says "Your bid".)
 */
function renderStatus(v) {
  let text = '';
  const me = ui.me;
  if (!v) {
    text = me === null ? 'Pick an empty seat to play, or just watch.' : 'Waiting for someone to deal.';
  } else if (v.phase === 'partner') {
    text = v.declarer === me ? '' : `${nameOf(v.declarer)} is choosing a partner card…`;
  } else if (v.phase === 'play' && ui.showLastTrick && v.trick.length === 0 && v.tricks.length) {
    text = `${nameOf(v.tricks[v.tricks.length - 1].winner)} won the trick.`;
  } else if (v.phase === 'done') {
    text = 'Hand over.';
  }
  if (ui.mode === 'online' && online.sending?.slow) text = 'Slow connection: sending your move…';
  if (ui.mode === 'online' && me === null && v) text = `Watching. ${text}`;
  $('#status').replaceChildren(ui.message ? el('div', { class: 'message' }, ui.message) : '', text ? el('div', {}, text) : '');
}

/** The contract sign: high bid or contract, trumps, partner card, and a meter of tricks against the target. */
function renderBoard(v) {
  const items = statusItems(v);
  const chips = items.map((it) => {
    if (it.kind === 'highBid') return chip('High bid', bidLabel(it.bid), nameOf(it.by));
    if (it.kind === 'contract') return chip('Contract', bidLabel(it.bid), nameOf(it.by));
    if (it.kind === 'trumps') {
      if (!it.suit) return chip('Trumps', 'None', 'no trump');
      return chip('Trumps', el('span', { class: `suit ${it.suit === 'H' || it.suit === 'D' ? 'red' : ''}` }, SUIT_SYMBOL[it.suit], el('span', { class: 'sr-only' }, ` ${strainName(it.suit)}`)),
        it.broken === null ? '' : it.broken ? 'can be led' : "can't lead yet");
    }
    return chip('Partner card', cardText(it.card), it.who === null ? 'holder is secret' : nameOf(it.who));
  });
  const m = contractProgress(v);
  $('#board').replaceChildren(
    chips.length ? el('div', { class: 'strip' }, chips) : el('div', { class: 'strip empty' }, el('p', { class: 'muted' }, v ? 'No bids yet.' : 'No hand dealt.')),
    m ? meterEl(m) : '',
  );
  $('#board').hidden = false;
}

function chip(label, value, note) {
  return el('div', { class: 'chip' }, el('span', { class: 'chip-label' }, label), el('strong', { class: 'chip-value' }, value), note ? el('span', { class: 'chip-note' }, note) : '');
}

function cardText(card) {
  const r = rankOf(card) === 'T' ? '10' : rankOf(card);
  return el('span', { class: `cardtext ${isRed(card) ? 'red' : ''} suit-${suitOf(card)}` }, el('span', { 'aria-hidden': 'true' }, r, SUIT_SYMBOL[suitOf(card)]), el('span', { class: 'sr-only' }, cardName(card)));
}

/** Two rows of slots: the declarer's side against its target, the defenders against theirs. */
function meterEl(m) {
  // While the partner is secret, the declarer's side has at least the declarer's tricks ("3+"); the rest aren't known.
  const row = (label, have, need, cls, unknown) =>
    el(
      'div',
      { class: `meter-row ${cls}` },
      el('span', { class: 'meter-label' }, label),
      el('span', { class: 'slots', 'aria-hidden': 'true' }, Array.from({ length: need }, (_, i) => el('i', { class: have !== null && i < have ? 'on' : '' }))),
      el('span', { class: 'meter-count' }, `${unknown === 'more' ? `${have}+` : have === null ? '' : have}${have === null ? '' : ' · '}need ${need}`),
    );
  const d = ui.view.declarer;
  const declSide = m.partnerKnown ? m.side : m.declarer;
  const sr = m.partnerKnown
    ? `Declarer side has ${m.side} of ${m.need} tricks needed; defenders have ${m.defenders} of ${m.defendersNeed}.`
    : `${subject(d)} ${d === ui.me ? 'have' : 'has'} ${plural(m.declarer, 'trick')}; the side needs ${m.need}. Partner still secret.`;
  return el(
    'div',
    { class: 'meter' },
    el('span', { class: 'sr-only' }, sr),
    el('div', { 'aria-hidden': 'true' },
      row(m.partnerKnown ? 'Declarer side' : `${nameOf(d)} + partner`, declSide, m.need, 'decl', m.partnerKnown ? '' : 'more'),
      row('Defenders', m.defenders, m.defendersNeed, 'def', ''),
    ),
  );
}

/** Auction history and the running score, both collapsible, below (phone) or beside (desktop) the table. */
function renderLedger(v) {
  const auction = v?.auction || [];
  $('#auction-box').hidden = !auction.length;
  $('#auction-sum').textContent = `Auction · ${plural(auction.length, 'call')}`;
  $('#auction').replaceChildren(
    ...auction.map((a, k) => {
      const note = botNote(auctionEventIndex(v?.events || [], k));
      return el('li', {}, el('span', {}, nameOf(a.player)), ' ', bidLabel(a.bid), note ? el('span', { class: 'tag tag-bot', 'data-bot-move': '' }, note) : '');
    }),
  );
  const scoring = (ui.mode === 'online' ? ui.config?.scoring : readConfig().scoring) || 'hands';
  $('#scores').hidden = !!ui.guided; // a lesson isn't scored
  $('#scores-sum').textContent = `${scoring === 'points' ? 'Points' : 'Hands won'} · ${matchLabel()}`;
  const best = Math.max(...ui.tally);
  $('#scores-body').replaceChildren(
    el('ol', { class: 'scoreboard' }, [0, 1, 2, 3].map((i) => el('li', { class: best > 0 && ui.tally[i] === best ? 'lead' : '' }, el('span', {}, nameOf(i)), el('strong', {}, String(ui.tally[i]))))),
    historyEl(),
  );
  $('#watching').hidden = !(ui.mode === 'online' && ui.spectators);
  $('#watching').textContent = ui.spectators ? `${ui.spectators} watching` : '';
}

/** "This match": one line per finished hand, newest first. */
function historyEl() {
  const h = ui.match?.history || [];
  if (!h.length) return '';
  const unit = ((ui.mode === 'online' ? ui.config?.scoring : readConfig().scoring) || 'hands') === 'points' ? 'pt' : '';
  return el(
    'div',
    { class: 'history' },
    el('h3', { class: 'history-h' }, ui.match.length ? 'This match' : 'Recent hands'),
    el(
      'ol',
      { class: 'history-list', reversed: '' },
      [...h].reverse().map((e) => {
        const side = e.partner === null ? `${nameOf(e.declarer)} alone` : joinNames([e.declarer, e.partner]);
        const sideSeats = e.partner === null ? [e.declarer] : [e.declarer, e.partner];
        const winners = e.made ? sideSeats.filter((i) => e.gains[i] > 0) : e.gains.map((g, i) => (g > 0 ? i : -1)).filter((i) => i >= 0);
        const gain = winners.length ? e.gains[winners[0]] : 0;
        return el(
          'li',
          { class: e.made ? 'made' : 'down', value: String(e.hand) },
          el('span', { class: 'history-n', 'aria-hidden': 'true' }, String(e.hand)),
          el('span', { class: 'history-what' }, bidLabel(e.bid), ` ${side}: `, e.made ? 'made' : `down ${e.needed - e.tricks}`),
          el(
            'span',
            { class: 'history-gain' },
            `took ${e.tricks} (needed ${e.needed})`,
            winners.length ? (e.made ? ` · +${gain}${unit} ${winners.length > 1 ? 'each' : ''}` : ` · +${gain}${unit} ${joinNames(winners)}`) : '',
          ),
        );
      }),
    ),
  );
}

/** "Hand 2 of 4", "Match over", or "3 hands played" for a running tally. */
function matchLabel() {
  const m = ui.match;
  if (!m) return `${plural(ui.handsPlayed, 'hand')} played`;
  if (m.length === 0) return `${plural(m.hands, 'hand')} played`;
  if (m.over) return `match over (${m.length} hands)`;
  return `hand ${Math.min(m.hands + (ui.view && ui.view.phase !== 'done' ? 1 : 0), m.length)} of ${m.length}`;
}

/** Names in a sentence: "North and you", never "North and You". */
const joinNames = (seats) => {
  const n = seats.map((p, i) => (p === ui.me && i > 0 ? 'you' : nameOf(p)));
  return n.length <= 2 ? n.join(' and ') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
};

/** The end-of-hand dialog: who won, how the tricks fell against the target, the partner reveal, and the match. */
/** "Your rating: 1212 (+12)" on the result card, for a rated online hand. */
function ratingFact() {
  const me = ui.me;
  if (ui.mode !== 'online' || me === null) return '';
  const d = ui.ratingChange?.[me];
  const r = ui.roster?.[me]?.rating;
  if (d == null || !r) {
    // Said plainly when the hand doesn't count for you; nothing while a rated hand's numbers are on their way.
    const text = ui.rated === false ? notRatedText(ui.notRated) : '';
    return text ? el('div', { class: 'rating-fact' }, el('dt', {}, 'Rating'), el('dd', { class: 'muted', 'data-not-rated': '' }, text)) : '';
  }
  const sign = d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0';
  const why = whyText(ui.ratingWhy, ui.view?.result, me);
  return el(
    'div',
    { class: 'rating-fact' },
    el('dt', {}, 'Rating'),
    el('dd', {}, el('strong', {}, ratingText(r)), ` (${sign})`, r.games < PROVISIONAL_GAMES ? el('span', { class: 'muted' }, ` · new: settles after ${PROVISIONAL_GAMES} hands`) : ''),
    // Why it moved, on its own line across the card (side averages, the make chance, the margin).
    why ? el('dd', { class: 'rating-why muted', 'data-rating-why': '' }, why) : '',
  );
}

/** "Bo +9 · Ana −7": the other rated players' changes for this hand (bots and late joiners aren't rated). */
function othersRatingFact() {
  if (ui.mode !== 'online') return '';
  const rows = othersRatingChanges(ui.ratingChange, ui.me);
  if (!rows.length) return '';
  return el(
    'div',
    { class: 'rating-fact' },
    el('dt', {}, ui.me === null ? 'Ratings' : 'Others'),
    el('dd', { 'data-others-rating': '' }, rows.map((x) => `${nameOf(x.seat)} ${x.text}`).join(' · ')),
  );
}

/** "How the hand went": every trick, who led, who won, and the moments that mattered. Collapsed. */
function recapEl(v) {
  const rc = handRecap(v);
  if (!rc) return '';
  const short = (p) => (p === ui.me ? 'You' : nameOf(p));
  const noteText = (x, t) =>
    x.kind === 'partner'
      ? `${short(x.player)} showed as partner`
      : x.kind === 'trumpsIn'
        ? `first trump, by ${short(x.player)}`
        : x.made
          ? 'bid made'
          : 'bid beaten';
  const run = rc.bestRun;
  const runText = run && run.to - run.from >= 2 ? ` · ${run.side === 'declarer' ? 'declarers' : 'defenders'} took tricks ${run.from}–${run.to}` : '';
  return el(
    'details',
    { class: 'result-recap' },
    el('summary', {}, 'How the hand went', el('span', { class: 'muted' }, ` · settled on trick ${rc.decidedAt}${runText}`)),
    el(
      'ol',
      { class: 'recap-tricks' },
      rc.tricks.map((t) =>
        el(
          'li',
          { class: `recap-${t.side}` },
          el('span', { class: 'recap-n', 'aria-hidden': 'true' }, String(t.n)),
          el('span', { class: 'sr-only' }, `Trick ${t.n}: `),
          el(
            'span',
            { class: 'recap-plays' },
            t.plays.map((p, i) =>
              el('span', { class: `recap-play${p.player === t.winner ? ' won' : ''}` }, el('span', { class: 'recap-who' }, short(p.player)), ' ', cardText(p.card), i < 3 ? el('span', { class: 'sr-only' }, ', ') : ''),
            ),
          ),
          el('span', { class: 'recap-winner' }, el('span', { class: 'sr-only' }, ', won by '), short(t.winner)),
          t.notes.length ? el('span', { class: 'recap-notes' }, t.notes.map((x) => el('span', { class: `recap-note note-${x.kind}` }, noteText(x, t)))) : '',
        ),
      ),
    ),
  );
}

function showResult() {
  const v = ui.view;
  if (!v || v.phase !== 'done') return;
  const r = v.result;
  const m = ui.guided ? null : ui.match; // a lesson stands apart from the match
  const points = v.config.scoring === 'points';
  const me = ui.me;
  const youWon = me !== null && r.winners.includes(me);
  const over = !!m && m.over;
  const watching = hotSeat() || me === null;
  // When the match ends, the card leads with the match result; the last hand becomes the subtitle.
  const matchWin = over && me !== null && m.winners.includes(me);
  const tone = watching ? 'neutral' : (over ? matchWin : youWon) ? 'win' : 'lose';
  const handTitle = hotSeat()
    ? `${joinNames(r.winners)} win${r.winners.length === 1 ? 's' : ''}!`
    : me === null
      ? `${joinNames(r.declarerSide)} ${r.made ? 'made' : 'missed'} their bid`
      : youWon
        ? 'You win the hand!'
        : 'You lose the hand';
  const title = !over
    ? handTitle
    : m.winners.length === 4
      ? 'The match is a four-way tie!'
      : watching || !matchWin
        ? `${joinNames(m.winners)} ${m.winners.length === 1 ? 'wins' : 'share'} the match`
        : m.winners.length === 1
          ? 'You win the match!'
          : `You share the match with ${joinNames(m.winners.filter((p) => p !== me))}!`;
  const sideNames = joinNames(r.declarerSide);
  const handSub = r.made
    ? `${sideNames} bid ${bidName(r.bid)} and made it: took ${r.declarerTricks} tricks (needed ${r.needed}).`
    : `${sideNames} bid ${bidName(r.bid)} but took only ${r.declarerTricks} of the ${r.needed} tricks needed.`;
  const sub = over ? `Last hand: ${handSub}` : handSub;

  // Thirteen slots: the declarer side's tricks fill from the left, the defenders' from the right;
  // the target line sits after the trick the declarer side needed.
  const slots = el(
    'div',
    { class: 'result-tricks', 'aria-hidden': 'true', style: `--need:${r.needed}` },
    Array.from({ length: 13 }, (_, i) => el('i', { class: `${i < r.declarerTricks ? 'decl' : 'def'}${i === r.needed - 1 ? ' target' : ''}` })),
  );
  const gain = (p) => (points ? r.points[p] : r.winners.includes(p) ? 1 : 0);
  const unit = points ? 'point' : 'hand';
  const scored = r.winners.length ? `${joinNames(r.winners)}: +${plural(gain(r.winners[0]), unit)} each` : '';

  const rows = m ? standings(m) : [0, 1, 2, 3].map((seat) => ({ seat, score: ui.tally[seat], rank: 0 }));
  const table = el(
    'ol',
    { class: 'result-standings', 'aria-label': over ? 'Final standings' : 'Standings' },
    rows.map((row) =>
      el(
        'li',
        { class: `${over && row.rank === 1 ? 'champ' : ''}${row.seat === me ? ' me' : ''}` },
        el('span', { class: 'rank', 'aria-hidden': 'true' }, over ? String(row.rank) : ''),
        el('span', { class: 'who' }, nameOf(row.seat)),
        gain(row.seat) ? el('span', { class: 'delta' }, `+${gain(row.seat)}`) : el('span', { class: 'delta' }),
        el('strong', {}, String(row.score)),
      ),
    ),
  );
  $('#result-dialog').className = `result result-${tone}${over ? ' result-over' : ''}`;
  $('#result-body').replaceChildren(
    el(
      'header',
      { class: 'result-banner' },
      el('span', { class: 'result-kicker' }, ui.guided ? LESSONS[ui.guided.lesson].title : m && m.length ? (over ? `Hand ${m.length} of ${m.length}` : `Hand ${m.hands} of ${m.length}`) : `Hand ${ui.handsPlayed}`),
      el('h2', { id: 'result-title' }, title),
      el('p', { id: 'result-sub', class: ui.guided ? 'sr-only' : null }, sub),
    ),
    // After a lesson the card is a picture of the tricks, a few words, and on to the question.
    ...(ui.guided ? [el('div', { class: 'lesson-result', 'aria-hidden': 'true' }, el('strong', {}, bidLabel(r.bid)), slots)] : [
      slots,
      el(
        'dl',
        { class: 'result-facts' },
        el('div', {}, el('dt', {}, 'Contract'), el('dd', {}, bidLabel(r.bid), ` by ${nameOf(v.declarer)}`)),
        el('div', {}, el('dt', {}, 'Partner'), el('dd', {}, cardText(v.partnerCard), v.partner === v.declarer ? ' (played alone)' : v.partner === me ? ' was you' : ` was ${nameOf(v.partner)}`)),
        scored ? el('div', {}, el('dt', {}, 'Scored'), el('dd', {}, scored)) : '',
        ratingFact(),
        othersRatingFact(),
      ),
      el('h3', { class: 'result-h' }, over ? 'Final standings' : m && m.length === 0 ? 'Running tally' : 'Match so far'),
      table,
      recapEl(v),
    ]),
  );
  $('#btn-next').textContent = ui.guided ? 'Your turn' : over ? (ui.mode === 'online' ? 'Play again' : 'New match') : 'Next hand';
  if (ui.guided) {
    // The end of a lesson: what it showed, and where to go next.
    const li = ui.guided.lesson;
    const had = lessonState(store.get(LESSONS_KEY)).done;
    store.set(LESSONS_KEY, String(Math.max(had, li + 1)));
    refreshGuideMenu();
    $('#result-body').append(
      el('div', { class: 'guide-done', 'data-guide-done': '' }, progressMarks(li, li + 1), el('p', { 'aria-hidden': 'true' }, LESSONS[li].doneLabel), el('p', { class: 'sr-only' }, LESSONS[li].done)),
      li < LESSONS.length - 1 ? '' : el('button', { type: 'button', onclick: () => ($('#result-dialog').close(), (ui.guided = null), openOnlineDialog()) }, 'Find a game online'),
    );
  }
  if (ui.mode === 'online' && ui.me === null) $('#btn-next').textContent = 'Close'; // watching: nothing to deal
  if (!$('#result-dialog').open) $('#result-dialog').showModal();
}

// ---------- preferences, plain-language help, board description, hints ----------

const prefs = {
  coach: store.get('fb-coach') === '1', // coach tips in ordinary hands (the guided hand always has them)
  fourColour: store.get('fb-four-colour') === '1',
  confirmPlay: store.get('fb-confirm-play') === '1',
  turnCue: store.get('fb-turn-cue') !== '0', // on unless turned off
};

function applyPrefs() {
  document.body.classList.toggle('four-colour', prefs.fourColour);
  $('#opt-four-colour').checked = prefs.fourColour;
  $('#opt-confirm').checked = prefs.confirmPlay;
  $('#opt-turn-cue').checked = prefs.turnCue;
  $('#opt-coach').checked = prefs.coach;
}

/** What a bid commits you to, in plain words. */
function bidMeaning(bid) {
  const level = Number(bid[0]);
  const strain = bid.slice(1);
  const trumps = strain === 'NT' ? 'no trumps' : `${strainName(strain)} as trumps`;
  return `${bidName(bid)}: play with ${trumps}; your side would need ${6 + level} of 13 tricks.`;
}

/** "Spades: ace, king, 5. Hearts: …" */
function describeHand(hand) {
  if (!hand.length) return 'You have no cards.';
  const bySuitName = { S: [], H: [], D: [], C: [] };
  for (const c of hand) bySuitName[suitOf(c)].push(cardName(c).split(' of ')[0]);
  const parts = ['S', 'H', 'D', 'C']
    .filter((s) => bySuitName[s].length)
    .map((s) => `${strainName(s)[0].toUpperCase()}${strainName(s).slice(1)}: ${bySuitName[s].join(', ')}`);
  return `Your hand, ${hand.length} cards. ${parts.join('. ')}.`;
}

function describeTable() {
  const v = ui.view;
  if (!v) return 'No hand has been dealt yet.';
  const parts = [];
  if (v.phase === 'bidding') {
    parts.push(v.highBid ? `Bidding. High bid ${bidName(v.highBid)} by ${subject(v.declarer)}.` : 'Bidding. No bids yet.');
  }
  if (v.contract) {
    parts.push(`Contract ${bidName(v.contract.bid)} by ${subject(v.declarer)}; ${v.trump ? `${strainName(v.trump)} are trumps` : 'no trumps'}.`);
    parts.push(`The declarer's side needs ${6 + v.contract.level} tricks.`);
  }
  if (v.partnerCard) {
    parts.push(`Partner card: the ${cardName(v.partnerCard)}; partner is ${v.partner === null ? 'still secret' : subject(v.partner)}.`);
  }
  if (v.phase === 'play' || v.phase === 'done') {
    parts.push(`Tricks won: ${[0, 1, 2, 3].map((p) => `${subject(p)} ${v.tricksWon[p]}`).join(', ')}.`);
    if (v.trick.length) parts.push(`On the table: ${v.trick.map((t) => `${subject(t.player)} played the ${cardName(t.card)}`).join(', ')}.`);
    if (v.trump && v.config.trumpMustBeBroken && v.phase === 'play') parts.push(v.trumpBroken ? 'Trumps are broken.' : 'Trumps are not broken yet.');
  }
  if (v.phase !== 'done' && v.turn !== null) parts.push(v.turn === ui.me ? 'It is your turn.' : `${subject(v.turn)} to act.`);
  if (v.phase === 'done') parts.push('The hand is over.');
  return parts.join(' ');
}

/** Ask the built-in bot what it would do in your seat (it sees only your own view). */
function showHint() {
  if (ui.quiz) return openWhy(true); // no answers while you're deciding: the question again, in full
  const v = ui.view;
  if (!v || ui.me === null) return announce('No hint right now.');
  const a = botAction({ ...v, you: ui.me });
  if (!a) return announce('Nothing to do right now: it is not your turn.');
  let text;
  if (a.type === 'play') {
    ui.hint = `hand:${a.card}`;
    text = `Hint: play the ${cardName(a.card)}.`;
  } else if (a.type === 'bid') {
    ui.hint = `bid:${a.bid}`;
    if (Number(a.bid[0]) > bidLevels(legalBids(v)).to) ui.allBids = true; // show the bid the hint names
    text = `Hint: bid ${bidName(a.bid)}.`;
  } else if (a.type === 'pass') {
    ui.hint = 'pass';
    text = 'Hint: pass.';
  } else if (a.type === 'wash') {
    ui.hint = 'wash';
    text = 'Hint: your hand is weak enough to call a wash.';
  } else if (a.type === 'callPartner') {
    ui.partnerSuit = suitOf(a.card);
    ui.hint = `call:${a.card}`;
    text = `Hint: call the ${cardName(a.card)}.`;
  }
  // Against the bots, the hint comes with its why (the coach line, web/coach.js).
  const why = ui.mode === 'local' && !hotSeat() ? coach(v, ui.me, LOCAL_NAMES) : null;
  // Shown as well as outlined, until the next move: the why if there is one, else the hint itself.
  ui.whyAt = v.events.length;
  ui.hintText = why?.text ?? text;
  if (inLesson()) ui.guided.open = true;
  if (why && !why.text.startsWith('Hint:')) text = `${text} ${why.text}`;
  render();
  const node = document.querySelector(`[data-key="${CSS.escape(ui.hint)}"]`);
  if (node) focusAndMark(node);
  announce(text);
}

/** Single-key shortcuts, ignored while typing in a field. */
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, select, textarea') || document.querySelector('dialog[open]')) return;
  if (start.isOpen() && e.key !== '?') return; // the start screen: nothing to play yet
  const v = ui.view;
  const key = e.key.toLowerCase();
  if (key === 'h') announce(describeHand(v ? v.hand : []));
  else if (key === 't') announce(describeTable());
  else if (key === 'i') showHint();
  else if (key === '?') openHelp();
  else if (key === 'p' && v?.phase === 'bidding' && v.turn === ui.me) send({ type: 'pass', player: ui.me });
  else return;
  e.preventDefault();
});

// ---------- wiring ----------

// The menu: a simple disclosure. Choosing an item closes it and puts focus back on "Menu"
// (so a dialog opened from it returns focus there too).
function setMenu(open, { focus = false } = {}) {
  $('#menu').hidden = !open;
  $('#btn-menu').setAttribute('aria-expanded', String(open));
  if (open) $('#menu').querySelector('button:not([hidden])')?.focus();
  else if (focus) $('#btn-menu').focus();
}
$('#btn-menu').addEventListener('click', () => ($('#settings').hidden ? setMenu($('#menu').hidden) : showSettings(false)));
$('#menu').addEventListener('click', (e) => e.target.closest('button') && setMenu(false, { focus: true }), true);
$('#menu').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    setMenu(false, { focus: true });
  }
});
document.addEventListener('click', (e) => {
  if (!$('#menu').hidden && !e.target.closest('#menu, #btn-menu')) setMenu(false);
});
document.addEventListener('focusin', (e) => {
  if (!$('#menu').hidden && !e.target.closest('#menu, #btn-menu')) setMenu(false);
});

$('#btn-new').addEventListener('click', () => {
  dismissGuideOffer();
  ui.guided = null; // a hand of your own, not the lesson you were in
  start.clearHand();
  startLocalHand();
});
$('#btn-next').addEventListener('click', () => {
  if (ui.mode === 'local' && ui.guided) {
    const { lesson } = ui.guided;
    setTimeout(() => startQuiz(lesson), 0); // now you decide, on the table
    return;
  }
  if (practicing()) {
    // One practice hand played; after the last, the plain-words card about playing people.
    const played = practiceState(store.get(PRACTICE_KEY)).played + 1;
    store.set(PRACTICE_KEY, String(played));
    if (!practiceState(store.get(PRACTICE_KEY)).active) setTimeout(() => openReady(), 0);
  }
  // Watching, or the next hand is already on: the button only closes the card.
  if (ui.mode === 'online' && (ui.me === null || ui.view?.phase !== 'done')) return;
  if (ui.mode === 'local') setTimeout(startLocalHand, 0);
  // Online, at the end of a match: a vote for the same table again, not a deal for everyone.
  else if (ui.rematch) online.send({ t: 'rematch' });
  else dealOnline();
});
$('#btn-settings').addEventListener('click', () => {
  showSettings($('#settings').hidden);
});
/** Rules and display covers the table: Done, Escape or opening the menu puts it away. */
function showSettings(open) {
  $('#settings').hidden = !open;
  $('#btn-settings').setAttribute('aria-expanded', String(open));
  if (open) {
    scrollTo(0, 0);
    $('#btn-settings-done').focus();
  }
}
$('#btn-settings-done').addEventListener('click', () => (showSettings(false), $('#btn-menu').focus()));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#settings').hidden || document.querySelector('dialog[open]')) return;
  showSettings(false);
  $('#btn-menu').focus();
});

function openOnlineDialog(code = '') {
  $('#online-name').value = store.get('fb-name') || '';
  $('#online-code').value = code;
  $('#online-error').textContent = navigator.onLine ? '' : OFFLINE_ONLINE;
  // Someone with no rating history sees what playing people is like, right where they choose (open).
  const firstTime = !readHistory(store.get(HISTORY_KEY)).length;
  $('#online-first').hidden = !firstTime;
  if (firstTime) {
    $('#online-first-lines').replaceChildren(...readyLines().map((t) => el('li', {}, t)));
    $('#online-first').open = !store.get(READY_SEEN_KEY);
  }
  $('#online-dialog').showModal();
  loadLobby();
}

/** Open tables, for the Play online dialog: tap one to join it. */
async function loadLobby() {
  const box = $('#lobby-list');
  try {
    const res = await fetch(`${apiBase()}/api/lobby`);
    const { tables = [] } = res.ok ? await res.json() : {};
    const go = (t, watch) => {
      // Watching: don't take a seat by ourselves when we get there (the room bar offers Sit here).
      store.set(`fb-watching-${t.code}`, watch ? '1' : '0');
      $('#online-code').value = t.code;
      $('#btn-join').click();
    };
    const rows = tables.slice(0, 8).map((t) =>
      el(
        'li',
        {},
        el('span', { class: 'lobby-what' }, el('strong', {}, t.code), ` · ${plural(t.humans, 'person', 'people')}${t.avgRating ? ` · about ${t.avgRating}` : ''}${t.playing ? ' · playing' : ''}`),
        el(
          'span',
          { class: 'lobby-go' },
          t.seatsFree > 0 ? el('button', { type: 'button', 'data-join': t.code, onclick: () => go(t, false) }, `Join (${plural(t.seatsFree, 'seat')} free)`) : '',
          t.playing ? el('button', { type: 'button', 'data-watch': t.code, 'aria-label': `Watch table ${t.code}`, onclick: () => go(t, true) }, 'Watch') : '',
        ),
      ),
    );
    $('#lobby-tables').replaceChildren(...rows);
    box.hidden = !rows.length;
  } catch {
    box.hidden = true; // offline or no lobby: the rest of the dialog still works
  }
}

/** This device's rating, for matching: the latest from My profile, else 1200. */
const myRating = () => summarize(readHistory(store.get(HISTORY_KEY)))?.rating ?? 1200;
/** Still settling (few rated hands): matched more loosely. */
const myProvisional = () => (summarize(readHistory(store.get(HISTORY_KEY)))?.games ?? 0) < PROVISIONAL_GAMES;
$('#btn-online').addEventListener('click', () => openOnlineDialog());
// Quick match in one tap: with a name saved on this device, straight to "Find a game" (the same
// request, errors and table as the button in Play online); without one, Play online asks for it.
$('#btn-quickmatch').addEventListener('click', () => {
  openOnlineDialog();
  const name = tidyName($('#online-name').value);
  if (!name || isBlockedName(name) || !navigator.onLine) return $('#online-name').focus();
  $('#online-form').requestSubmit($('#btn-quick'));
});
$('#ready-dialog').addEventListener('close', () => {
  const v = $('#ready-dialog').returnValue;
  if (v !== 'find' && v !== 'invite') return;
  openOnlineDialog();
  // Invite a friend is the existing room link: create a room, then share its link (nothing new).
  setTimeout(() => $(v === 'find' ? '#btn-quick' : '#btn-create').focus(), 50);
});
$('#btn-practice-tips').addEventListener('click', () => ((ui.practiceTipsOff = !ui.practiceTipsOff), render()));

$('#btn-push').addEventListener('click', () => notify.toggle());
$('#btn-mute-reactions').addEventListener('click', () => {
  store.set(MUTE_KEY, reactionsMuted() ? '0' : '1');
  ui.reactions = [null, null, null, null];
  render();
});

// ---------- my profile: this device's rating and its history ----------

function recordRatedHand(m) {
  const r = m.roster?.[m.you]?.rating;
  const res = m.view?.result;
  if (!r || !res) return;
  const history = addHand(readHistory(store.get(HISTORY_KEY)), {
    id: `${m.code}:${m.handNo}`,
    at: Date.now(),
    rating: r.rating,
    games: r.games,
    delta: m.ratingChange[m.you],
    bid: res.bid,
    won: res.winners.includes(m.you),
    declaring: res.declarerSide.includes(m.you),
    role: roleIn(m.view, m.you),
    bot: botPlayedFor(m.view, m.you, m.botMoves), // the bot made a move for you (timed out or away)
  });
  store.set(HISTORY_KEY, JSON.stringify(history));
}

// ---------- the coach and the guided first hand ----------
// A first visit (no rating history, no "seen" flag on this device) offers one guided hand against the
// bots, dealt from a fixed seed so each idea comes up once. At each of the player's moves the coach
// strip gives one sentence of why (web/coach.js); Menu → Rules and display → Coach tips keeps it on
// for later hands. If the hand ever strays from the plan, the coach still speaks: it explains whatever
// move the hint suggests, or gives the plain hint. The "seen" flag lives on this device only.

const GUIDE_SEEN_KEY = 'fb-guided-seen';

// Practice hands (after the guided hand) keep tips on unless the player turns them off for now.
const practicing = () => ui.mode === 'local' && !ui.guided && practiceState(store.get(PRACTICE_KEY)).active;
const coachOn = () => ui.mode === 'local' && !hotSeat() && !ui.quiz && !!(ui.guided || prefs.coach || (practicing() && !ui.practiceTipsOff));

/** The coach strip above your hand (it's read out with "Your turn": see announceNewEvents). */
function renderCoach(v) {
  const box = $('#coach');
  // Hint, against the bots, also shows the why line for that one move, until the next move is made.
  const asked = ui.whyAt != null && v && ui.whyAt === v.events.length;
  // Not while a finished trick is still showing: "You won the trick" goes first.
  const c = coachOn() && !ui.showLastTrick && v && v.phase !== 'done' ? coach(v, ui.me, LOCAL_NAMES) : null;
  const text = asked && v.phase !== 'done' ? ui.hintText : c?.text;
  const pr = practiceState(store.get(PRACTICE_KEY));
  const lesson = inLesson();
  $('#practice-bar').hidden = !(practicing() || lesson) || hotSeat();
  $('#btn-practice-tips').hidden = lesson;
  if (lesson) {
    const L = ui.guided.lesson;
    $('#practice-label').replaceChildren(el('strong', {}, LESSONS[L].title), ' ', progressMarks(L, lessonState(store.get(LESSONS_KEY)).done));
  } else if (practicing()) {
    $('#practice-label').textContent = `${practiceLabel(pr.played)} ·`;
    $('#btn-practice-tips').textContent = ui.practiceTipsOff ? 'Tips off' : 'Tips on';
    $('#btn-practice-tips').setAttribute('aria-pressed', String(!ui.practiceTipsOff));
  }

  $('#cue').hidden = true;
  $('#btn-why').hidden = true;
  $('#btn-quiz-next').hidden = true;
  box.hidden = !text;
  if (lesson) renderCue(v, c);
  // A lesson keeps the row while others play, so the table doesn't jump.
  $('#cue-row').hidden = !lesson && box.hidden;
  if (!lesson && text) box.textContent = text;
  if (ui.guided && c?.moment) ui.guided.seen.add(c.moment);
}

/**
 * A lesson's line: a picture and a few words for this move (web/cue.js). "?" swaps them for the full
 * sentence. A question shows its label, then a tick or a cross with a short reason.
 */
function renderCue(v, c) {
  const box = $('#coach');
  const cueBox = $('#cue');
  let full = '';
  let parts = null;
  let label = '';
  let kind = '';
  if (ui.quiz) {
    const { q, answer } = ui.quiz;
    full = answer ? q.say : q.q;
    label = answer ? q.why : q.label;
    kind = answer ? (answer.right ? 'right' : 'wrong') : 'question';
    parts = answer ? mark(answer.right ? 'tick' : 'cross') : q.over ? picture([{ t: 'bid', bid: q.over }]) : null;
    const next = $('#btn-quiz-next');
    next.hidden = false;
    next.textContent = !answer?.right ? 'Skip' : quizNextLabel();
    next.classList.toggle('primary', !!answer?.right);
  } else if (c) {
    const g = ui.guided;
    if (g.cue?.at !== v.events.length) {
      g.cue = { ...lessonCue({ ...v, you: ui.me }, c.action, LOCAL_NAMES, g.ideas), at: v.events.length };
      g.open = false;
    }
    full = ui.whyAt === v.events.length ? ui.hintText : c.text;
    ({ label, kind } = g.cue);
    parts = picture(g.cue.pic);
  } else {
    box.hidden = true;
    return;
  }
  const open = !!ui.guided.open;
  box.textContent = full;
  box.hidden = !open;
  cueBox.hidden = open;
  cueBox.dataset.kind = kind;
  cueBox.replaceChildren(...[parts, el('span', { class: 'cue-label' }, label)].filter(Boolean));
  $('#btn-why').hidden = false;
  $('#btn-why').setAttribute('aria-expanded', String(open));
}

/** "?": the full sentence for this move, or the picture again. */
function openWhy(open = !ui.guided?.open) {
  if (!inLesson()) return;
  ui.guided.open = open;
  render();
  if (open) announce($('#coach').textContent);
}

/** One lesson: straight onto the table, under the standard rules so its teaching moments come up. */
function startLesson(i) {
  store.set(GUIDE_SEEN_KEY, '1');
  $('#guide-offer').hidden = true;
  if (ui.mode === 'online') leaveRoom();
  const L = LESSONS[i];
  ui.guided = { seen: new Set(), ideas: new Set(), lesson: i, cue: null, open: false, say: `${lessonLabel(i)}. ${L.intro.join(' ')}` };
  ui.whyAt = null;
  // newGame's dealer is the seed's planned one; startLocalHand takes it as given.
  startLocalHand({ seed: L.seed, dealer: L.dealer, rules: { ...DEFAULT_CONFIG }, humans: [0] });
  // A bot bids first: nothing has been read out yet, so say what the lesson is now.
  announce(ui.guided.say);
  ui.guided.say = '';
}

// ---------- a lesson's questions, answered on the table ----------

function startQuiz(lesson, k = 0) {
  const q = LESSONS[lesson].ask[k];
  clearTimeout(local.timer);
  ui.guided = { ...ui.guided, lesson, open: false, cue: null, say: '' };
  ui.quiz = { lesson, k, q, answer: null };
  ui.showLastTrick = false;
  ui.me = 0;
  ui.view = quizView(lesson, k);
  ui.hint = null;
  ui.selected = null;
  ui.allBids = false;
  ui.whyAt = null;
  ui.partnerSuit = 'H';
  lastEventCount = 0;
  lastAnnouncedTurn = null;
  render();
  announce(q.q);
}

/** A tap on a bid or a card: a tick, or a shake to try again. Either way, the short reason. */
function answerQuiz(action) {
  const { q } = ui.quiz;
  const right = answerOf(action) === q.options[q.right];
  const key = action.type === 'pass' ? 'pass' : `${action.type === 'bid' ? 'bid' : action.type === 'play' ? 'hand' : 'call'}:${action.bid ?? action.card}`;
  ui.quiz.answer = { right, key };
  ui.guided.open = false;
  render();
  announce(`${right ? 'Yes.' : 'Not that one.'} ${q.say}`);
}

const quizNextLabel = () => {
  const { lesson, k } = ui.quiz;
  if (LESSONS[lesson].ask[k + 1]) return 'Next';
  return lesson < LESSONS.length - 1 ? 'Next lesson' : 'Real hand';
};

function quizNext() {
  const { lesson, k } = ui.quiz;
  if (LESSONS[lesson].ask[k + 1]) return startQuiz(lesson, k + 1);
  ui.quiz = null;
  ui.guided = null;
  lastEventCount = 0;
  lastAnnouncedTurn = null;
  if (lesson < LESSONS.length - 1) return startLesson(lesson + 1);
  finishLessons();
  startLocalHand();
}

/** The last lesson is done: practice hands, with tips, come next. */
function finishLessons() {
  if (store.get(PRACTICE_KEY) == null) store.set(PRACTICE_KEY, '0');
}

/** The first lesson not yet done (all done: start again from the first). */
const startLessons = () => startLesson(lessonState(store.get(LESSONS_KEY)).next ?? 0);

function refreshGuideMenu() {
  $('#btn-guide').textContent = COURSE;
}

/** "Ready to play people?": what online play is like, from the constants the game really uses. */
function openReady() {
  store.set(READY_SEEN_KEY, '1');
  $('#ready-lines').replaceChildren(...readyLines().map((t) => el('li', {}, t)));
  $('#ready-dialog').showModal();
}

/** The player chose something else (a move, a new hand, Play bots): the start screen goes. */
function dismissGuideOffer() {
  if (!start.isOpen()) return;
  store.set(GUIDE_SEEN_KEY, '1');
  start.close();
  render();
  scheduleLocal(); // the bots were waiting for this choice
}

/** "Rematch? 2 of 3 ready · Ana and Bo are in": names as the table already shows them. */
function rematchText() {
  const r = ui.rematch;
  if (!r) return '';
  const single = r.in.length === 1 && r.in[0] !== ui.me;
  const who = r.in.length ? ` · ${joinNames(r.in)} ${single ? 'is' : 'are'} in` : '';
  return `Play again? ${r.in.length} of ${r.of.length} ready${who}. It starts when everyone here says yes.`;
}

/** "Your play": made as declarer, won as partner, beaten as defender, and the rest, from this device's history. */
function statsEl(st, sign) {
  if (!st) return '';
  const row = (label, value, title) => el('div', { title }, el('dt', {}, label), el('dd', {}, value));
  const rows = [
    row('Hands won', countText(st.wins, st.hands), 'Rated hands your side won'),
    st.declarer.of ? row('As declarer', `made ${countText(st.declarer.n, st.declarer.of)}`, 'Contracts you won the auction for and made') : '',
    st.partner.of ? row('As partner', `won ${countText(st.partner.n, st.partner.of)}`, "Hands where your card was called and your side made it") : '',
    st.defender.of ? row('Defending', `beat ${countText(st.defender.n, st.defender.of)}`, 'Contracts you defended against and beat') : '',
    st.declaringOld.of ? row('Declaring side', `won ${countText(st.declaringOld.n, st.declaringOld.of)}`, 'Older hands, from before declarer and partner were told apart') : '',
    row('Average change', sign(st.avgDelta), 'Rating change per rated hand, on average'),
    st.best ? row('Best hand', el('span', {}, sign(Math.round(st.best.delta)), ' · ', bidLabel(st.best.bid)), 'Your biggest gain from one hand') : '',
    st.botHands ? row('Bot played', `${plural(st.botHands, 'hand')}`, 'Hands where the bot made a move for you (timed out or away): not counted in the figures above') : '',
  ];
  return el('div', { class: 'profile-stats', 'data-stats': '' }, el('h3', { class: 'result-h' }, 'Your play'), el('dl', {}, rows));
}

function openProfile() {
  const history = readHistory(store.get(HISTORY_KEY));
  const sum = summarize(history);
  const body = $('#profile-body');
  body.dataset.local = sum ? '1' : '';
  if (!sum) {
    body.replaceChildren(
      el('p', {}, 'No rating yet.'),
      el('p', { class: 'muted' }, 'Your rating starts at 1200 and changes after online hands with at least two people. Making high contracts, and winning by more tricks, earns more. It belongs to this device: there is no account.'),
    );
  } else {
    const sp = sparkline(history);
    const sign = (d) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0');
    const provisional = sum.games < PROVISIONAL_GAMES;
    body.replaceChildren(
      el(
        'div',
        { class: 'profile-head' },
        el('span', { class: 'profile-rating' }, String(sum.rating), provisional ? el('span', { class: 'profile-prov', title: `Settles after ${PROVISIONAL_GAMES} rated hands` }, '?') : ''),
        el(
          'span',
          { class: 'profile-facts' },
          `${plural(sum.games, 'rated hand')}`,
          el('br'),
          provisional ? `New: settles after ${PROVISIONAL_GAMES}` : `Best ${sum.best}`,
        ),
      ),
      sp
        ? el('figure', { class: 'profile-spark' }, svgSpark(sp, history.length), el('figcaption', { class: 'muted' }, `Last ${history.length} rated hands: ${sum.start} → ${sum.rating} (${sign(sum.change)})`))
        : '',
      statsEl(stats(history), sign),
      el('h3', { class: 'result-h' }, 'Recent hands'),
      el(
        'ol',
        { class: 'profile-recent' },
        history
          .slice(-10)
          .reverse()
          .map((e) =>
            el(
              'li',
              { class: e.won ? 'won' : 'lost' },
              el('span', {}, e.won ? 'Won' : 'Lost', ' · ', bidLabel(e.bid), e.declaring ? ' (declaring)' : ' (defending)'),
              el('strong', { class: 'profile-delta' }, sign(e.delta)),
            ),
          ),
      ),
      el('p', { class: 'muted' }, 'Kept on this device only. Clearing the site\'s data starts you again at 1200.'),
    );
  }
  $('#profile-dialog').showModal();
  loadLeaderboard();
}

// ---------- leaderboard (opt-in, by nickname) and reports ----------

const postJSON = async (path, body) => {
  const res = await fetch(`${apiBase()}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};

async function loadLeaderboard() {
  const box = $('#leaderboard');
  try {
    const [boardRes, me] = await Promise.all([fetch(`${apiBase()}/api/leaderboard`).then((r) => r.json()), postJSON('/api/leaderboard/me', { pid: playerId() })]);
    const mine = me.status === 200 ? me.data : { listed: false };
    showServerRating(mine);
    renderLeaderboard(boardRes.board || [], mine, '', boardRes.weekly || null);
  } catch {
    box.hidden = true; // offline: the rest of the profile still works
  }
}

/**
 * No history on this device (it predates My profile, or storage was cleared) but the server has a
 * rating for it: show that instead of "No rating yet". History starts from the next rated hand.
 */
function showServerRating(me) {
  const body = $('#profile-body');
  if (body.dataset.local === '1' || !Number.isFinite(me.rating) || !me.games) return;
  const provisional = me.games < PROVISIONAL_GAMES;
  body.replaceChildren(
    el(
      'div',
      { class: 'profile-head' },
      el('span', { class: 'profile-rating' }, String(me.rating), provisional ? el('span', { class: 'profile-prov', title: `Settles after ${PROVISIONAL_GAMES} rated hands` }, '?') : ''),
      el('span', { class: 'profile-facts' }, plural(me.games, 'rated hand'), el('br'), provisional ? `New: settles after ${PROVISIONAL_GAMES}` : 'Established'),
    ),
    el('p', { class: 'muted' }, 'Your history starts from your next rated hand on this device.'),
  );
}

function renderLeaderboard(board, me, note = '', weekly = null) {
  const box = $('#leaderboard');
  const nickInput = el('input', { id: 'board-nick', maxlength: '20', autocomplete: 'nickname', value: me.nick || store.get('fb-name') || '' });
  const join = async (listed) => {
    const r = await postJSON('/api/leaderboard/me', { pid: playerId(), nick: nickInput.value, listed });
    if (!r.data.ok) return renderLeaderboard(board, me, r.data.error || 'Could not save that.', weekly);
    loadLeaderboard();
  };
  const reportRow = (e) => {
    const sel = el('select', { 'aria-label': `Why report ${e.nick}?` }, ['offensive', 'impersonation', 'spam', 'other'].map((r) => el('option', { value: r }, r[0].toUpperCase() + r.slice(1))));
    const send = el('button', { type: 'button' }, 'Send report');
    const form = el('span', { class: 'board-report-form' }, sel, send);
    send.onclick = async () => {
      const r = await postJSON('/api/report', { nick: e.nick, reason: sel.value });
      form.replaceChildren(r.status === 429 ? r.data.error || 'Too many reports.' : r.data.ok ? 'Thanks: reported.' : r.data.error || 'Could not send.');
    };
    return form;
  };
  box.replaceChildren(
    el('h3', { class: 'result-h' }, 'Leaderboard'),
    me.listed
      ? el('p', {}, `You're on the board as `, el('strong', {}, me.nick), '. ', el('button', { type: 'button', class: 'link', onclick: () => join(false) }, 'Leave the board'))
      : el(
          'div',
          { class: 'board-join' },
          el('label', {}, 'Nickname ', nickInput),
          el('button', { type: 'button', onclick: () => join(true) }, 'Join the leaderboard'),
          el('p', { class: 'muted' }, `Optional. Shows only your nickname and rating, once you've played ${PROVISIONAL_GAMES} rated hands.`),
        ),
    note ? el('p', { class: 'message', role: 'status' }, note) : '',
    // All time, or this week (rating gained since Monday, UTC).
    weekly
      ? el(
          'div',
          { class: 'board-tabs', role: 'group', 'aria-label': 'Which board' },
          [
            ['all', 'All time'],
            ['week', 'This week'],
          ].map(([v, label]) =>
            el('button', { type: 'button', 'data-board': v, 'aria-pressed': String(boardView() === v), onclick: () => (store.set('fb-board-view', v), renderLeaderboard(board, me, note, weekly)) }, label),
          ),
        )
      : '',
    el('p', {}, el('a', { class: 'link', href: 'ladder.html' }, 'See the whole ladder')),
    boardView() === 'week' && weekly ? weeklyEl(weekly, me, reportRow) : '',
    boardView() === 'week' && weekly
      ? ''
      : board.length
      ? el(
          'ol',
          { class: 'board-list' },
          board.map((e) => {
            const mine = me.listed && e.nick === me.nick;
            const li = el('li', { class: mine ? 'me' : '' }, el('span', { class: 'board-rank' }, String(e.rank)), el('span', { class: 'board-nick' }, e.nick), el('strong', {}, String(e.rating)));
            if (!mine) {
              const btn = el('button', { type: 'button', class: 'link board-report', 'aria-label': `Report ${e.nick}` }, 'Report');
              btn.onclick = () => btn.replaceWith(reportRow(e));
              li.append(btn);
            }
            return li;
          }),
        )
      : el('p', { class: 'muted' }, 'Nobody on the board yet.'),
  );
  box.hidden = false;
}

const boardView = () => (store.get('fb-board-view') === 'week' ? 'week' : 'all');

/** This week's board: rating gained since Monday (UTC), and last week's top three. */
function weeklyEl(weekly, me, reportRow) {
  const gain = (g) => (g > 0 ? `+${g}` : g < 0 ? `−${-g}` : '±0');
  const rows = weekly.board || [];
  return el(
    'div',
    { class: 'board-weekly', 'data-weekly': '' },
    rows.length
      ? el(
          'ol',
          { class: 'board-list' },
          rows.map((e) => {
            const mine = me.listed && e.nick === me.nick;
            const li = el(
              'li',
              { class: mine ? 'me' : '' },
              el('span', { class: 'board-rank' }, String(e.rank)),
              el('span', { class: 'board-nick' }, e.nick),
              el('strong', {}, gain(e.gain)),
              el('span', { class: 'muted board-hands' }, plural(e.hands, 'hand')),
            );
            if (!mine) {
              const btn = el('button', { type: 'button', class: 'link board-report', 'aria-label': `Report ${e.nick}` }, 'Report');
              btn.onclick = () => btn.replaceWith(reportRow(e));
              li.append(btn);
            }
            return li;
          }),
        )
      : el('p', { class: 'muted' }, `Nobody yet this week. A place needs ${WEEKLY_MIN_HANDS} rated hands since Monday (UTC).`),
    weekly.lastWeek?.length
      ? el('p', { class: 'muted board-last' }, `Last week: ${weekly.lastWeek.map((e) => `${e.rank}. ${e.nick} ${gain(e.gain)}`).join(', ')}`)
      : '',
  );
}

/** The sparkline as inline SVG, described for screen readers. */
function svgSpark(sp, n) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 280 64');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Rating over the last ${n} rated hands, from ${sp.first} to ${sp.last}; lowest ${sp.min}, highest ${sp.max}.`);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', sp.d);
  path.setAttribute('class', 'spark-line');
  svg.append(path);
  return svg;
}

function openHelp() {
  const cfg = ui.mode === 'online' && ui.config ? ui.config : readConfig();
  const t = cfg.washThreshold ?? 4;
  const wash = {
    optional: `Wash: a player with ${t} or fewer points may ask for a reshuffle before the first bid.`,
    auto: `Wash: any deal where a hand has ${t} or fewer points is reshuffled automatically.`,
    off: 'Wash: off. Every deal is played.',
  }[cfg.washRule];
  $('#help-house-rules').replaceChildren(
    el('li', {}, wash, cfg.washRule === 'off' ? '' : ' Points: ace 4, king 3, queen 2, jack 1, plus 1 for each card over four in a suit.'),
    el('li', {}, cfg.trumpMustBeBroken ? 'Trumps must be broken before they can be led.' : 'Trumps may be led at any time.'),
    el('li', {}, cfg.noTrumpLeader === 'left' ? 'In no-trump, the player left of the declarer leads first, as in suit contracts.' : 'In no-trump, the declarer leads first.'),
    el('li', {}, cfg.allowCallOwnCard ? 'The declarer may call their own card and play alone, one against three.' : 'The declarer must call a card held by someone else.'),
    el('li', {}, cfg.revealWhenDefendersNeedOne
      ? 'A hidden partner is revealed automatically once the defenders need just one more trick to win.'
      : 'The partner stays hidden until the called card is played.'),
    el('li', {}, cfg.scoring === 'points'
      ? 'Scoring: a made contract earns each of the declaring side 1, 2, 4, 8, 16, 32 or 64 points for bids of 1 to 7. A defeated one earns each defender points on the same scale for each trick short (1 short = 1, 2 short = 2, 3 short = 4…).'
      : 'Scoring: each player on the winning side gets one hand won.'),
    el('li', {}, (ui.mode === 'online' ? ui.match?.length : cfg.matchLength) === 0
      ? 'Matches: no end; the table keeps a running tally.'
      : `Matches: ${ui.mode === 'online' ? ui.match?.length ?? 4 : cfg.matchLength} scored hands (washes don't count). The highest total wins, and ties share the win.`),
  );
  const secs = ui.mode === 'online' ? ui.table?.turnSecs ?? cfg.turnSecs ?? OLD_SERVER_SECS : cfg.turnSecs ?? TURN_SECS_DEFAULT;
  $('#help-dialog').querySelector('[data-rule="turn-clock"]').textContent = `${
    secs ? `You have ${secs} seconds for each move, then the bot makes it for you; after two in a row it plays your seat until you tap “I'm back”.` : 'There is no time limit for a move at this table.'
  } Empty seats are played by bots.`;
  $('#help-dialog').querySelector('[data-rule="trump"]').hidden = !cfg.trumpMustBeBroken;
  $('#help-dialog').querySelector('[data-rule="ntlead"]').textContent =
    cfg.noTrumpLeader === 'left' ? 'The player left of the declarer leads first.' : 'The player left of the declarer leads first. In no-trump, the declarer leads.';
  $('#help-dialog').showModal();
}
$('#btn-help').addEventListener('click', openHelp);
$('#btn-profile').addEventListener('click', openProfile);
$('#btn-handoff').addEventListener('click', takeSeat);
$('#btn-read-hand').addEventListener('click', () => announce(describeHand(ui.view ? ui.view.hand : [])));
$('#btn-describe').addEventListener('click', () => announce(describeTable()));
$('#btn-hint').addEventListener('click', showHint);
$('#opt-four-colour').addEventListener('change', (e) => {
  prefs.fourColour = e.target.checked;
  store.set('fb-four-colour', prefs.fourColour ? '1' : '0');
  applyPrefs();
});
$('#opt-confirm').addEventListener('change', (e) => {
  prefs.confirmPlay = e.target.checked;
  store.set('fb-confirm-play', prefs.confirmPlay ? '1' : '0');
  ui.selected = null;
  render();
});
$('#opt-coach').addEventListener('change', (e) => {
  prefs.coach = e.target.checked;
  store.set('fb-coach', prefs.coach ? '1' : '0');
  render();
});
$('#opt-turn-cue').addEventListener('change', (e) => {
  prefs.turnCue = e.target.checked;
  store.set('fb-turn-cue', prefs.turnCue ? '1' : '0');
  if (prefs.turnCue) {
    unlockAudio();
    turnCue(); // a sample, so you know what it sounds like
  }
});
$('#conn-banner-retry').addEventListener('click', () => {
  online.retry = 0;
  clearTimeout(online.timer);
  setConn('Reconnecting…', { lost: true });
  online.connect();
});
applyPrefs();

// A time per move chosen on purpose is kept on this device; anyone who never chose gets the default.
const TURN_KEY = 'fb-turn-secs';
if ([...$('#opt-turn').options].some((o) => o.value === store.get(TURN_KEY))) $('#opt-turn').value = store.get(TURN_KEY);
$('#opt-turn').addEventListener('change', (e) => store.set(TURN_KEY, e.target.value));

$('#online-form').addEventListener('submit', async (e) => {
  const choice = e.submitter?.value;
  if (choice === 'cancel') return;
  e.preventDefault();
  const name = tidyName($('#online-name').value);
  if (!name) return ($('#online-error').textContent = 'Please enter a name.');
  if (isBlockedName(name)) return ($('#online-error').textContent = `Please choose another name. Others would see “${FALLBACK_NAME}”.`);
  store.set('fb-name', name);
  const err = (msg) => ($('#online-error').textContent = msg);
  if (!navigator.onLine) return err(OFFLINE_ONLINE);
  try {
    if (choice === 'quick') {
      const res = await fetch(`${apiBase()}/api/quickmatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rating: myRating(), provisional: myProvisional(), pid: playerId() }) });
      if (res.status === 429) return err((await res.json().catch(() => ({}))).error || 'Too many tables opened. Try again later.');
      if (!res.ok) return err(res.status === 404 ? 'Quick match is not available right now. Create a room instead.' : `Could not find a game (${res.status}).`);
      const { code, opened, gap } = await res.json();
      $('#online-dialog').close();
      joinRoom(code, name);
      ui.quickNote = opened
        ? 'New quick table: players near your rating can join, and the range widens while you wait.'
        : `Matched with a table ${gap ? `about ${gap} points from` : 'at'} your rating.`;
    } else if (choice === 'create') {
      const res = await fetch(`${apiBase()}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ listed: $('#online-listed').checked, pid: playerId() }) });
      if (res.status === 429) return err((await res.json().catch(() => ({}))).error || 'Too many rooms created. Try again later.');
      if (!res.ok) return err(`Could not create a room (${res.status}).`);
      const { code } = await res.json();
      $('#online-dialog').close();
      joinRoom(code, name, { created: true });
    } else {
      const code = $('#online-code').value.trim().toUpperCase();
      if (!CODE_RE.test(code)) return err('Room codes are 5 letters/numbers.');
      const exists = await online.roomExists(code);
      if (exists?.limited) return err(exists.limited);
      if (exists === false) return err('No room with that code.');
      if (exists === null) return err(navigator.onLine ? UNREACHABLE : OFFLINE_ONLINE);
      $('#online-dialog').close();
      joinRoom(code, name);
    }
  } catch {
    err(navigator.onLine ? UNREACHABLE : OFFLINE_ONLINE);
  }
});

if (start.canShare()) $('#btn-copy').textContent = 'Invite friends';
$('#btn-copy').addEventListener('click', async () => {
  if ((await start.share(online.code)) === 'copied') setConn('Invite link copied.');
});
$('#btn-stand').addEventListener('click', () => {
  online.autoSitDone = true; // stood up on purpose: don't sit back down by ourselves,
  store.set(`fb-watching-${online.code}`, '1'); // not even after a reload
  online.send({ t: 'stand' });
});
$('#btn-leave').addEventListener('click', () => {
  leaveRoom();
  start.show();
});

// ---------- installable app: offline cache, updates, and the iOS "Add to Home Screen" hint ----------

const OFFLINE_ONLINE = "You're offline. Online rooms need a connection; the bots still play offline.";
// navigator.onLine can say "online" with no working connection, so a failed request says this instead.
const UNREACHABLE = "Can't reach the room server. Are you offline? The bots still play without a connection.";

/** The update is only offered between hands (never while one is being played), and never blocks play. */
function renderUpdate() {
  const handInProgress = !!ui.view && ui.view.phase !== 'done';
  const show = updates.ready && !handInProgress;
  $('#btn-update').hidden = !show;
  if (show && !updates.announced) {
    updates.announced = true;
    announce('An update is ready. Reload it from the menu when you like.');
  }
  $('#btn-menu').classList.toggle('has-news', show || !$('#install-hint').hidden);
}
$('#btn-update').addEventListener('click', () => location.reload()); // any load from now on is the new version

// Secure contexts only (https, or localhost in development). The worker never caches room-server calls.
if ('serviceWorker' in navigator && window.isSecureContext) {
  // A page nobody has touched reloads itself; otherwise the menu offers it between hands, and the next
  // visit is the new version anyway.
  watchForUpdate({ online: () => ui.mode === 'online', later: () => ((updates.ready = true), renderUpdate()) });
  navigator.serviceWorker
    .register('sw.js')
    .then((reg) => document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {})))
    .catch(() => {
      /* offline play just won't be available */
    });
}

$('#install-hint').hidden = !shouldShowInstallHint({
  userAgent: navigator.userAgent,
  platform: navigator.platform,
  maxTouchPoints: navigator.maxTouchPoints,
  standalone: navigator.standalone === true,
  displayStandalone: matchMedia('(display-mode: standalone)').matches,
  dismissed: store.get('fb-install-hint') === 'dismissed',
});
$('#btn-install-dismiss').addEventListener('click', () => {
  store.set('fb-install-hint', 'dismissed');
  $('#install-hint').hidden = true;
  renderUpdate();
  $('#btn-menu').focus();
});
renderUpdate();

/** Hold or release the screen wake lock to match shouldKeepAwake(). Silently does nothing without the API. */
function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  const want = shouldKeepAwake({ phase: ui.view?.phase ?? null, handoff: ui.handoffTo != null, visible: document.visibilityState === 'visible' });
  if (want && !wake.lock && !wake.pending) {
    wake.pending = true;
    navigator.wakeLock
      .request('screen')
      .then((lock) => {
        wake.lock = lock;
        lock.addEventListener('release', () => (wake.lock = null));
        if (!shouldKeepAwake({ phase: ui.view?.phase ?? null, handoff: ui.handoffTo != null, visible: document.visibilityState === 'visible' })) lock.release();
      })
      .catch(() => {})
      .finally(() => (wake.pending = false));
  } else if (!want && wake.lock) {
    wake.lock.release().catch(() => {});
  }
}
// The browser drops the lock when the app is hidden; take it back on return if a hand is still on.
document.addEventListener('visibilitychange', syncWakeLock);

// iOS Home Screen apps can keep a stale layout after rotating, about 80 pt short, with the wrong safe-area
// insets (WebKit bug 322083). Nudging the viewport tag makes Safari lay the page out again. This runs only
// in the installed app, and only for 50 ms after a rotation.
if (navigator.standalone === true) {
  const viewport = document.querySelector('meta[name="viewport"]');
  const original = viewport.content;
  const relayout = () => {
    viewport.content = `${original}, maximum-scale=1.0001`;
    setTimeout(() => (viewport.content = original), 50);
  };
  if (screen.orientation) screen.orientation.addEventListener('change', relayout);
  else addEventListener('orientationchange', relayout);
}

// Online play while offline: say so plainly, and reconnect as soon as the connection is back.
addEventListener('offline', () => ui.mode === 'online' && setConn("You're offline. We'll reconnect when you're back.", { lost: true }));
// (#conn-status and #online-error are live regions, so these messages are read out as they appear.)
addEventListener('online', () => {
  if (ui.mode !== 'online') return;
  if (online.ws?.readyState === WebSocket.OPEN) return checkConnection(); // may have survived, or may be dead: ping
  online.retry = 0;
  setConn('Reconnecting…', { lost: true });
  online.connect();
});

// Start: a room in the URL (an invite link, a reload, a notification) goes straight there; a friend
// with no name yet types one first. Otherwise the start screen.
const roomParam = (new URL(location.href).searchParams.get('room') || '').toUpperCase();
start.init({
  store,
  apiBase,
  playerId,
  roomExists: (code) => online.roomExists(code),
  join: joinRoom,
  ui,
  code: () => online.code,
  nameOf,
  announce,
  render: () => render(),
  send: (msg) => online.send(msg),
  deal: dealOnline,
  // The room's maker sends its rules with the first deal, so their page deals first.
  isMaker: () => roomRules.changed,
  connected: () => online.ws?.readyState === WebSocket.OPEN,
  handInProgress: () => handInProgress() || !!ui.guided,
  continueHand: continueLocal,
  playBots: () => (dismissGuideOffer()),
  learn: () => startLessons(),
  pause: () => clearTimeout(local.timer),
  leaveRoom,
});
startLocalHand();
refreshGuideMenu();
$('#btn-home').addEventListener('click', () => (setMenu(false), start.show()));
$('#btn-why').addEventListener('click', () => openWhy());
$('#btn-quiz-next').addEventListener('click', quizNext);
$('#btn-guide').addEventListener('click', () => (setMenu(false), startLessons()));
if (!CODE_RE.test(roomParam)) start.show();
else if (store.get('fb-name')) {
  joinRoom(roomParam, store.get('fb-name'));
  // A link to a room that has closed: say so now, rather than after a few failed reconnects.
  online.roomExists(roomParam).then((exists) => {
    if (exists !== false || online.code !== roomParam || ui.mode !== 'online') return;
    leaveRoom();
    start.show({ note: `No room ${roomParam}.` });
  });
} else start.show({ invite: roomParam });
render();
