// Playing with friends: the start screen over the table, and a room's waiting room until the first deal
// (code, share button, QR code, and a countdown once four people are sitting). app.js owns the game and
// the connection and hands what's needed to init(); nothing here knows the rules.

import { tidyName, isBlockedName, FALLBACK_NAME } from '../engine/names.js';
import { qrPath } from './qr.js';

export const HAND_KEY = 'fb-local-hand'; // a bot hand in progress, on this device only
const LAST_ROOM_KEY = 'fb-last-room';
const LAST_ROOM_MS = 24 * 60 * 60 * 1000; // the server drops an idle room after a day
export const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
export const COUNTDOWN_MS = 5000;
// "Wait" travels as a reaction, which the live room server already passes to everyone between hands
// (so no server change). The waiting room has no reactions of its own, so it can't be mistaken.
export const WAIT_REACT = 2;

/** A room code from what was typed or pasted: a whole invite link works, as does "ab cde". */
export function parseCode(text) {
  const t = String(text ?? '').trim();
  const link = /[?&]room=([a-z0-9]{5})(?![a-z0-9])/i.exec(t);
  if (link) return link[1].toUpperCase();
  if (/[/:?=]/.test(t)) return ''; // some other link, or one still being typed
  return t.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 5);
}

/** What's shared: short, with the code and the link (the link carries the code only, never who you are). */
export const inviteText = (code) => `Floating Bridge, room ${code}`;
export function inviteUrl(code, href) {
  const url = new URL(href);
  url.search = `?room=${code}`;
  url.hash = '';
  return url.toString();
}

/** Who's where: the countdown starts again, or stops, whenever this changes. Null: not four people. */
export function lineUp(roster) {
  return roster?.length === 4 && roster.every((r) => r.human && r.connected && !r.idle) ? JSON.stringify(roster.map((r) => r.name)) : null;
}

/**
 * When a seated page sends the deal: the room's maker as the count ends (the room takes its rules from
 * them), everyone else a moment later, in seat order, in case that phone is asleep. The server deals
 * once: it refuses a second "start" while a hand is on.
 */
export const dealDelay = (seat, maker) => (maker ? 0 : 500 + 600 * seat);

/** The saved bot hand, if it looks like one. */
export function readHand(raw) {
  try {
    const h = JSON.parse(raw);
    const ok = h && h.state?.hands?.length === 4 && typeof h.state.phase === 'string' && h.match?.tally?.length === 4 && Array.isArray(h.humans) && Number.isInteger(h.dealer);
    return ok ? h : null;
  } catch {
    return null;
  }
}

// ---------- the page ----------

