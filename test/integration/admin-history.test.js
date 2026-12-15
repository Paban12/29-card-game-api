'use strict';
const { boot, adminLogin, registerUser, api } = require('./helpers');

let ctx; let admin; let user; let gameId;
const get = (p) => ctx.http.get('/api' + p).set(admin.auth);

beforeAll(async () => {
  ctx = await boot();
  admin = await adminLogin(ctx);
  user = await registerUser(ctx, 'hist');
  const ds = ctx.ds;
  const tx = ds.getRepository('CoinTransaction');
  await tx.save({ userId: user.id, amount: 500, type: 'ADMIN_ADJUST', refId: 'h1', balanceAfter: 500, note: 'bonus' });
  await tx.save({ userId: user.id, amount: -200, type: 'STORE_PURCHASE', refId: 'card-back-gold', balanceAfter: 300, note: null });
  await tx.save({ userId: user.id, amount: 50, type: 'DAILY_CLAIM', refId: 'h3', balanceAfter: 350, note: null });
  const game = await ds.getRepository('Game').save({ status: 'COMPLETED', phase: 'GAME_COMPLETED', roundNumber: 1, startedAt: new Date('2026-01-10T10:00:00Z'), endedAt: new Date('2026-01-10T10:20:00Z') });
  gameId = game.id;
  for (let seat = 0; seat < 4; seat++) {
    await ds.getRepository('GamePlayer').save({ gameId, seat, team: seat % 2 ? 'B' : 'A', username: seat === 0 ? user.username : `bot${seat}`, isRobot: seat !== 0, userId: seat === 0 ? user.id : null });
  }
  await ds.getRepository('GameResult').save({ gameId, winnerTeam: 'A', scoreA: 6, scoreB: -2, rounds: 1 });
  await ds.getRepository('GameRound').save({ gameId, roundNumber: 1, dealerSeat: 0, status: 'COMPLETED', contractAmount: 17, contractTeam: 'A', contractSeat: 0, trumpSuit: 'H', multiplier: 2, success: true });
  await ds.getRepository('Game').save({ status: 'PLAYING', phase: 'BIDDING', roundNumber: 1, startedAt: new Date() });
});
afterAll(async () => { if (ctx) await ctx.close(); });

