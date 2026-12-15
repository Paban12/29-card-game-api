'use strict';
const { boot, registerUser, api, connect, waitFor, emit, uid } = require('./helpers');

let ctx;
// Human never acts: every bid/trump/card turn times out after 1 s (robot plays a legal card for them),
// a doubling window times out after 1 s (= decline). Rounds follow each other with a 50 ms delay.
beforeAll(async () => { ctx = await boot({ TURN_TIMEOUT_SECONDS: '1', DOUBLE_TIMEOUT_SECONDS: '1', ROUND_DELAY_MS: '50' }); });
afterAll(async () => { if (ctx) await ctx.close(); });

test('1 human (auto-timeouts) + 3 robots play a match to the win target (no fixed round count)', async () => {
  const u = await registerUser(ctx, 'six');
  const s = await connect(ctx, u.token);
  const done = waitFor(s, 'gameCompleted', () => true, 170000);
  const res = await api(ctx, u).post('/rooms', { name: 'six rounds', mode: 'QUICK', robotsAllowed: true });
  const gameId = res.body.data.gameId;
  expect(gameId).toBeTruthy();

  const completed = await done;
  const roundsDone = s.log.filter((l) => l.event === 'roundCompleted').map((l) => l.payload);
  const started = s.log.filter((l) => l.event === 'roundStarted').map((l) => l.payload);
  expect(roundsDone.length).toBeGreaterThanOrEqual(2); // WIN_TARGET=3 (x2 doubles can finish early)
  expect(roundsDone.length).toBeLessThanOrEqual(50);
  // dealer rotation R1 P1 .. R6 P2 (first round of each number; an all-pass redeal moves the dealer on)
  const firstOf = {};
  started.forEach((r) => { if (!(r.round in firstOf)) firstOf[r.round] = r; });
  for (let r = 1; r <= roundsDone.length; r++) {
    expect(firstOf[r]).toBeTruthy();
    expect(firstOf[r].totalRounds).toBeNull();
  }
  expect(firstOf[1].dealerSeat).toBe(0);
  // cumulative score: each roundCompleted carries the running total
  let A = 0; let B = 0;
  roundsDone.forEach((r, i) => {
    expect(r.round).toBe(i + 1);
    expect([1, 2, 4]).toContain(r.multiplier);
    expect(r.teamPoints.A + r.teamPoints.B).toBe(29);
    A += r.gamePointsDelta.A; B += r.gamePointsDelta.B;
    expect(r.matchScore).toEqual({ A, B });
  });
  expect(completed.matchScore).toEqual({ A, B });
  expect(completed.rounds).toHaveLength(roundsDone.length);
  expect(completed.winnerTeam).toBe(A >= 3 || B <= -3 ? 'A' : 'B');
  // stopped at the first round that reached the target\n  roundsDone.slice(0, -1).forEach((r) => { expect(r.matchScore.A).toBeLessThan(3); expect(r.matchScore.B).toBeLessThan(3); expect(r.matchScore.A).toBeGreaterThan(-3); expect(r.matchScore.B).toBeGreaterThan(-3); });

  // doubling happened through the DOUBLING phase every round and timed out / was decided
  const dbl = s.log.filter((l) => l.event === 'doubleUpdated').map((l) => l.payload);
  expect(dbl.filter((d) => d.state === 'OPEN').length).toBeGreaterThanOrEqual(roundsDone.length);
  expect(dbl.filter((d) => d.state === 'LOCKED').length).toBeGreaterThanOrEqual(roundsDone.length);
  expect(s.log.some((l) => l.event === 'playerTimeout')).toBe(true);

  // persisted
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: gameId } });
  expect(game.status).toBe('COMPLETED');
  expect(game.phase).toBe('GAME_COMPLETED');
  const rounds = await ctx.ds.getRepository('GameRound').find({ where: { gameId }, order: { roundNumber: 'ASC' } });
  expect(rounds).toHaveLength(roundsDone.length);
  rounds.forEach((r, i) => {
    expect(r.status).toBe('COMPLETED');
    expect(r.multiplier).toBe(roundsDone[i].multiplier);
    expect(r.gamePointsDelta).toEqual(roundsDone[i].gamePointsDelta);
  });
  const result = (await api(ctx, u).get(`/games/${gameId}/result`)).body.data;
  expect(result.rounds).toHaveLength(roundsDone.length);
  expect(result.matchScore).toEqual({ A, B });
  const history = (await api(ctx, u).get(`/games/${gameId}/history`)).body.data;
  expect(history.filter((h) => h.type === 'roundCompleted')).toHaveLength(roundsDone.length);
  // privacy: no hands or hidden data in shared channels
  expect(JSON.stringify(history)).not.toMatch(/myCards|"hands"/);
}, 180000);