let api = null;
const $ = (sel) => document.querySelector(sel);
const node = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  n.append(...children.flat(Infinity).filter((c) => c != null && c !== ''));
  return n;
};
const icon = (paths) => {
  const s = node('span', { class: 'start-icon', 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 24 24" focusable="false">${paths}</svg>`;
  return s;
};
// Original glyphs on a 24-unit grid.
const PEOPLE = '<circle cx="12" cy="4.5" r="3"/><circle cx="12" cy="19.5" r="3"/><circle cx="4.5" cy="12" r="3"/><circle cx="19.5" cy="12" r="3"/>';
const SHARE = '<path d="M12 15V4M7.5 8L12 3.5 16.5 8M7 11H5v10h14V11h-2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>';

export const canShare = () => typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;

/** Share the invite: the phone's share sheet, else copy the link and code. Returns what happened. */
export async function share(code) {
  const url = inviteUrl(code, location.href);
  if (canShare()) {
    try {
      await navigator.share({ title: 'Floating Bridge', text: inviteText(code), url });
      return 'shared';
    } catch (e) {
      if (e?.name === 'AbortError') return 'closed'; // closed the sheet: nothing to do
    }
  }
  try {
    await navigator.clipboard.writeText(`${inviteText(code)}\n${url}`);
    return 'copied';
  } catch {
    prompt('Copy this invite link:', url);
    return 'shown';
  }
}

export const isOpen = () => !$('#guide-offer').hidden;
export function close() {
  $('#guide-offer').hidden = true;
}

export const clearHand = () => api.store.set(HAND_KEY, '');
export const savedHand = () => readHand(api.store.get(HAND_KEY));
export const rememberRoom = (code) => api.store.set(LAST_ROOM_KEY, JSON.stringify({ code, at: Date.now() }));
function lastRoom() {
  try {
    const r = JSON.parse(api.store.get(LAST_ROOM_KEY));
    return CODE_RE.test(r?.code) && Date.now() - r.at < LAST_ROOM_MS ? r.code : null;
  } catch {
    return null;
  }
}

const screen = { invite: null, asName: false, busy: false, tried: '', shown: 0 };

function note(text = '', { bots = false } = {}) {
  const p = $('#start-note');
  p.textContent = text;
  p.hidden = !text;
  // When friends can't be reached, the bots are the thing to tap.
  $('#btn-guide-skip').classList.toggle('primary', bots);
}

/** The name to play under, or null after saying why (and putting the cursor there). */
function takeName() {
  const field = $('#start-name');
  const name = tidyName(field.hidden ? api.store.get('fb-name') : field.value);
  if (name && !isBlockedName(name)) {
    api.store.set('fb-name', name);
    return name;
  }
  field.hidden = false;
  $('#start-as').hidden = true;
  note(name ? `Please choose another name. Others would see “${FALLBACK_NAME}”.` : 'Your name first ✎');
  field.focus();
  return null;
}

const OFFLINE = "You're offline. Play bots.";
const UNREACHABLE = "Can't reach the room server. Play bots.";

async function playWithFriends() {
  if (screen.busy) return;
  const name = takeName();
  if (!name) return;
  if (!navigator.onLine) return note(OFFLINE, { bots: true });
  screen.busy = true;
  $('#start-friends').setAttribute('aria-busy', 'true');
  note();
  const shown = screen.shown;
  try {
    const res = await fetch(`${api.apiBase()}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ listed: false, pid: api.playerId() }) });
    if (!res.ok) {
      const why = res.status === 429 ? (await res.json().catch(() => ({}))).error || 'Too many rooms created. Try again later.' : UNREACHABLE;
      return note(why, { bots: true });
    }
    const { code } = await res.json();
    if (isOpen() && shown === screen.shown) api.join(code, name, { created: true }); // not if they've since chosen something else
  } catch {
    note(navigator.onLine ? UNREACHABLE : OFFLINE, { bots: true });
  } finally {
    screen.busy = false;
    $('#start-friends').removeAttribute('aria-busy');
  }
}

async function joinCode(code) {
  if (screen.busy) return;
  if (!CODE_RE.test(code)) return note(code.length === 5 ? `No room ${code}.` : 'Codes have 5 letters or numbers.');
  const name = takeName();
  if (!name) {
    $('#start-join').hidden = !!screen.invite;
    return;
  }
  if (!navigator.onLine) return note(OFFLINE, { bots: true });
  screen.busy = true;
  note();
  try {
    const exists = await api.roomExists(code);
    if (exists?.limited) return note(exists.limited, { bots: true });
    if (exists === false) {
      show({ note: `No room ${code}.` });
      $('#start-code').value = code;
      return $('#start-code').focus();
    }
    if (exists === null) return note(navigator.onLine ? UNREACHABLE : OFFLINE, { bots: true });
    api.join(code, name);
  } finally {
    screen.busy = false;
  }
}

function codeTyped() {
  const field = $('#start-code');
  const code = parseCode(field.value);
  if (!code) return;
  field.value = code;
  $('#start-join').hidden = true;
  if (code.length < 5) {
    screen.tried = '';
    return note();
  }
  if (code !== screen.tried) {
    screen.tried = code;
    joinCode(code); // the fifth letter joins by itself
  }
}

/** The start screen; with `invite`, only what a friend with no name yet needs: the code, a name, Join. */
export function show({ invite = null, note: text = '' } = {}) {
  api.pause(); // the bots wait while you choose
  screen.invite = invite;
  screen.tried = '';
  screen.shown += 1;
  const name = tidyName(api.store.get('fb-name'));
  const going = !invite && (api.handInProgress() || !!savedHand());
  $('#start-code-big').textContent = invite ?? '';
  $('#start-code-big').hidden = !invite;
  $('#start-name').value = name;
  $('#start-name').hidden = !!name && !invite;
  $('#start-as').textContent = `${name} ✎`;
  $('#start-as').setAttribute('aria-label', `Playing as ${name}. Change name`);
  $('#start-as').hidden = !name || !!invite;
  $('#start-friends').hidden = !!invite;
  $('#start-go').hidden = !invite;
  $('#start-code-row').hidden = !!invite;
  $('#start-more').hidden = !!invite;
  $('#start-code').value = '';
  $('#start-join').hidden = true;
  $('#btn-guide-skip').textContent = going ? 'Continue hand' : 'Play bots';
  $('#start-back').hidden = true;
  note(text || (navigator.onLine ? '' : OFFLINE), { bots: !navigator.onLine });
  $('#guide-offer').hidden = false;
  api.render();
  if (invite) $('#start-name').focus();
  else offerLastRoom(screen.shown);
}

/** "Back to ABCDE": only if this device's last room is still there. */
async function offerLastRoom(shown) {
  const code = lastRoom();
  if (!code || !navigator.onLine) return;
  const exists = await api.roomExists(code);
  if (exists === false) api.store.set(LAST_ROOM_KEY, '');
  if (exists !== true || shown !== screen.shown || !isOpen()) return;
  $('#start-back').replaceChildren('↩ Back to ', node('strong', {}, code));
  $('#start-back').setAttribute('data-code', code);
  $('#start-back').hidden = false;
}

export function init(deps) {
  api = deps;
  $('#start-friends').replaceChildren(icon(PEOPLE), 'Play with friends');
  $('#start-friends').addEventListener('click', playWithFriends);
  $('#start-go').addEventListener('click', () => joinCode(screen.invite));
  $('#start-back').addEventListener('click', () => {
    const name = takeName();
    if (name) api.join($('#start-back').dataset.code, name);
  });
  $('#start-code').addEventListener('input', codeTyped);
  $('#start-code').addEventListener('keydown', (e) => e.key === 'Enter' && joinCode(parseCode(e.target.value)));
  $('#start-join').addEventListener('click', () => joinCode(parseCode($('#start-code').value)));
  $('#start-name').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const code = screen.invite ?? parseCode($('#start-code').value);
    if (code.length === 5) joinCode(code);
    else playWithFriends();
  });
  // A name put right on the start screen is kept, whatever is tapped next.
  $('#start-name').addEventListener('change', (e) => {
    const name = tidyName(e.target.value);
    if (name && !isBlockedName(name)) api.store.set('fb-name', name);
  });
  $('#start-as').addEventListener('click', () => {
    $('#start-as').hidden = true;
    $('#start-name').hidden = false;
    $('#start-name').focus();
  });
  $('#btn-guide-skip').addEventListener('click', () => (api.handInProgress() || savedHand() ? api.continueHand() : api.playBots()));
  $('#btn-guide-start').addEventListener('click', () => api.learn());
}

// ---------- the waiting room ----------

/** Before a friend room's first deal. (Quick tables keep their own panel and deal by themselves.) */
export const isWaiting = () => api?.ui.mode === 'online' && !!api.ui.roster && !api.ui.view && !api.ui.table?.quick;

const count = { key: null, due: 0, held: '', timer: null, tick: null };
let copiedUntil = 0;
let arrived = false; // just joined: see onState
const qrCache = new Map();

function resetCount() {
  clearTimeout(count.timer);
  clearInterval(count.tick);
  Object.assign(count, { key: null, due: 0, held: '' });
  copiedUntil = 0;
}

/** Leaving or joining a room. */
export function newRoom() {
  resetCount();
  arrived = true;
}

const secondsLeft = () => Math.max(0, Math.ceil((count.due - Date.now()) / 1000));
const countText = () => (secondsLeft() ? String(secondsLeft()) : '…');

/** A new state from the room: start, keep or cancel the countdown. */
export function onState(m) {
  // Arriving in a new waiting room from a button that has now gone: keyboards carry on from Share.
  if (arrived) {
    arrived = false;
    setTimeout(() => (document.activeElement === document.body || !document.activeElement) && $('[data-key="share"]')?.focus({ preventScroll: true }), 0);
  }
  const key = m.view || m.table?.quick ? null : lineUp(m.roster);
  if (key === count.key) return;
  const cancelled = count.key && !count.held && !m.view;
  resetCount();
  if (!key) {
    if (cancelled) api.announce('Countdown stopped.');
    return;
  }
  count.key = key;
  count.due = Date.now() + COUNTDOWN_MS;
  if (m.you !== null) {
    const after = COUNTDOWN_MS + dealDelay(m.you, api.isMaker());
    const sendAt = Date.now() + after;
    count.timer = setTimeout(() => {
      // Very late means this phone slept through it: someone else has dealt, or the table has moved on.
      if (count.key !== key || count.held || !isWaiting() || api.ui.me === null || Date.now() - sendAt > 2000) return;
      if (api.connected()) api.deal();
    }, after);
  }
  count.tick = setInterval(() => {
    for (const n of document.querySelectorAll('[data-countdown]')) n.textContent = countText();
  }, 200);
  api.announce(`Four players. Dealing in ${COUNTDOWN_MS / 1000} seconds.${m.you !== null ? ' Wait button to hold.' : ''}`);
}

function hold(who) {
  if (!count.key || count.held) return;
  clearTimeout(count.timer);
  clearInterval(count.tick);
  count.held = who;
  api.announce(`${who === 'You' ? 'You' : who} asked to wait. Tap Deal when everyone is ready.`);
  api.render();
}

/** A reaction in the waiting room means "Wait". True if it was taken as that. */
export function onReact(seat, i) {
  if (!isWaiting() || i !== WAIT_REACT) return false;
  hold(api.nameOf(seat));
  return true;
}

function qrNode(url) {
  if (!qrCache.has(url)) {
    const box = node('div', { class: 'wr-qr', role: 'img', 'aria-label': 'QR code: scan to join this room' });
    const { path, view } = qrPath(url);
    box.innerHTML = `<svg viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges" focusable="false"><path d="${path}"/></svg>`;
    qrCache.set(url, box);
  }
  return qrCache.get(url);
}

/** The waiting room's panel: the seats themselves are on the table around it. */
export function waitingRoom() {
  const { ui } = api;
  const code = api.code();
  const seated = ui.roster.filter((r) => r.human).length;
  const copied = Date.now() < copiedUntil;
  const shareBtn = node(
    'button',
    {
      type: 'button',
      class: 'wr-share primary',
      'data-key': 'share',
      onclick: async () => {
        if ((await share(code)) !== 'copied') return;
        copiedUntil = Date.now() + 2500;
        api.announce('Invite link copied.');
        api.render();
        setTimeout(api.render, 2600);
      },
    },
    copied ? node('span', { class: 'wr-copied' }, '✓ Copied') : [icon(SHARE), 'Share'],
  );
  const dealBtn = (label, primary) => node('button', { type: 'button', class: primary ? 'primary' : '', 'data-key': 'deal', onclick: () => api.deal() }, label);
  const dots = node('span', { class: 'wr-dots', role: 'img', 'aria-label': `${seated} of 4 seats taken` }, [0, 1, 2, 3].map((i) => node('i', { class: i < seated ? 'on' : '' })));
  let row;
  if (count.key && !count.held) {
    row = [
      node('p', { class: 'wr-count', role: 'timer', 'aria-label': 'Dealing soon' }, '▶ ', node('strong', { 'data-countdown': '' }, countText())),
      ui.me !== null
        ? [
            node('button', { type: 'button', 'data-key': 'wait', onclick: () => (api.send({ t: 'react', i: WAIT_REACT }), hold('You')) }, '✋ Wait'),
            dealBtn('Deal now'),
          ]
        : null,
    ];
  } else if (ui.me !== null) {
    row = [dots, count.held ? node('span', { class: 'wr-held' }, `✋ ${count.held}`) : null, seated === 4 ? dealBtn('▶ Deal', true) : dealBtn('Start with bots', seated > 1)];
  } else row = [dots];
  return node(
    'div',
    { class: 'wr' },
    qrNode(inviteUrl(code, location.href)),
    node('div', { class: 'wr-main' }, node('p', { class: 'wr-code' }, node('span', { class: 'sr-only' }, 'Room code '), code), shareBtn),
    node('div', { class: 'wr-row' }, row),
  );
}
