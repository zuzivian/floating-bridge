// "Add to Home Screen" hint for iPhone and iPad Safari, which has no install prompt of its own.
// Pure: the caller passes in what it knows about the browser, so this is unit-tested.

/**
 * @param {{ userAgent: string, platform?: string, maxTouchPoints?: number, standalone?: boolean,
 *           displayStandalone?: boolean, dismissed?: boolean }} env
 */
export function shouldShowInstallHint(env) {
  if (env.dismissed || env.standalone || env.displayStandalone) return false;
  const ua = env.userAgent || '';
  const iOS = /iPhone|iPad|iPod/.test(ua) || (env.platform === 'MacIntel' && (env.maxTouchPoints || 0) > 1); // iPadOS reports as a Mac
  if (!iOS) return false;
  // Only Safari can add to the home screen on older iOS; other iOS browsers say CriOS, FxiOS, EdgiOS…
  const otherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  return !otherBrowser;
}

/**
 * Keep the screen awake while a hand is being played, or while the hot-seat screen waits for the next
 * player, so the phone doesn't dim mid-hand. Never while the app is in the background or between hands.
 * @param {{ phase?: string|null, handoff?: boolean, visible: boolean }} s
 */
export function shouldKeepAwake(s) {
  if (!s.visible) return false;
  if (s.handoff) return true;
  return !!s.phase && s.phase !== 'done';
}

/**
 * A new version is ready: may this page reload itself to show it? Only if nobody has done anything here
 * yet: no tap or key since it opened, and not at an online table. A hand dealt but untouched is fine to
 * drop. Otherwise the page stays as it is, and the next visit shows the new version.
 * @param {{ touched: boolean, online?: boolean }} s
 */
export const shouldReloadNow = ({ touched, online = false }) => !touched && !online;

/**
 * Watch for a new version taking over (web/sw.js), and either reload or call `later`. `online` says
 * whether the page is at an online table. A first install takes over too, but that's no update.
 */
export function watchForUpdate({ online = () => false, later = () => {} } = {}) {
  const sw = globalThis.navigator?.serviceWorker;
  if (!sw?.controller) return;
  let touched = false;
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => (touched = true), { capture: true, passive: true });
  sw.addEventListener('controllerchange', () => (shouldReloadNow({ touched, online: online() }) ? location.reload() : later()));
}
