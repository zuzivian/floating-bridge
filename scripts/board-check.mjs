// Browser check for the opt-in leaderboard (headless Chromium).
//   node scripts/board-check.mjs            (--shots also saves docs/board/*.png)
// - My profile offers "Join the leaderboard"; a blocked nickname is refused with a message.
// - After joining (with 20 rated hands seeded on the server), you're on the board under your
//   nickname, highlighted; Leave works.
// - With no history on the device, My profile shows the server's rating instead of "No rating yet".
// - Another player can report you: pick a reason, send, "Thanks: reported."
// - "This week" shows rating gained since Monday, counted only from when you joined the board.
// - "Your play" in My profile: made as declarer, beaten as defender, from this device's history;
//   counts (not percentages) for small samples; hands the bot played counted apart.
import { createRequire } from 'node:module';
import { startServer } from '../server/local.js';
import { playerKey } from '../server/ratings.js';
import { PROVISIONAL_GAMES } from '../engine/rating.js';
import { WEEKLY_MIN_HANDS } from '../server/ratings.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const ok = (cond, what) => {
  if (!cond) {
    console.error('FAIL:', what);
    process.exit(1);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shots = process.argv.includes('--shots');

const { server, ratings, port } = await startServer({ port: 0, vapid: null });
const base = `http://localhost:${port}/web/`;
const b = await chromium.launch();
const errors = [];
async function open(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await p.goto(base);
  await p.evaluate((n) => localStorage.setItem('fb-name', n), name);
  return p;
}
const pidOf = async (p) => {
  // The page makes its player ID when it first needs one; opening the profile does.
  return p.evaluate(() => localStorage.getItem('fb-player-id'));
};
const openProfile = async (p) => {
  await p.click('#btn-menu');
  await p.click('#btn-profile');
  await sleep(500);
};

const ana = await open('Ana');
await openProfile(ana);
ok(await ana.isVisible('#leaderboard'), 'leaderboard section shown');
ok((await ana.textContent('#leaderboard')).includes('Nobody on the board yet'), 'empty board');
const pid = await pidOf(ana);
ok(/^[0-9a-f]{32}$/.test(pid || ''), 'device has a player ID');
// Seed: Ana and three others have played enough rated hands to be established.
const others = ['1', '2', '3'].map((x) => playerKey(x.repeat(32)));
const res = { bid: '3H', declarerSide: [0, 2], defenders: [1, 3], needed: 9, declarerTricks: 10, made: true };
for (let i = 0; i < PROVISIONAL_GAMES; i++) await ratings.rate([playerKey(pid), others[0], others[1], others[2]], res);

// No history on this device yet, but the server has a rating: the profile shows it.
await ana.keyboard.press('Escape');
await openProfile(ana);
const head = await ana.textContent('#profile-body');
ok(!head.includes('No rating yet') && head.includes(`${PROVISIONAL_GAMES} rated hands`) && head.includes('history starts'), `server rating shown: "${head.slice(0, 120)}"`);

await ana.fill('#board-nick', 'f u c k');
await ana.click('#leaderboard button:has-text("Join the leaderboard")');
await sleep(400);
ok((await ana.textContent('#leaderboard .message')).includes('choose another nickname'), 'blocked nickname refused');
await ana.fill('#board-nick', 'Ana the Bold');
await ana.click('#leaderboard button:has-text("Join the leaderboard")');
await sleep(600);
const txt = await ana.textContent('#leaderboard');
ok(txt.includes("You're on the board as Ana the Bold"), `joined: ${txt.slice(0, 120)}`);
ok((await ana.locator('#leaderboard .board-list li.me').count()) === 1, 'own row highlighted');
ok((await ana.locator('#leaderboard .board-list li.me .board-report').count()) === 0, 'no Report button on your own row');
if (shots) await ana.locator('#profile-dialog').screenshot({ path: 'docs/board/profile-board-390.png' });

// This week: empty until Ana (now listed) plays a few more rated hands; then she's on it.
await ana.click('[data-board="week"]');
ok((await ana.getAttribute('[data-board="week"]', 'aria-pressed')) === 'true', 'This week selected');
ok((await ana.textContent('[data-weekly]')).includes('Nobody yet this week'), 'hands before joining do not count');
for (let i = 0; i < WEEKLY_MIN_HANDS; i++) await ratings.rateHand([playerKey(pid), others[0], others[1], others[2]], res, Date.now());
await ana.keyboard.press('Escape');
await openProfile(ana);
const week = await ana.textContent('[data-weekly]');
ok(/Ana the Bold.*\+\d+.*5 hands/.test(week), `this week: "${week}"`);
ok((await ana.locator('[data-weekly] li.me').count()) === 1, 'own row highlighted this week too');
if (shots) await ana.locator('#profile-dialog').screenshot({ path: 'docs/board/weekly-390.png' });
await ana.click('[data-board="all"]');

const bo = await open('Bo');
await openProfile(bo);
const row = bo.locator('#leaderboard .board-list li', { hasText: 'Ana the Bold' });
ok((await row.count()) === 1, 'Bo sees Ana on the board');
await row.locator('.board-report').click();
await row.locator('select').selectOption('impersonation');
if (shots) await bo.locator('#leaderboard').screenshot({ path: 'docs/board/report-390.png' });
await row.locator('button:has-text("Send report")').click();
await sleep(400);
ok((await row.textContent()).includes('Thanks: reported.'), 'report sent');
ok((await ratings.reviewQueue())[0]?.reasons.impersonation === 1, 'report reached the queue');

// The public ladder: anyone with the link, no profile, read-only.
{
  const ctx = await b.newContext({ viewport: { width: 375, height: 667 } });
  const lp = await ctx.newPage();
  lp.on('pageerror', (e) => errors.push(`ladder: ${e.message}`));
  await lp.goto(`${base}ladder.html`);
  const lrow = lp.locator('.board-list li', { hasText: 'Ana the Bold' });
  await lrow.waitFor({ timeout: 5000 });
  ok(await lrow.isVisible(), 'ladder shows Ana');
  ok(/\d{4}/.test(await lrow.textContent()), `ladder row has her rating: "${await lrow.textContent()}"`);
  await lp.click('[data-board="week"]');
  ok((await lp.getAttribute('[data-board="week"]', 'aria-pressed')) === 'true', 'ladder: This week selected');
  ok(/\+\d+/.test(await lp.textContent('#ladder-body')), 'ladder: weekly gains shown');
  ok((await lp.locator('button:has-text("Report"), .board-report').count()) === 0, 'ladder has no Report button');
  ok((await lp.evaluate(() => document.documentElement.scrollWidth)) <= 375, 'ladder fits at 375 px');
  await ctx.close();
}

// Ana leaves the board.
await ana.click('#leaderboard button:has-text("Leave the board")');
await sleep(500);
ok((await ana.textContent('#leaderboard')).includes('Join the leaderboard'), 'left the board');
ok((await ratings.board()).length === 0, 'and is gone from it');

// Your play: Cy's device has a short history, one hand of which the bot played for her.
const cy = await open('Cy');
await cy.evaluate(() => {
  const e = (o, i) => ({ id: `R:${i}`, at: i, rating: 1200 + i, games: i + 1, delta: 4, bid: '3H', won: true, declaring: false, ...o });
  const h = [
    e({ role: 'declarer', declaring: true }, 1),
    e({ role: 'declarer', declaring: true, won: false, delta: -6 }, 2),
    e({ role: 'defender' }, 3),
    e({ role: 'partner', declaring: true, delta: 11, bid: '4S' }, 4),
    e({ role: 'defender', bot: true }, 5),
  ];
  localStorage.setItem('fb-rating-history', JSON.stringify(h));
});
await openProfile(cy);
const play = await cy.textContent('[data-stats]');
ok(play.includes('As declarermade 1 of 2'), `declarer: "${play}"`);
ok(play.includes('Defendingbeat 1 of 1'), 'defender, without the bot-played hand');
ok(play.includes('As partnerwon 1 of 1'), 'partner');
ok(play.includes('Bot played1 hand'), 'bot-played hands counted apart');
ok(!play.includes('%'), 'no percentages from so few hands');
ok(play.includes('Best hand+11'), 'best hand');
const width = await cy.$eval('[data-stats]', (e) => e.scrollWidth <= e.clientWidth + 1);
ok(width, 'fits at 390 px');
if (shots) await cy.locator('#profile-dialog').screenshot({ path: 'docs/board/your-play-390.png' });

ok(errors.length === 0, `page errors: ${errors.join('; ')}`);
console.log('BOARD OK');
await b.close();
server.close();
process.exit(0);
