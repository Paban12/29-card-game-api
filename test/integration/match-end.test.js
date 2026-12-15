'use strict';
const { boot, registerUser, api, connect, emit, waitFor, sleep, decideHuman, uid } = require('./helpers');

let ctx;
// Short event hold (400 ms) so the server-side pause is exercised; win target 3 keeps the match short.
beforeAll(async () => { ctx = await boot({ EVENT_DELAY_MS: '400', WIN_TARGET: '3', MAX_ROUNDS: '50' }); });
afterAll(async () => { if (ctx) await ctx.close(); });

const EVENT = { decline: 'declineDouble', bid: 'placeBid', pass: 'passBid', trump: 'selectTrump', play: 'playCard' };

/** Auto-playing human that waits out the server's event hold instead of acting during it. */
function holdAwarePlayer(s) {
  const seen = new Set();
  s.on('gameState', (view) => {
    if (view.status !== 'PLAYING' || view.currentTurnSeat !== view.mySeat) return;
    const key = [view.gameId, view.roundNumber, view.phase, view.myCards.length, view.bidding.history.length, (view.currentTrick || { plays: [] }).plays.length, view.trickNumber, view.doubling ? view.doubling.state : ''].join(':');
    if (seen.has(key)) return;
    seen.add(key);
    setTimeout(async () => {
      const a = decideHuman(view);
      const payload = { gameId: view.gameId, actionId: uid() };
      if (a.type === 'bid') payload.amount = a.amount;
      if (a.type === 'trump') payload.suit = a.suit;
      if (a.type === 'play') payload.card = a.card;
      const ack = await emit(s, EVENT[a.type], payload).catch((e) => ({ success: false, message: e.message }));
      if (!ack.success && ack.code !== 'GAME_NOT_ACTIVE') s.log.push({ event: '_actionRejected', payload: { a, ack } });
    }, (view.holdRemainingMs || 0) + 10);
  });
}

test('4 clients play a whole match: one final result each, nothing after the end, rewards once, reconnect shows the result', async () => {
  const users = [];
  const socks = [];
  for (let i = 0; i < 4; i++) {
    const u = await registerUser(ctx, 'me4');
    const s = await connect(ctx, u.token);
    holdAwarePlayer(s);
    users.push(u); socks.push(s);
  }
  const created = await emit(socks[0], 'createRoom', { name: 'match end', mode: 'NORMAL', robotsAllowed: false, actionId: uid() });
  expect(created.success).toBe(true);
  const roomId = created.data.id;
  for (let i = 1; i < 4; i++) expect((await emit(socks[i], 'joinRoom', { roomId, actionId: uid() })).success).toBe(true);

  // during the hold after the first round, an action must be refused by the server
  let duringHold = null;
  socks[0].on('roundCompleted', async (p) => {
    if (duringHold || p.matchCompleted) return;
    duringHold = { pending: true };
    const res = await api(ctx, users[1]).post(`/games/${p.gameId}/pass`, { actionId: uid() });
    duringHold = { status: res.status, code: res.body.code };
  });

  const done = Promise.all(socks.map((s) => waitFor(s, 'gameCompleted', () => true, 170000)));
  for (let i = 0; i < 4; i++) expect((await emit(socks[i], 'playerReady', { roomId, ready: true })).success).toBe(true);
  const finals = await done;
  await sleep(600); // anything wrongly sent after the end would arrive now

  // exactly one final result per client, identical for all
  for (const s of socks) expect(s.log.filter((l) => l.event === 'gameCompleted')).toHaveLength(1);
  const f = finals[0];
  finals.forEach((x) => expect(x.winnerTeam).toBe(f.winnerTeam));
  expect(['A', 'B']).toContain(f.winnerTeam);
  expect(f.result).toMatchObject({ matchStatus: 'COMPLETED', winTarget: 3, roundsPlayed: f.rounds.length });
  expect(f.result.redBlack).toBeTruthy();
  expect(f.result.winnerTeamKey).toBe(`TEAM_${f.winnerTeam}`);

  // the match stopped at the first round that reached the target
  const last = f.rounds[f.rounds.length - 1];
  const winnerNet = f.winnerTeam === 'A' ? last.matchScore.A : last.matchScore.B;
  const loserNet = f.winnerTeam === 'A' ? last.matchScore.B : last.matchScore.A;
  expect(winnerNet >= 3 || loserNet <= -3).toBe(true);
  f.rounds.slice(0, -1).forEach((r) => {
    expect(Math.max(r.matchScore.A, r.matchScore.B)).toBeLessThan(3);
    expect(Math.min(r.matchScore.A, r.matchScore.B)).toBeGreaterThan(-3);
  });

  // nothing starts or is played after the final result, for any client
  for (const s of socks) {
    const idx = s.log.findIndex((l) => l.event === 'gameCompleted');
    const after = s.log.slice(idx + 1).filter((l) => ['roundStarted', 'cardPlayed', 'bidUpdated', 'cardsDistributed', 'roundCompleted'].includes(l.event));
    expect(after).toEqual([]);
    expect(s.log.filter((l) => l.event === 'roundCompleted')).toHaveLength(f.rounds.length);
    expect(s.log.some((l) => l.event === '_actionRejected')).toBe(false);
  }

  // server held the game during the event pause
  expect(duringHold).toMatchObject({ status: 409, code: 'EVENT_PAUSE' });

  // persisted
  const gameId = finals[0].gameId;
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: gameId } });
  expect(game).toMatchObject({ status: 'COMPLETED', matchStatus: 'COMPLETED', winnerTeam: f.winnerTeam });
  expect(game.redBlack).toEqual(f.result.redBlack);
  expect(await ctx.ds.getRepository('GameRound').count({ where: { gameId } })).toBe(f.rounds.length);
  const rounds = await ctx.ds.getRepository('GameRound').find({ where: { gameId } });
  rounds.forEach((r) => { expect(r.status).toBe('COMPLETED'); expect(r.pairInfo).toBeTruthy(); });
  expect(await ctx.ds.getRepository('GameResult').count({ where: { gameId } })).toBe(1);

  // rewards / stats applied exactly once per human
  for (const u of users) {
    const n = await ctx.ds.getRepository('CoinTransaction').count({ where: { userId: u.id, type: 'GAME_WIN', refId: gameId } });
    expect(n).toBeLessThanOrEqual(1);
  }
  const played = await Promise.all(users.map((u) => ctx.ds.getRepository('UserProfile').findOne({ where: { userId: u.id } })));
  played.forEach((p) => expect(p.gamesPlayed).toBe(1));

  // reconnect / refresh after the end: both REST state and a fresh socket return the final result
  for (const u of users) {
    const st = (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
    expect(st).toMatchObject({ phase: 'GAME_COMPLETED', status: 'COMPLETED', matchStatus: 'COMPLETED', winnerTeam: f.winnerTeam });
    expect(st.result).toMatchObject({ winnerTeam: f.winnerTeam, roundsPlayed: f.rounds.length });
    expect(st.result.rounds).toHaveLength(f.rounds.length);
  }
  const again = await connect(ctx, users[2].token);
  const ack = await emit(again, 'requestState', { gameId });
  expect(ack.success).toBe(true);
  expect(ack.data.result.winnerTeam).toBe(f.winnerTeam);
  const rest = (await api(ctx, users[0]).get(`/games/${gameId}/result`)).body.data;
  expect(rest).toMatchObject({ matchStatus: 'COMPLETED', winnerTeam: f.winnerTeam, roundsPlayed: f.rounds.length, winTarget: 3 });

  // no further action is accepted once the match is over
  const late = await api(ctx, users[0]).post(`/games/${gameId}/pass`, { actionId: uid() });
  expect(late.status).toBe(409);
  expect(late.body.code).toBe('GAME_NOT_ACTIVE');
  expect(await ctx.ds.getRepository('GameRound').count({ where: { gameId } })).toBe(f.rounds.length);
}, 180000);

