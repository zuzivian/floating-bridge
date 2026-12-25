// The public ladder: the opt-in leaderboard, read-only, for anyone with the link.
// Pure helpers are exported (and unit-tested); the page itself only runs where there is a document.
import { ROOM_SERVER_URL } from './config.js';
import { watchForUpdate } from './install.js';
import { WEEKLY_MIN_HANDS } from '../engine/rating.js';

export const VIEW_KEY = 'fb-board-view';
export const EMPTY_TEXT = 'Nobody on the board yet.';
export const ERROR_TEXT = "The ladder couldn't load. Check your connection and try again.";

/** Weekly gain as shown in the game: +12, −5 (true minus), ±0. */
export const gain = (g) => (g > 0 ? `+${g}` : g < 0 ? `−${-g}` : '±0');

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;

/** Which tab: only 'week' is remembered as week, and only when there is a weekly board. */
export const chooseView = (stored, data) => (stored === 'week' && data?.weekly ? 'week' : 'all');

/** One row per entry, as plain data: { rank, nick, value, hands? }. */
export function rowsFor(view, data) {
  if (view === 'week' && data?.weekly) {
    return (data.weekly.board || []).map((e) => ({ rank: e.rank, nick: e.nick, value: gain(e.gain), hands: plural(e.hands, 'hand') }));
  }
  return (data?.board || []).map((e) => ({ rank: e.rank, nick: e.nick, value: String(e.rating) }));
}

/** What to say when a view has no rows. */
export const emptyText = (view) => (view === 'week' ? `Nobody yet this week. A place needs ${WEEKLY_MIN_HANDS} rated hands since Monday (UTC).` : EMPTY_TEXT);

/** Last week's top three, as one line, or '' if none. */
export const lastWeekLine = (data) => {
  const l = data?.weekly?.lastWeek;
  return l?.length ? `Last week: ${l.map((e) => `${e.rank}. ${e.nick} ${gain(e.gain)}`).join(', ')}` : '';
};

if (globalThis.document) {
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  };
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };
  const box = $('ladder-body');

  const render = (data) => {
    const view = chooseView(store.get(VIEW_KEY), data);
    const rows = rowsFor(view, data);
    const last = view === 'week' ? lastWeekLine(data) : '';
    box.replaceChildren(
      ...(data.weekly
        ? [
            el(
              'div',
              { class: 'board-tabs', role: 'group', 'aria-label': 'Which board' },
              ...[['all', 'All time'], ['week', 'This week']].map(([v, label]) => {
                const b = el('button', { type: 'button', 'data-board': v, 'aria-pressed': String(view === v) }, label);
                b.onclick = () => (store.set(VIEW_KEY, v), render(data));
                return b;
              }),
            ),
          ]
        : []),
      rows.length
        ? el(
            'ol',
            { class: `board-list${view === 'week' ? ' ladder-week' : ''}` },
            ...rows.map((r) =>
              el('li', {}, el('span', { class: 'board-rank' }, String(r.rank)), el('span', { class: 'board-nick' }, r.nick), el('strong', {}, r.value), ...(r.hands ? [el('span', { class: 'muted board-hands' }, r.hands)] : [])),
            ),
          )
        : el('p', { class: 'muted' }, emptyText(view)),
      ...(last ? [el('p', { class: 'muted board-last' }, last)] : []),
    );
  };

  const load = async () => {
    box.replaceChildren(el('p', { class: 'muted' }, 'Loading the ladder…'));
    try {
      const r = await fetch(`${ROOM_SERVER_URL}/api/leaderboard`);
      if (!r.ok) throw new Error(String(r.status));
      const data = await r.json();
      if (!data || !Array.isArray(data.board)) throw new Error('bad data');
      render(data);
    } catch {
      const retry = el('button', { type: 'button' }, 'Retry');
      retry.onclick = load;
      box.replaceChildren(el('p', { class: 'message', role: 'alert' }, ERROR_TEXT), retry);
    }
  };
  load();
  watchForUpdate(); // the ladder is only read, so it can always wait for the next visit
}