test('double / redouble / decline over REST and sockets are validated server-side', async () => {
  // Very long timeouts so the doubling window stays open while we probe it.
  const users = [];
  for (let i = 0; i < 4; i++) users.push(await registerUser(ctx, 'dbl'));
  const socks = await Promise.all(users.map((u) => connect(ctx, u.token)));
  const { SettingsService } = require('../../src/modules/settings');
  await ctx.app.get(SettingsService).set('game.settings', { turnTimeoutSeconds: 600, doubleTimeoutSeconds: 600 });
  const room = (await api(ctx, users[0]).post('/rooms', { name: 'dbl', robotsAllowed: false })).body.data;
  for (let i = 1; i < 4; i++) await api(ctx, users[i]).post(`/rooms/${room.id}/join`);
  for (const u of users) await api(ctx, u).post(`/rooms/${room.id}/ready`, { ready: true });
  const gameId = (await api(ctx, users[0]).get(`/rooms/${room.id}`)).body.data.gameId;
  const state = async (u) => (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
  const bySeat = {};
  for (const u of users) bySeat[(await state(u)).mySeat] = u;
  let st = await state(users[0]);
  expect(st).toMatchObject({ round: 1, totalRounds: null, winTarget: 3, multiplier: 1, playDirection: 'ANTICLOCKWISE', matchScore: { A: 0, B: 0 } });
  expect(st.dealerSeat).toBe(0);
  // bidding: first bidder is seat 1 (next after dealer), it bids 16, others pass
  expect(st.currentTurnSeat).toBe(1);
  expect((await api(ctx, bySeat[1]).post(`/games/${gameId}/double`, { actionId: uid() })).body.code).toBe('DOUBLING_CLOSED');
  await api(ctx, bySeat[1]).post(`/games/${gameId}/bid`, { amount: 16, actionId: uid() });
  for (const seat of [2, 3, 0]) await api(ctx, bySeat[seat]).post(`/games/${gameId}/pass`, { actionId: uid() });
  const trump = await api(ctx, bySeat[1]).post(`/games/${gameId}/trump`, { suit: 'H', actionId: uid() });
  expect(trump.status).toBe(200);
  st = await state(bySeat[0]);
  expect(st.phase).toBe('DOUBLING');
  expect(st.doubling).toMatchObject({ state: 'OPEN', whoCanAct: 'OPPONENTS', canDouble: true, canDecline: true });
  expect(st.doubling.deadline).toBeTruthy();
  // declarer team cannot double; cannot play a card yet
  let r = await api(ctx, bySeat[3]).post(`/games/${gameId}/double`, { actionId: uid() });
  expect(r.status).toBe(400); expect(r.body.code).toBe('NOT_ALLOWED');
  r = await api(ctx, bySeat[1]).post(`/games/${gameId}/play-card`, { card: (await state(bySeat[1])).myCards[0], actionId: uid() });
  expect(r.body.code).toBe('INVALID_PHASE');
  // opponent seat 2 doubles via socket
  const ack = await emit(socks[users.indexOf(bySeat[2])], 'doubleGame', { gameId, actionId: uid() });
  expect(ack.success).toBe(true);
  const upd = await waitFor(socks[0], 'doubleUpdated', (p) => p.state === 'DOUBLED');
  expect(upd).toMatchObject({ gameId, round: 1, multiplier: 2, by: 2 });
  r = await api(ctx, bySeat[0]).post(`/games/${gameId}/double`, { actionId: uid() });
  expect(r.body.code).toBe('ALREADY_DOUBLED');
  r = await api(ctx, bySeat[0]).post(`/games/${gameId}/redouble`, { actionId: uid() });
  expect(r.body.code).toBe('NOT_ALLOWED');
  // declarer partner redoubles over REST -> locked and play starts
  r = await api(ctx, bySeat[3]).post(`/games/${gameId}/redouble`, { actionId: uid() });
  expect(r.status).toBe(200);
  st = await state(bySeat[1]);
  expect(st.phase).toBe('GAME_PLAYING');
  expect(st.multiplier).toBe(4);
  expect(st.doubling.state).toBe('LOCKED');
  r = await api(ctx, bySeat[1]).post(`/games/${gameId}/decline-double`, { actionId: uid() });
  expect(r.body.code).toBe('DOUBLING_CLOSED');
  await waitFor(socks[0], 'doubleUpdated', (p) => p.state === 'LOCKED' && p.multiplier === 4);
  // admin game detail shows the double history and multiplier
  const { adminLogin } = require('./helpers');
  const admin = await adminLogin(ctx);
  const detail = (await ctx.http.get(`/api/admin/games/${gameId}`).set(admin.auth)).body.data;
  expect(detail.multiplier).toBe(4);
  expect(detail.doubleHistory.map((d) => d.state)).toEqual(['OPEN', 'DOUBLED', 'REDOUBLED', 'LOCKED']);
  expect(detail.rounds[0]).toMatchObject({ round: 1, dealerSeat: 0 });
  expect(JSON.stringify(detail)).not.toMatch(/myCards|"hands"/);
  await ctx.app.get(SettingsService).set('game.settings', { turnTimeoutSeconds: 1, doubleTimeoutSeconds: 1 });
});
