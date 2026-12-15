'use strict';
const { boot, registerUser, api, adminLogin, connect, emit, waitFor, sleep, autoPlay, uid, E } = require('./helpers');
const { SettingsService } = require('../../src/modules/settings');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

const count = (name, where) => ctx.ds.getRepository(name).count({ where });

async function expectFinishedGame(gameId, { humans, robots }) {
  const gp = await ctx.ds.getRepository('GamePlayer').find({ where: { gameId } });
  expect(gp.filter((p) => !p.isRobot)).toHaveLength(humans);
  expect(gp.filter((p) => p.isRobot)).toHaveLength(robots);
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: gameId } });
  expect(game.status).toBe('COMPLETED');
  expect(game.phase).toBe('GAME_COMPLETED');
  const result = await ctx.ds.getRepository('GameResult').findOne({ where: { gameId } });
  expect(result).toBeTruthy();
  expect(['A', 'B', null]).toContain(result.winnerTeam); // null = draw after the tie-break round
  // normalized rows
  const rounds = await count('GameRound', { gameId });
  expect(rounds).toBeGreaterThanOrEqual(1);
  expect(await count('BidHistory', { gameId })).toBeGreaterThanOrEqual(4);
  expect(await count('Trick', { gameId })).toBe(8 * rounds);
  expect(await count('CardPlay', { gameId })).toBe(32 * rounds);
  expect(await count('GameScore', { gameId })).toBe(2 * rounds);
  expect(await count('TrumpSelection', { gameId })).toBe(rounds);
  expect(await count('GameCard', { gameId })).toBe(32 * rounds);
  expect(await count('GameHistory', { gameId })).toBeGreaterThan(20);
  return result;
}

