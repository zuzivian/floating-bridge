// Per-client abuse limits for the room server: how many rooms one network address may create,
// and how many failed room-code lookups (guesses) it may make, per fixed one-hour window.
// Pure and time-injected so the Cloudflare and Node servers share it and tests can drive it.

import { sha256 } from './sha256.js';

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

/** A stable, non-reversible key for a client address, so raw IPs are never stored. */
export async function clientKey(ip) {
  const bytes = new TextEncoder().encode(`floating-bridge:${ip || 'unknown'}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/**
 * A short, salted, one-way key for the network a socket came from, so a room can tell when two seats
 * share one (rating farming with a second device) without ever holding the address. Null when unknown,
 * or for a loopback address (the local dev server, where every test player shares one).
 */
export function netKey(ip) {
  if (typeof ip !== 'string' || !ip || ip === 'unknown' || /^(127\.|::1$|::ffff:127\.)/.test(ip)) return null;
  const h = sha256(new TextEncoder().encode(`fb-net:${ip}`));
  return `n:${[...h.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function tooManyMessage(bucket, retryAfterSec) {
  const mins = Math.max(1, Math.ceil(retryAfterSec / 60));
  const when = `Try again in about ${mins} minute${mins === 1 ? '' : 's'}.`;
  if (bucket === 'create') return `Too many rooms created from this network. ${when}`;
  if (bucket === 'createPlayer') return `You've opened a lot of tables this hour. ${when}`;
  if (bucket === 'report') return `Too many reports from this network. ${when}`;
  if (bucket === 'profile') return `Too many profile requests from this network. ${when}`;
  return `Too many unknown room codes from this network. ${when}`;
}
