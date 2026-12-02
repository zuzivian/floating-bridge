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