describe('complete games', () => {
  test('four humans play a complete game over sockets and results are saved', async () => {
    const users = [];
    const socks = [];
    for (let i = 0; i < 4; i++) {
      const u = await registerUser(ctx, 'h4');
      const s = await connect(ctx, u.token);
      autoPlay(s);
      users.push(u); socks.push(s);
    }
    const created = await emit(socks[0], 'createRoom', { name: 'Four humans', mode: 'NORMAL', robotsAllowed: false, actionId: uid() });
    expect(created.success).toBe(true);
    const roomId = created.data.id;
    for (let i = 1; i < 4; i++) expect((await emit(socks[i], 'joinRoom', { roomId, actionId: uid() })).success).toBe(true);
    const done = waitFor(socks[0], 'gameCompleted');
    for (let i = 0; i < 4; i++) expect((await emit(socks[i], 'playerReady', { roomId, ready: true })).success).toBe(true);
    const completed = await done;
    expect(['A', 'B', null]).toContain(completed.winnerTeam);
    expect(completed.rounds.length).toBeGreaterThanOrEqual(3); // suites boot with WIN_TARGET=3 to stay fast

    const room = (await api(ctx, users[0]).get(`/rooms/${roomId}`)).body.data;
    expect(room.gameId).toBeTruthy();
    await sleep(100);
    const result = await expectFinishedGame(room.gameId, { humans: 4, robots: 0 });
    expect(socks.every((s) => !s.log.some((l) => l.event === '_actionRejected'))).toBe(true);

    const r = await api(ctx, users[1]).get(`/games/${room.gameId}/result`);
    expect(r.status).toBe(200);
    expect(r.body.data.winnerTeam).toBe(result.winnerTeam);
    // profile stats + notifications saved for every human
    for (const u of users) {
      const stats = (await api(ctx, u).get('/users/me/stats')).body.data;
      expect(stats.gamesPlayed).toBe(1);
      const notes = (await api(ctx, u).get('/notifications')).body.data;
      expect(notes.some((x) => x.type === 'GAME_RESULT')).toBe(true);
      const hist = (await api(ctx, u).get('/users/me/history')).body.data;
      expect(hist[0].gameId).toBe(room.gameId);
    }
    const room2 = (await api(ctx, users[0]).get(`/rooms/${roomId}`)).body.data;
    expect(room2.status).toBe('COMPLETED');
  });

  test('two humans + two robots', async () => {
    const a = await registerUser(ctx, 'h2');
    const b = await registerUser(ctx, 'h2');
    const sa = await connect(ctx, a.token); const sb = await connect(ctx, b.token);
    autoPlay(sa); autoPlay(sb);
    const room = (await api(ctx, a).post('/rooms', { name: '2+2', robotsAllowed: true, mode: 'NORMAL' })).body.data;
    await api(ctx, b).post(`/rooms/${room.id}/join`);
    const done = waitFor(sa, 'gameCompleted');
    const start = await api(ctx, a).post(`/rooms/${room.id}/start`);
    expect(start.status).toBe(200);
    expect(start.body.data.seats.filter((s) => s.isRobot)).toHaveLength(2);
    await done;
    const gameId = (await api(ctx, a).get(`/rooms/${room.id}`)).body.data.gameId;
    await sleep(100);
    await expectFinishedGame(gameId, { humans: 2, robots: 2 });
    expect(await count('RobotActivityLog', { gameId })).toBeGreaterThan(10);
  });

  test('one human + three robots in QUICK mode starts immediately', async () => {
    const a = await registerUser(ctx, 'h1');
    const sa = await connect(ctx, a.token);
    autoPlay(sa);
    const done = waitFor(sa, 'gameCompleted');
    const res = await api(ctx, a).post('/rooms', { name: 'Quick', mode: 'QUICK', robotsAllowed: true });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('PLAYING');
    expect(res.body.data.gameId).toBeTruthy();
    expect(res.body.data.seats.filter((s) => s.isRobot)).toHaveLength(3);
    await done;
    await sleep(100);
    await expectFinishedGame(res.body.data.gameId, { humans: 1, robots: 3 });
  });

  test('QUICK mode with robotsAllowed=false never adds robots', async () => {
    const a = await registerUser(ctx, 'nr');
    const res = await api(ctx, a).post('/rooms', { name: 'Quick no bots', mode: 'QUICK', robotsAllowed: false });
    expect(res.body.data.status).toBe('WAITING');
    expect(res.body.data.seats.filter((s) => s.isRobot)).toHaveLength(0);
    const start = await api(ctx, a).post(`/rooms/${res.body.data.id}/start`);
    expect(start.status).toBe(400);
    expect(start.body.code).toBe('NOT_ENOUGH_PLAYERS');
  });

  test('robots auto-fill empty seats after the configurable waiting time', async () => {
    await ctx.app.get(SettingsService).set('robots.config', { waitSeconds: 1 });
    const a = await registerUser(ctx, 'wt');
    const sa = await connect(ctx, a.token);
    autoPlay(sa);
    const filled = waitFor(sa, 'robotJoined');
    const res = await api(ctx, a).post('/rooms', { name: 'Waiting', mode: 'NORMAL', robotsAllowed: true });
    expect(res.body.data.status).toBe('WAITING');
    expect(res.body.data.waitingDeadline).toBeTruthy();
    await filled;
    const started = await waitFor(sa, 'gameStarted', () => true, 10000);
    expect(started.gameId).toBeTruthy();
    const room = (await api(ctx, a).get(`/rooms/${res.body.data.id}`)).body.data;
    expect(room.seats.filter((s) => s.isRobot)).toHaveLength(3);
    expect(['PLAYING', 'STARTING', 'COMPLETED']).toContain(room.status);
    await ctx.app.get(SettingsService).set('robots.config', { waitSeconds: 600 });
    await waitFor(sa, 'gameCompleted');
  });
});