describe('admin history endpoints', () => {
  test('require an admin token', async () => {
    for (const p of ['/admin/history/games', '/admin/history/coins', '/admin/history/purchases', '/admin/history/robots', '/admin/dashboard/insights']) {
      expect((await ctx.http.get('/api' + p)).status).toBe(401);
    }
    expect((await ctx.http.get('/api/admin/history/coins').set(user.auth)).status).toBeGreaterThanOrEqual(401);
  });

  test('game history lists only finished games with winner, trump and duration', async () => {
    const r = await get('/admin/history/games');
    expect(r.status).toBe(200);
    expect(r.body.data.map((g) => g.id)).toEqual([gameId]);
    const g = r.body.data[0];
    expect(g.winnerTeam).toBe('A');
    expect(g.durationSec).toBe(1200);
    expect(g.rounds[0]).toMatchObject({ trumpSuit: 'H', multiplier: 2, contractAmount: 17 });
    expect(r.body.meta.total).toBe(1);
  });

  test('game history filters by user, player name, date range and rejects bad dates', async () => {
    expect((await get(`/admin/history/games?userId=${user.id}`)).body.meta.total).toBe(1);
    expect((await get(`/admin/history/games?search=${user.username}`)).body.meta.total).toBe(1);
    expect((await get('/admin/history/games?from=2026-01-11')).body.meta.total).toBe(0);
    expect((await get('/admin/history/games?from=2026-01-10&to=2026-01-10')).body.meta.total).toBe(1);
    expect((await get('/admin/history/games?from=nope')).status).toBe(400);
    const bad = await get('/admin/history/games?from=2026-02-01&to=2026-01-01');
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].field).toBe('to');
  });

  test('game detail works for a finished game and refuses a running one', async () => {
    const r = await get(`/admin/history/games/${gameId}`);
    expect(r.status).toBe(200);
    expect(r.body.data.tricksStored).toBe(false);
    const running = await ctx.ds.getRepository('Game').findOne({ where: { status: 'PLAYING' } });
    expect((await get(`/admin/history/games/${running.id}`)).status).toBe(409);
    expect((await get('/admin/history/games/00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });

  test('coin history filters by type, direction, user and sorts by amount', async () => {
    const all = await get(`/admin/history/coins?userId=${user.id}&sort=amount:asc`);
    expect(all.body.data[0].amount).toBeLessThan(0);
    expect(all.body.data[0].username).toBe(user.username);
    expect((await get(`/admin/history/coins?userId=${user.id}&type=DAILY_CLAIM`)).body.meta.total).toBe(1);
    expect((await get(`/admin/history/coins?userId=${user.id}&direction=debit`)).body.meta.total).toBe(1);
    expect((await get(`/admin/history/coins?search=${user.username}&limit=2`)).body.data).toHaveLength(2);
  });

  test('purchase history only returns purchase types', async () => {
    const r = await get(`/admin/history/purchases?userId=${user.id}`);
    expect(r.body.data.map((t) => t.type)).toEqual(['STORE_PURCHASE']);
    expect(r.body.data[0].refId).toBe('card-back-gold');
  });

  test('robot history is paginated and filterable', async () => {
    await ctx.ds.getRepository('RobotActivityLog').save({ gameId, seat: 1, robotName: 'Rusty', difficulty: 'HARD', actionType: 'bid', payload: { amount: 17 }, delayMs: 300, success: true });
    const r = await get('/admin/history/robots?search=rust&difficulty=hard');
    expect(r.body.meta.total).toBe(1);
    expect(r.body.data[0]).toMatchObject({ robotName: 'Rusty', actionType: 'bid' });
    expect((await get('/admin/history/robots?success=false')).body.meta.total).toBe(0);
  });

  test('user timeline merges sources and filters by type', async () => {
    const r = await get(`/admin/users/${user.id}/timeline`);
    expect(r.status).toBe(200);
    const types = new Set(r.body.data.map((i) => i.type));
    for (const t of ['login', 'game', 'coin', 'purchase', 'reward']) expect(types.has(t)).toBe(true);
    const only = await get(`/admin/users/${user.id}/timeline?type=purchase`);
    expect(only.body.data.every((i) => i.type === 'purchase')).toBe(true);
    expect((await get(`/admin/users/${user.id}/timeline?type=bogus`)).status).toBe(400);
    expect((await get('/admin/users/00000000-0000-0000-0000-000000000000/timeline')).status).toBe(404);
  });

  test('audit logs accept search and date filters', async () => {
    const r = await get('/admin/audit-logs?type=admin&search=login&from=2020-01-01');
    expect(r.status).toBe(200);
    expect((await get('/admin/audit-logs?from=2999-01-01')).body.meta.total).toBe(0);
  });

  test('dashboard insights returns coins in circulation and top players', async () => {
    await ctx.ds.getRepository('UserProfile').update({ userId: user.id }, { gamesPlayed: 4, gamesWon: 3 });
    const r = await get('/admin/dashboard/insights');
    expect(r.status).toBe(200);
    expect(r.body.data.coins.inCirculation).toBeGreaterThanOrEqual(0);
    expect(r.body.data.topPlayers.find((p) => p.userId === user.id)).toMatchObject({ gamesWon: 3, winRate: 75 });
  });

  test('broadcast validates input, notifies active users and is audited', async () => {
    expect((await ctx.http.post('/api/admin/broadcast').set(admin.auth).send({ title: 'x' })).status).toBe(400);
    const r = await ctx.http.post('/api/admin/broadcast').set(admin.auth).send({ title: 'Maintenance tonight', body: 'Back at 10pm' });
    expect(r.status).toBe(200);
    expect(r.body.data.recipients).toBeGreaterThanOrEqual(1);
    const mine = await api(ctx, user).get('/notifications');
    expect(mine.body.data.some((n) => n.title === 'Maintenance tonight')).toBe(true);
    const log = await get('/admin/audit-logs?type=admin&action=broadcast.send');
    expect(log.body.meta.total).toBe(1);
  });
});
