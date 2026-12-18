// Per-client abuse limits for the room server: how many rooms one network address may create,
// and how many failed room-code lookups (guesses) it may make, per fixed one-hour window.
// Pure and time-injected so the Cloudflare and Node servers share it and tests can drive it.

import { hmacSha256 } from './sha256.js';

export const LIMITS = Object.freeze({
  create: Object.freeze({ max: 10, windowMs: 60 * 60 * 1000 }),
  createPlayer: Object.freeze({ max: 6, windowMs: 60 * 60 * 1000 }), // tables one player (device ID) opens, on any network
  failedJoin: Object.freeze({ max: 20, windowMs: 60 * 60 * 1000 }),
  report: Object.freeze({ max: 10, windowMs: 60 * 60 * 1000 }), // leaderboard reports per client
  profile: Object.freeze({ max: 120, windowMs: 60 * 60 * 1000 }), // your own rating / leaderboard listing
});

export class Limiter {
  /** @param {object} data serialisable counters: { [bucket]: { start, count } } */
  constructor(data = {}, limits = LIMITS) {
    this.data = data;
    this.limits = limits;
  }

  window(bucket, now) {
    const lim = this.limits[bucket];
    if (!lim) throw new Error(`Unknown limit bucket: ${bucket}`);
    let w = this.data[bucket];
    if (!w || now - w.start >= lim.windowMs) {
      w = { start: now, count: 0 };
      this.data[bucket] = w;
    }
    return { w, lim };
  }

  /** Is this client currently under the limit? Does not count anything. */
  peek(bucket, now) {
    const { w, lim } = this.window(bucket, now);
    return this.verdict(w, lim, now);
  }

  /** Count one event if allowed; refused events are not counted. */
  hit(bucket, now) {
    const { w, lim } = this.window(bucket, now);
    const v = this.verdict(w, lim, now);
    if (v.allowed) w.count += 1;
    return v;
  }

  verdict(w, lim, now) {
    const allowed = w.count < lim.max;
    return { allowed, retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((w.start + lim.windowMs - now) / 1000)) };
  }

  /** When every window has expired, so the stored counters can be deleted. */
  expiresAt() {
    let t = 0;
    for (const [bucket, w] of Object.entries(this.data)) t = Math.max(t, w.start + this.limits[bucket].windowMs);
    return t || null;
  }

  toJSON() {
    return this.data;
  }
}

// ---------- the rate limiter's name for a client ----------
//
// Each client address gets its own LimiterDO, named by HMAC-SHA256(LIMITER_SALT, address). The salt is
// a Worker secret Nat sets (DEPLOY.md, "Abuse limits"); it is never in the repository, GitHub or logs.
// Without it the Worker refuses every rate-limited request (fail closed) rather than fall back to a
// guessable name. Durable Object IDs are derived from these names, so an unsalted hash of an IPv4
// address could be reversed by trying all 2^32; with the secret it can't.

export const LIMITER_SALT_MIN = 16; // characters; anything shorter counts as not set

/** The LimiterDO name for an address under the secret salt, or null when the salt is missing or too short. */
export function limiterName(ip, salt) {
  if (typeof salt !== 'string' || salt.length < LIMITER_SALT_MIN) return null;
  const mac = hmacSha256(new TextEncoder().encode(salt), new TextEncoder().encode(`fb-limiter:${ip || 'unknown'}`));
  return `l:${toHexBytes(mac.slice(0, 16))}`;
}
const toHexBytes = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

export const LIMITER_UNSET_MESSAGE = 'The server is missing its rate-limit secret (LIMITER_SALT), so it is refusing this request. Please try again later.';

/**
 * The old, unsalted client key (a plain SHA-256 with a public prefix). No longer used to name
 * anything; kept so tests can prove such values never appear where they shouldn't.
 */
export async function clientKey(ip) {
  const bytes = new TextEncoder().encode(`floating-bridge:${ip || 'unknown'}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// ---------- network keys ----------
//
// A room can tell when two seats share a network (one person with two devices) without holding the
// address: each socket's address becomes HMAC-SHA256(salt, address), cut to 8 bytes. The salt is 32
// random bytes made by the server and kept only in that room's own storage (local dev: in memory). It
// never appears in the repo, logs or anything sent. IPv4 has only 2^32 addresses, so an unsalted or
// public-prefix hash could be reversed in minutes; without the salt these keys can't be.
// Salts rotate each UTC day; a room keeps today's and yesterday's, and a socket gets a key under each,
// so seats that sat down either side of midnight still compare.

export const NET_SALT_BYTES = 32;
const dayOf = (now) => Math.floor(now / 86_400_000);
const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const randomHex = () => toHex(globalThis.crypto.getRandomValues(new Uint8Array(NET_SALT_BYTES)));

/**
 * The room's salts after rotating for `now`: { [utcDay]: hex }, holding today's (new if need be) and
 * yesterday's if it exists. Older ones are dropped. Pure apart from the random bytes for a new salt.
 */
export function rotateSalts(salts, now, random = randomHex) {
  const today = dayOf(now);
  const out = {};
  const prev = salts?.[today - 1];
  if (typeof prev === 'string' && /^[0-9a-f]{64}$/.test(prev)) out[today - 1] = prev;
  const cur = salts?.[today];
  out[today] = typeof cur === 'string' && /^[0-9a-f]{64}$/.test(cur) ? cur : random();
  return out;
}

/** One network key: HMAC-SHA256(salt, address), first 8 bytes. Null for an unknown or loopback address. */
export function netKey(ip, saltHex) {
  if (typeof ip !== 'string' || !ip || ip === 'unknown' || /^(127\.|::1$|::ffff:127\.)/.test(ip)) return null;
  if (typeof saltHex !== 'string' || !/^[0-9a-f]{64}$/.test(saltHex)) throw new Error('netKey needs a salt');
  return `n:${toHex(hmacSha256(fromHex(saltHex), new TextEncoder().encode(ip)).slice(0, 8))}`;
}

/** A socket's network keys under each of the room's current salts (newest first), or null. */
export function netKeys(ip, salts) {
  const keys = Object.keys(salts || {})
    .sort((a, b) => b - a)
    .map((d) => netKey(ip, salts[d]))
    .filter(Boolean);
  return keys.length ? keys : null;
}

/**
 * A leaderboard reporter's keys, under each of the ratings store's current salts (newest first): the
 * same HMAC as netKey, but loopback and unknown addresses get keys too, so one-report-per-client
 * still holds on the local server. Prefixed "r:" so they're never confused with network keys.
 */
export function reporterKeys(ip, salts) {
  const addr = typeof ip === 'string' && ip ? ip : 'unknown';
  return Object.keys(salts || {})
    .sort((a, b) => b - a)
    .map((d) => `r:${toHex(hmacSha256(fromHex(salts[d]), new TextEncoder().encode(addr)).slice(0, 8))}`);
}

/** Whether two seats' key lists share a key (the same network under a common salt). */
export const sameNet = (a, b) => !!a && !!b && a.some((k) => b.includes(k));

export function tooManyMessage(bucket, retryAfterSec) {
  const mins = Math.max(1, Math.ceil(retryAfterSec / 60));
  const when = `Try again in about ${mins} minute${mins === 1 ? '' : 's'}.`;
  if (bucket === 'create') return `Too many rooms created from this network. ${when}`;
  if (bucket === 'createPlayer') return `You've opened a lot of tables this hour. ${when}`;
  if (bucket === 'report') return `Too many reports from this network. ${when}`;
  if (bucket === 'profile') return `Too many profile requests from this network. ${when}`;
  return `Too many unknown room codes from this network. ${when}`;
}