test('admin game detail shows matchStatus, winner, rounds played and red/black counts; settings are validated', async () => {
  const { adminLogin } = require('./helpers');
  const admin = await adminLogin(ctx);
  const list = (await ctx.http.get('/api/admin/games?status=COMPLETED').set(admin.auth)).body.data;
  const items = list.items || list;
  expect(items.length).toBeGreaterThan(0);
  const g = items[0];
  expect(g).toMatchObject({ matchStatus: 'COMPLETED', winTarget: 3 });
  expect(['A', 'B']).toContain(g.winnerTeam);
  expect(g.roundsPlayed).toBeGreaterThan(0);
  expect(g.redBlack).toBeTruthy();
  const detail = (await ctx.http.get(`/api/admin/games/${g.id}`).set(admin.auth)).body.data;
  expect(detail.roundResults).toHaveLength(g.roundsPlayed);
  detail.roundResults.forEach((r) => expect(r.redBlack).toBeTruthy());

  const put = (game) => ctx.http.put('/api/admin/settings').set(admin.auth).send({ 'game.settings': game });
  expect((await put({ winTarget: 2 })).status).toBe(400);
  expect((await put({ winTarget: 13 })).status).toBe(400);
  expect((await put({ maxRounds: 5 })).status).toBe(400);
  expect((await put({ maxRounds: 201 })).status).toBe(400);
  expect((await put({ eventDelayMs: 40001 })).status).toBe(400);
  expect((await put({ eventDelayMs: -1 })).status).toBe(400);
  const ok = await put({ winTarget: 6, maxRounds: 50, eventDelayMs: 400 });
  expect(ok.status).toBe(200);
  expect(ok.body.data['game.settings']).toMatchObject({ winTarget: 6, maxRounds: 50, eventDelayMs: 400 });
  // new settings never touch a match that already started with winTarget 3
  const after = (await ctx.http.get(`/api/admin/games/${g.id}`).set(admin.auth)).body.data;
  expect(after).toMatchObject({ winTarget: 3, matchStatus: 'COMPLETED' });
});
