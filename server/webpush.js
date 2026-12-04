// Web Push, sending side, on Web Crypto only (works in Workers and Node 22, no dependencies).
//   • Payload encryption: RFC 8291 (Message Encryption for Web Push), "aes128gcm" (RFC 8188).
//   • Sender identity: RFC 8292 VAPID, an ES256 JWT signed with the server's key pair.
//
// Keys come from the environment and are never in the repository:
//   VAPID_PUBLIC_KEY   base64url, the 65-byte uncompressed P-256 point (not secret; the page needs it)
//   VAPID_PRIVATE_KEY  base64url, the 32-byte private scalar (a Worker secret)
//   VAPID_SUBJECT      "mailto:…" or "https://…", a contact for push services (optional)
// `node scripts/vapid-keys.mjs` makes a pair locally and prints the commands to store them.

const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export function b64urlEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

async function hkdf(salt, ikm, info, length) {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** A P-256 private key from its raw scalar and public point, for ECDH or ECDSA. */
function importPrivate(d, pub, alg, usages) {
  const jwk = { kty: 'EC', crv: 'P-256', d: b64urlEncode(d), x: b64urlEncode(pub.slice(1, 33)), y: b64urlEncode(pub.slice(33, 65)), ext: true };
  return subtle().importKey('jwk', jwk, alg, false, usages);
}

/** True if a public key looks like an uncompressed P-256 point. */
const isPoint = (bytes) => bytes.length === 65 && bytes[0] === 4;

/**
 * Encrypt a payload for one subscription (RFC 8291). Returns the request body.
 *   p256dh, auth: the subscription's keys (base64url, as PushSubscription.toJSON() gives them)
 *   testing:      { asPrivate, asPublic, salt } to make the output deterministic (tests only)
 */
export async function encryptPayload(payload, p256dh, auth, testing = null) {
  const uaPublic = b64urlDecode(p256dh);
  const authSecret = b64urlDecode(auth);
  if (!isPoint(uaPublic) || authSecret.length !== 16) throw new Error('Bad subscription keys');
  let asPublic;
  let asKey;
  if (testing) {
    asPublic = testing.asPublic;
    asKey = await importPrivate(testing.asPrivate, asPublic, { name: 'ECDH', namedCurve: 'P-256' }, ['deriveBits']);
  } else {
    const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPublic = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
    asKey = pair.privateKey;
  }
  const salt = testing?.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, asKey, 256));
  const ikm = await hkdf(authSecret, ecdhSecret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const plain = concat(typeof payload === 'string' ? enc.encode(payload) : payload, new Uint8Array([2])); // 0x02: last (only) record
  const aes = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, aes, plain));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096); // record size
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

/** The VAPID Authorization header value for one push endpoint (RFC 8292). */
export async function vapidAuthorization(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const pub = b64urlDecode(publicKey);
  if (!isPoint(pub)) throw new Error('Bad VAPID public key');
  const key = await importPrivate(b64urlDecode(privateKey), pub, { name: 'ECDSA', namedCurve: 'P-256' }, ['sign']);
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject || 'mailto:noreply@invalid' };
  const body = b64urlEncode(enc.encode(JSON.stringify(claims)));
  // Web Crypto's ECDSA signature is already the raw r‖s form that JWS wants.
  const sig = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${body}`)));
  return `vapid t=${header}.${body}.${b64urlEncode(sig)}, k=${publicKey}`;
}

/** VAPID settings from an environment, or null if push isn't set up. */
export function vapidFrom(env) {
  const publicKey = env?.VAPID_PUBLIC_KEY;
  const privateKey = env?.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return null;
  try {
    if (!isPoint(b64urlDecode(publicKey)) || b64urlDecode(privateKey).length !== 32) return null;
  } catch {
    return null;
  }
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT || '' };
}

// Push services we send to. A subscription's endpoint must be https on one of these, so a client
// can't make the server POST to an arbitrary URL.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.notify\.windows\.com$/, /^push\.services\.mozilla\.com$/];

/** A subscription as the page sends it, checked and trimmed; null if unusable. */
export function cleanSubscription(sub) {
  try {
    const url = new URL(sub?.endpoint);
    if (url.protocol !== 'https:' || !PUSH_HOSTS.some((re) => re.test(url.hostname)) || sub.endpoint.length > 1024) return null;
    const { p256dh, auth } = sub.keys || {};
    if (!isPoint(b64urlDecode(p256dh)) || b64urlDecode(auth).length !== 16) return null;
    return { endpoint: sub.endpoint, keys: { p256dh, auth } };
  } catch {
    return null;
  }
}

/**
 * Send one notification. Returns { ok, gone }: gone means the subscription has expired or been
 * revoked (404/410) and should be forgotten.
 */
export async function sendPush(sub, message, vapid, { fetch = globalThis.fetch, now = Date.now(), ttl = 3600, topic } = {}) {
  const body = await encryptPayload(JSON.stringify(message), sub.keys.p256dh, sub.keys.auth);
  const headers = {
    authorization: await vapidAuthorization(sub.endpoint, vapid, now),
    'content-encoding': 'aes128gcm',
    'content-type': 'application/octet-stream',
    ttl: String(ttl),
    urgency: 'high',
  };
  if (topic) headers.topic = topic; // a newer push with the same topic replaces an undelivered older one
  const res = await fetch(sub.endpoint, { method: 'POST', headers, body });
  return { ok: res.status >= 200 && res.status < 300, gone: res.status === 404 || res.status === 410, status: res.status };
}

/**
 * Send a room's queued notifications. Adapters call this after every message or tick, next to the
 * rating jobs. Without VAPID keys the jobs are dropped (push is simply off). Failures are logged and
 * dropped: a notification is a nudge, never part of the game.
 */
export async function runPushJobs(room, vapid, opts = {}) {
  const jobs = room.takePushJobs();
  if (!vapid) return;
  for (const job of jobs) {
    try {
      const r = await sendPush(job.sub, job.message, vapid, { ...opts, topic: job.topic });
      if (r.gone) room.dropPush(job.seat, job.sub.endpoint);
      else if (!r.ok) console.warn('push: status', r.status);
    } catch (e) {
      console.warn('push:', e?.message || e);
    }
  }
}
