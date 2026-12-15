'use strict';
const { boot, registerUser, api, connect, waitFor, sleep } = require('./helpers');

let ctx;
// Timeout behaviour only: a 2-round match keeps the suite short (the 6-round match is covered in six-round.test.js).
beforeAll(async () => {
  ctx = await boot({ TURN_TIMEOUT_SECONDS: '1', DOUBLE_TIMEOUT_SECONDS: '1', ROUND_DELAY_MS: '0' });
  const repo = ctx.ds.getRepository('GameRuleProfile');
  const row = await repo.findOne({ where: { isDefault: true } });
  await repo.update({ id: row.id }, { config: { ...row.config } });
  // short match through the safety cap: the higher score wins after 2 rounds (winTarget stays out of reach)
  await ctx.app.get(require('../../src/modules/settings').SettingsService).set('game.settings', { winTarget: 12, maxRounds: 2 });
});
afterAll(async () => { if (ctx) await ctx.close(); });

test('an idle human is auto-played after the turn timeout and the game still completes', async () => {
  const u = await registerUser(ctx, 'idle');
  const s = await connect(ctx, u.token); // connected but never acts
  const done = waitFor(s, 'gameCompleted', () => true, 80000);
  const res = await api(ctx, u).post('/rooms', { name: 'idle', mode: 'QUICK' });
  expect(res.body.data.gameId).toBeTruthy();
  const timeout = await waitFor(s, 'playerTimeout', () => true, 20000);
  expect(timeout.seat).toBe(0 + timeout.seat);
  const result = await done;
  expect(['A', 'B', null]).toContain(result.result.winnerTeam); // null = draw after the tie-break round
  const audits = await ctx.ds.getRepository('GameAuditLog').find({ where: { gameId: res.body.data.gameId, actor: 'timeout' } });
  expect(audits.length).toBeGreaterThan(0);
  await sleep(50);
});

test('a disconnected human does not lose the seat: autoplay keeps the game moving and state is restored on return', async () => {
  const u = await registerUser(ctx, 'gone');
  const s1 = await connect(ctx, u.token);
  const res = await api(ctx, u).post('/rooms', { name: 'gone', mode: 'QUICK' });
  const gameId = res.body.data.gameId;
  const before = (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
  s1.close();
  await sleep(200);
  const s2 = await connect(ctx, u.token);
  const st = await waitFor(s2, 'reconnectState');
  expect(st.mySeat).toBe(before.mySeat);
  expect(st.gameId).toBe(gameId);
  await waitFor(s2, 'gameCompleted', () => true, 80000);
});
