// Where the online room server lives: the Cloudflare Worker deployed by Nat (see DEPLOY.md).
// Pages served from localhost (`npm start`) use the local Node server on the same origin instead,
// so local play and the end-to-end tests never touch production.
const DEPLOYED_ROOM_SERVER = 'https://floating-bridge-rooms.sgbridge.workers.dev';
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(globalThis.location?.hostname);

/** '' means "same origin as this page". */
export const ROOM_SERVER_URL = isLocal ? '' : DEPLOYED_ROOM_SERVER;
