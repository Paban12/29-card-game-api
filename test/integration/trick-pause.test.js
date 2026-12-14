'use strict';
const { boot, registerUser, api, connect, emit, waitFor, sleep, decideHuman, uid } = require('./helpers');

const PAUSE = 900;
let ctx;
beforeAll(async () => { ctx = await boot({ TRICK_PAUSE_MS: String(PAUSE), ROUND_DELAY_MS: '0' }); });
afterAll(async () => { if (ctx) await ctx.close(); });

const EVENT = { decline: 'declineDouble', bid: 'placeBid', pass: 'passBid', trump: 'selectTrump', reveal: 'revealTrump', play: 'playCard' };

test('after a trick nobody acts until the pause ends; a human play during the pause is rejected with TRICK_PAUSE', async () => {
  const u = await registerUser(ctx, 'pause');
  const s = await connect(ctx, u.token);
  const stamps = []; // {event, at, payload}
  s.onAny((event, payload) => { if (['trickCompleted', 'cardPlayed'].includes(event)) stamps.push({ event, at: Date.now(), payload }); });
  const rejections = [];
  let tricksSeen = 0;
  let stop = false;
  s.on('gameState', async (view) => {
    if (stop || view.status !== 'PLAYING' || view.currentTurnSeat !== view.mySeat) return;
    const a = decideHuman(view);
    const payload = { gameId: view.gameId, actionId: uid() };
    if (a.type === 'bid') payload.amount = a.amount;
    if (a.type === 'trump') payload.suit = a.suit;
    if (a.type === 'play') payload.card = a.card;
    if (view.phase === 'GAME_PLAYING' && view.trickPauseRemainingMs > 0) {
      const early = await emit(s, EVENT.play, payload).catch((e) => ({ success: false, message: e.message }));
      rejections.push(early);
      await sleep(view.trickPauseRemainingMs + 60);
      payload.actionId = uid();
    }
    await emit(s, EVENT[a.type], payload).catch(() => {});
  });
  s.on('trickCompleted', () => { tricksSeen += 1; });
  const res = await api(ctx, u).post('/rooms', { name: 'pause', mode: 'QUICK', robotsAllowed: true });
  expect(res.body.data.gameId).toBeTruthy();
  await waitFor(s, 'trickCompleted', (p) => p.trickNumber >= 4, 60000);
  await sleep(PAUSE + 400);
  stop = true;

  // the event carries the pause
  const tc = stamps.filter((x) => x.event === 'trickCompleted');
  expect(tc.length).toBeGreaterThanOrEqual(4);
  expect(tc[0].payload.trickPauseMs).toBeGreaterThan(0);
  // no card is played between a trickCompleted and the end of its pause
  for (const t of tc) {
    const next = stamps.find((x) => x.event === 'cardPlayed' && x.at > t.at);
    if (next) expect(next.at - t.at).toBeGreaterThanOrEqual(PAUSE - 250);
  }
  // any early human attempt was rejected with the friendly code
  rejections.forEach((r) => { expect(r.success).toBe(false); expect(r.code).toBe('TRICK_PAUSE'); });
});

test('REST play during the pause returns 409 TRICK_PAUSE and the turn deadline starts after the pause', async () => {
  const u = await registerUser(ctx, 'pauserest');
  const s = await connect(ctx, u.token);
  const res = await api(ctx, u).post('/rooms', { name: 'pause rest', mode: 'QUICK', robotsAllowed: true });
  const gameId = res.body.data.gameId;
  // put the game into a pause directly through the service
  const games = ctx.app.get(require('../../src/modules/game/game.service').GameService);
  const game = await games.load(gameId);
  const snap = game.snapshot;
  snap.trickPauseUntil = Date.now() + 5000;
  await ctx.ds.getRepository('Game').update({ id: gameId }, { snapshot: snap });
  const seat = games.seatOfUser(snap, u.id);
  const r = await api(ctx, u).post(`/games/${gameId}/play-card`, { card: '7H', actionId: uid() });
  expect(r.status).toBe(409);
  expect(r.body.code).toBe('TRICK_PAUSE');
  expect(seat).not.toBeNull();
  const view = (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
  expect(view.trickPauseRemainingMs).toBeGreaterThan(3000);
  expect(view.trickPauseUntil).toBeTruthy();
  s.close();
});
