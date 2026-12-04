# Real-iPhone checklist

A 20–30 minute pass on a real iPhone, for the parts the headless checks can't reach. You need an iPhone on iOS 16.4 or later; iOS 18 or later is ideal, because the wake lock only works in home-screen apps from 18.4. A second phone or a laptop helps with the online sections. Note the iOS version and the model at the top of your reply.

Mark each item ✅, ❌ (with what you saw) or "skipped". A screenshot of anything odd is worth more than a description.

## 0. Before you start
- [ ] Settings → Safari: not in Private Browsing (home-screen apps and push need normal storage).
- [ ] Notifications are set up on the Worker (DEPLOY.md, "Turn notifications"), if you want to test section 6. If not, skip 6.

## 1. Safari, before installing
- [ ] Open bridge.natwong.dev. The table fits the screen with no sideways scroll, in portrait and landscape.
- [ ] Menu shows the "Add to Home Screen" hint with the Share icon. "Got it" hides it, and it stays hidden after a reload.
- [ ] Play one hand against bots to the end. The result card shows "Hand 1 of 4", the trick strip and the standings.
- [ ] (Once #43 is merged.) On the result card, open "How the hand went". There are 13 rows, the list scrolls inside the card, and "Next hand" is still reachable.

## 2. Install
- [ ] Share → Add to Home Screen. The icon is the BLK 13 sign (not a screenshot) and the label under it reads "Bridge".
- [ ] Open it from the home screen. A launch screen shows briefly (no white flash), then the app runs full screen with no Safari bars.
- [ ] The clock and battery sit in white over the app's own header, and nothing important is hidden under them or the notch / Dynamic Island.

## 3. Offline
- [ ] Turn on Airplane Mode, then force-quit and reopen the app. It opens, and a hand against bots plays to the end.
- [ ] Menu → Play online while offline says "You're offline. Online rooms need a connection; the bots still play offline.", and doesn't hang.
- [ ] Turn Airplane Mode off. Online play works again without reinstalling.

## 4. Screen and text
- [ ] During a hand, leave the phone untouched for longer than your Auto-Lock time. On iOS 18.4+ in the home-screen app the screen stays on; on earlier versions dimming is expected. Between hands it may dim normally.
- [ ] Rotate to landscape mid-hand and back, several times. The layout follows with no stuck half-rotated frame (WebKit bug 322083 workaround).
- [ ] Settings → Accessibility → Display & Text Size → Larger Text at the largest non-accessibility size. Text scales, nothing overlaps, and the hand of cards stays usable (vertical scroll is fine).
- [ ] VoiceOver on: "Read my hand" (Menu) speaks your cards; the seat names include roles and ratings; the result card title is read first.

## 5. Online rooms (needs a second device)
- [ ] Create a room on the iPhone, then open the invite link on the other device. Both see each other's names. A "1200?" rating chip shows by each name after sitting down (ratings are on in production since #40).
- [ ] Play a hand to the end. Both result cards show "Rating … (±N)". The numbers on the seats change to match.
- [ ] Lock the iPhone for about 20 seconds mid-hand, then unlock. The app reconnects by itself and keeps your seat (no bot played for you).
- [ ] Try a name with an offensive word: the warning appears before joining. From the other device, Menu → Hide name turns your name into your seat ("South" etc.) on that device only.

## 6. Turn notifications (only once the VAPID secrets are set)
- [ ] In the home-screen app, in an online room, sit down. Menu shows "Notify me on my turn". Tap it: iOS asks to allow notifications. Allow.
- [ ] The menu now says "Turn notifications off".
- [ ] Go to the home screen (or lock the phone) when it's about to be your turn. Within a few seconds a notification arrives: "Your turn · Floating Bridge, room ABCDE: your bid." (or lead/play/partner card).
- [ ] Only one notification per turn, even if you open and close the app again.
- [ ] Tapping the notification opens the app in that room, at your turn.
- [ ] With notifications on, stay away for 2 minutes on your turn: no bot plays for you (the takeover waits 5 minutes for opted-in seats). Others can see you're away.
- [ ] Turn notifications off from the menu: no more notifications in that room.
- [ ] Force-quit the app and reopen the room link: notifications come back on by themselves (the device re-sends its subscription).

## 7. Updates
- [ ] After a new version is deployed (any merge to master), open the app between hands. Menu shows "Update ready: reload" with a dot on the Menu button. Tapping it reloads once into the new version. Nothing reloads mid-hand.

## What to send back
iOS version and model, then the list above with ✅/❌. For every ❌: what you did, what you expected, and what you saw (a screenshot or screen recording if you can).
