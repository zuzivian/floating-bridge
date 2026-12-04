// Make a VAPID key pair for "your turn" notifications, on your own machine:
//   node scripts/vapid-keys.mjs
// It prints the two keys and the commands that store them as Worker secrets. Nothing is written to
// disk and nothing goes into the repository. Treat the private key like a password: paste it only
// into the `wrangler secret put` prompt.

const subtle = globalThis.crypto.subtle;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const publicKey = b64url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
const privateKey = (await subtle.exportKey('jwk', pair.privateKey)).d; // already base64url

console.log(`VAPID public key (not secret; the page fetches it from the Worker):
  ${publicKey}

VAPID private key (secret: don't commit it, share it or put it in GitHub):
  ${privateKey}

Store both on the Worker (each command prompts for the value; paste the matching key):
  npx wrangler@4 secret put VAPID_PUBLIC_KEY
  npx wrangler@4 secret put VAPID_PRIVATE_KEY
Optional, a contact address push services may use (no secret, but kept out of the repo):
  npx wrangler@4 secret put VAPID_SUBJECT        e.g. mailto:you@example.com

To try it on the local server instead:
  VAPID_PUBLIC_KEY=${publicKey} VAPID_PRIVATE_KEY=… npm start

Changing the keys later unsubscribes everyone: they turn notifications on again from the menu.`);