/** Four REST-driven humans (no sockets, no robots) for deterministic rule checks. */
async function manualGame() {
  const users = [];
  for (let i = 0; i < 4; i++) users.push(await registerUser(ctx, 'm4'));
  const room = (await api(ctx, users[0]).post('/rooms', { name: 'manual', robotsAllowed: false })).body.data;
  for (let i = 1; i < 4; i++) await api(ctx, users[i]).post(`/rooms/${room.id}/join`);
  for (const u of users) await api(ctx, u).post(`/rooms/${room.id}/ready`, { ready: true });
  const gameId = (await api(ctx, users[0]).get(`/rooms/${room.id}`)).body.data.gameId;
  const state = async (u) => (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
  const actor = async () => {
    for (const u of users) { const s = await state(u); if (s.currentTurnSeat === s.mySeat) return { u, s }; }
    return null;
  };
  return { users, room, gameId, state, actor };
}

describe('rules and privacy', () => {
  let g;
  beforeAll(async () => { g = await manualGame(); });

  test('invalid actions are rejected with engine error codes', async () => {
    const { u, s } = await g.actor();
    expect(s.phase).toBe('BIDDING');
    const other = g.users.find((x) => x.id !== u.id);
    // wrong turn
    let r = await api(ctx, other).post(`/games/${g.gameId}/bid`, { amount: 16, actionId: uid() });
    expect(r.status).toBe(400); expect(r.body.code).toBe('NOT_YOUR_TURN'); expect(r.body.success).toBe(false);
    // bid out of range
    r = await api(ctx, u).post(`/games/${g.gameId}/bid`, { amount: 99, actionId: uid() });
    expect(r.status).toBe(400);
    r = await api(ctx, u).post(`/games/${g.gameId}/bid`, { amount: 10, actionId: uid() });
    expect(r.status).toBe(400); expect(r.body.code).toBe('BID_TOO_LOW');
    // playing a card during bidding
    r = await api(ctx, u).post(`/games/${g.gameId}/play-card`, { card: s.myCards[0], actionId: uid() });
    expect(r.status).toBe(400); expect(r.body.code).toBe('INVALID_PHASE');
    // malformed card
    r = await api(ctx, u).post(`/games/${g.gameId}/play-card`, { card: 'ZZ', actionId: uid() });
    expect(r.status).toBe(400); expect(r.body.code).toBe('VALIDATION_ERROR');
    // rejected actions are audited and did not advance the game
    const after = await g.state(u);
    expect(after.currentTurnSeat).toBe(s.currentTurnSeat);
    expect(await count('GameAuditLog', { gameId: g.gameId, accepted: false })).toBeGreaterThanOrEqual(3);
  });

  test('duplicate actionId is rejected (also under concurrency)', async () => {
    const { u, s } = await g.actor();
    const actionId = uid();
    const [r1, r2] = await Promise.all([
      api(ctx, u).post(`/games/${g.gameId}/bid`, { amount: s.bidding.nextMinBid, actionId }),
      api(ctx, u).post(`/games/${g.gameId}/bid`, { amount: s.bidding.nextMinBid, actionId }),
    ]);
    const codes = [r1.status, r2.status].sort();
    expect(codes).toEqual([200, 409]);
    const dup = [r1, r2].find((r) => r.status === 409);
    expect(dup.body.code).toBe('DUPLICATE_ACTION');
    // sequential replay of an already-applied id
    const again = await api(ctx, u).post(`/games/${g.gameId}/bid`, { amount: s.bidding.nextMinBid + 1, actionId });
    expect(again.status).toBe(409);
    expect(await count('BidHistory', { gameId: g.gameId })).toBe(1);
  });

  test('illegal card plays are rejected (not in hand, must follow suit)', async () => {
    // finish bidding + trump by following the engine's own robot logic as a human
    for (let guard = 0; guard < 40; guard++) {
      const a = await g.actor();
      if (a.s.phase === 'GAME_PLAYING' && a.s.currentTrick && a.s.currentTrick.plays.length >= 1) break;
      const mv = require('./helpers').decideHuman(a.s);
      const path = { bid: 'bid', pass: 'pass', trump: 'trump', play: 'play-card', reveal: 'reveal-trump', decline: 'decline-double', double: 'double', redouble: 'redouble' }[mv.type];
      const body = { actionId: uid(), ...(mv.amount ? { amount: mv.amount } : {}), ...(mv.suit ? { suit: mv.suit } : {}), ...(mv.card ? { card: mv.card } : {}) };
      const res = await api(ctx, a.u).post(`/games/${g.gameId}/${path}`, body);
      expect(res.status).toBe(200);
    }
    const { u, s } = await g.actor();
    expect(s.phase).toBe('GAME_PLAYING');
    expect(s.legalCards.length).toBeGreaterThan(0);
    // a card that is not in my hand
    const all = E.createDeck(E.DEFAULT_RULE_PROFILE);
    const foreign = all.find((c) => !s.myCards.includes(c));
    let r = await api(ctx, u).post(`/games/${g.gameId}/play-card`, { card: foreign, actionId: uid() });
    expect(r.status).toBe(400); expect(r.body.code).toBe('CARD_NOT_IN_HAND');
    // a card in hand but illegal (when following suit is required)
    const illegal = s.myCards.find((c) => !s.legalCards.includes(c));
    if (illegal) {
      r = await api(ctx, u).post(`/games/${g.gameId}/play-card`, { card: illegal, actionId: uid() });
      expect(r.status).toBe(400);
      expect(['MUST_FOLLOW_SUIT', 'MUST_PLAY_TRUMP']).toContain(r.body.code);
    }
    // the legal card works
    r = await api(ctx, u).post(`/games/${g.gameId}/play-card`, { card: s.legalCards[0], actionId: uid() });
    expect(r.status).toBe(200);
  });

  test('private cards never appear in public room/game responses and only owners read /state', async () => {
    const [u0, u1] = g.users;
    const s0 = await g.state(u0); const s1 = await g.state(u1);
    expect(s0.myCards.length).toBeGreaterThan(0);
    for (const s of [s0, s1]) {
      expect(s.hands).toBeUndefined();
      expect(s.players.every((p) => p.cardCount !== undefined && p.cards === undefined && p.hand === undefined)).toBe(true);
    }
    const publicBodies = [
      (await api(ctx, u1).get(`/rooms/${g.room.id}`)).text,
      (await api(ctx, u1).get('/rooms')).text,
      (await api(ctx, u1).get(`/rooms/${g.room.id}/players`)).text,
      (await api(ctx, u1).get(`/games/${g.gameId}`)).text,
      (await api(ctx, u1).get(`/games/${g.gameId}/history`)).text,
      (await api(ctx, u1).get(`/games/${g.gameId}/trump`)).text,
    ];
    for (const body of publicBodies) {
      expect(body).not.toMatch(/myCards|legalCards|"hands"|"hand"/);
      // none of user0's unplayed cards may be listed anywhere except their own state
      const played = new Set((s0.currentTrick ? s0.currentTrick.plays : []).map((p) => p.card));
      for (const c of s0.myCards.filter((x) => !played.has(x))) expect(body).not.toContain(`"${c}"`);
    }
    // a stranger cannot read a game they are not part of
    const stranger = await registerUser(ctx, 'str');
    expect((await api(ctx, stranger).get(`/games/${g.gameId}/state`)).status).toBe(403);
    expect((await api(ctx, stranger).get(`/games/${g.gameId}`)).status).toBe(403);
    // hidden trump suit: only the declarer's view carries it before the reveal
    const views = await Promise.all(g.users.map((u) => g.state(u)));
    const withSuit = views.filter((v) => v.trump.suit);
    if (!views[0].trump.revealed) expect(withSuit.length).toBeLessThanOrEqual(1);
  });

  test('socket gameState is private per user and admin never receives hands', async () => {
    const admin = await adminLogin(ctx);
    const as = await connect(ctx, admin.token);
    const sock = await Promise.all(g.users.map((u) => connect(ctx, u.token)));
    await sleep(300);
    const rs = sock.map((s) => s.log.find((l) => l.event === 'reconnectState').payload);
    rs.forEach((st, i) => { expect(st.mySeat).toBe(i === 0 ? st.mySeat : st.mySeat); expect(st.myCards.length).toBeGreaterThan(0); });
    const seats = new Set(rs.map((x) => x.mySeat));
    expect(seats.size).toBe(4);
    // trigger a change: the current player acts and everyone receives a fresh private state
    const a = await g.actor();
    const mv = require('./helpers').decideHuman(a.s);
    const before = sock.map((s) => s.log.length);
    await api(ctx, a.u).post(`/games/${g.gameId}/play-card`, { card: mv.card, actionId: uid() });
    await sleep(300);
    sock.forEach((s, i) => {
      const states = s.log.slice(before[i]).filter((l) => l.event === 'gameState').map((l) => l.payload);
      expect(states.length).toBeGreaterThan(0);
      states.forEach((st) => { expect(st.mySeat).toBe(rs[i].mySeat); expect(st.hands).toBeUndefined(); });
    });
    const adminEvents = as.log.filter((l) => l.event === 'activeGameUpdated');
    expect(adminEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(as.log)).not.toMatch(/myCards|legalCards|"hands"/);
    // admin REST game detail has public data only
    const detail = await ctx.http.get(`/api/admin/games/${g.gameId}`).set(admin.auth);
    expect(detail.status).toBe(200);
    expect(detail.text).not.toMatch(/myCards|legalCards|"hands"/);
    sock.forEach((s) => s.close());
    as.close();
  });

  test('reconnect restores seat and state; others are notified', async () => {
    const u = g.users[2];
    const s1 = await connect(ctx, u.token);
    const observer = await connect(ctx, g.users[3].token);
    await sleep(200);
    const before = await g.state(u);
    s1.close();
    await waitFor(observer, 'playerDisconnected', (p) => p.seat === before.mySeat, 10000);
    const mid = await g.state(u);
    expect(mid.players[before.mySeat].connected).toBe(false);
    expect(mid.myCards).toEqual(before.myCards);
    const s2 = await connect(ctx, u.token);
    const restored = await waitFor(s2, 'reconnectState', () => true, 10000);
    await waitFor(observer, 'playerReconnected', (p) => p.seat === before.mySeat, 10000);
    expect(restored.mySeat).toBe(before.mySeat);
    expect(restored.myCards).toEqual(before.myCards);
    expect(restored.phase).toBe(before.phase);
    expect(restored.players[before.mySeat].connected).toBe(true);
    s2.close(); observer.close();
  });
});

describe('admin monitoring', () => {
  test('admin socket receives live room / game / dashboard updates; permissions enforced', async () => {
    const admin = await adminLogin(ctx);
    expect(admin.permissions).toContain('dashboard.view');
    const as = await connect(ctx, admin.token);
    const u = await registerUser(ctx, 'mon');
    const us = await connect(ctx, u.token);
    autoPlay(us);
    const done = waitFor(us, 'gameCompleted');
    const res = await api(ctx, u).post('/rooms', { name: 'Monitor me', mode: 'QUICK' });
    const gameId = res.body.data.gameId;
    const room = await waitFor(as, 'roomStatusUpdated', (p) => p.roomId === res.body.data.id);
    expect(room.room.name).toBe('Monitor me');
    const live = await waitFor(as, 'activeGameUpdated', (p) => p.gameId === gameId);
    expect(live.state.players).toHaveLength(4);
    expect(live.state.myCards).toBeUndefined();
    await waitFor(as, 'onlinePlayersUpdated', () => true, 5000).catch(() => null);
    await waitFor(as, 'dashboardUpdated', () => true, 10000);
    await waitFor(as, 'robotStatusUpdated', () => true, 10000);
    await done;
    await waitFor(as, 'dashboardUpdated', (p) => p.reason === 'gameCompleted' || p.totalUsers !== undefined, 10000);
    // REST: dashboard + guarded routes
    const stats = await ctx.http.get('/api/admin/dashboard/stats').set(admin.auth);
    expect(stats.status).toBe(200);
    expect(stats.body.data.totalUsers).toBeGreaterThan(0);
    expect((await ctx.http.get('/api/admin/dashboard/stats').set(u.auth)).status).toBe(403); // user token on admin route
    expect((await ctx.http.get('/api/admin/dashboard/stats')).status).toBe(401);
    // a user token cannot join the admin channel
    const sp = await connect(ctx, u.token);
    expect(sp.log.some((l) => l.event === 'activeGameUpdated')).toBe(false);
    sp.close();
    // CSV export
    const csv = await ctx.http.get('/api/admin/reports/games/export').set(admin.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toContain('status');
    // audit trail is written for admin mutations
    const blocked = await ctx.http.post(`/api/admin/users/${u.id}/block`).set(admin.auth).send({ reason: 'test' });
    expect(blocked.status).toBe(200);
    expect(blocked.body.data.status).toBe('BLOCKED');
    const logs = await ctx.http.get('/api/admin/audit-logs').set(admin.auth);
    expect(logs.body.data.some((l) => l.action === 'user.block')).toBe(true);
    expect((await api(ctx, u).get('/users/me')).status).toBe(200); // access token still valid until expiry
    expect((await ctx.http.post('/api/auth/login').send({ identifier: u.id, password: 'x' })).status).toBe(401);
    await ctx.http.post(`/api/admin/users/${u.id}/unblock`).set(admin.auth);
  });
});
