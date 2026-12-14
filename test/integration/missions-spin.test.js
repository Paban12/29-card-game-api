'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');
const { GameRewardsService, MissionsService, SpinService } = require('../../src/modules/rewards');
const { SPIN_TABLE, MISSION_TEMPLATES } = require('../../src/modules/rewards/missions');

let ctx; let missions; let spin; let gameRewards;
beforeAll(async () => {
  ctx = await boot();
  const get = (c) => ctx.app.get(c, { strict: false });
  missions = get(MissionsService); spin = get(SpinService); gameRewards = get(GameRewardsService);
});
afterAll(async () => { if (ctx) await ctx.close(); });

const DAY = 86400000;
const balanceOf = async (u) => (await api(ctx, u).get('/wallet')).body.data.balance;
const players = (u) => [{ seat: 0, userId: u.id, isRobot: false }, { seat: 1, userId: null, isRobot: true }, { seat: 2, userId: null, isRobot: true }, { seat: 3, userId: null, isRobot: true }];

describe('daily missions', () => {
  test('3 missions per day, stable within the day, with progress and reward', async () => {
    const u = await registerUser(ctx, 'mis');
    const a = (await api(ctx, u).get('/missions/daily')).body.data;
    const b = (await api(ctx, u).get('/missions/daily')).body.data;
    expect(a.missions).toHaveLength(3);
    expect(b.missions.map((m) => m.key)).toEqual(a.missions.map((m) => m.key));
    expect(a.resetsAt).toBeTruthy();
    expect(a.timezone).toBe('Asia/Kolkata');
    a.missions.forEach((m) => expect(m).toMatchObject({ progress: 0, status: 'IN_PROGRESS' }));
    expect(MISSION_TEMPLATES.length).toBeGreaterThanOrEqual(5);
  });

  test('progress comes from game events (Jack tricks, 20+ bid, matches) and is capped at the target', async () => {
    const u = await registerUser(ctx, 'evt');
    const day = (await missions.daily(u.id)).missions;
    // force a known set: jack tricks + bid 20 + games played
    const repo = ctx.ds.getRepository('UserMission');
    await repo.delete({ userId: u.id });
    const tpl = await ctx.ds.getRepository('MissionTemplate').find();
    const dayKey = day[0] && (await missions.today()).day;
    for (const k of ['jack_3_tricks', 'bid_20', 'play_2_games']) {
      const t = tpl.find((x) => x.key === k);
      await repo.save({ userId: u.id, day: dayKey, templateKey: k, progress: 0, target: t.target, rewardCoins: t.rewardCoins });
    }
    const tricks = [0, 1, 2, 3].map((n) => ({ winnerSeat: 0, plays: [{ seat: 0, card: 'JH' }, { seat: 1, card: '7H' }], n }));
    tricks.push({ winnerSeat: 1, plays: [{ seat: 0, card: 'JS' }, { seat: 1, card: 'AS' }] }); // lost with a Jack: no credit
    tricks.push({ winnerSeat: 0, plays: [{ seat: 0, card: 'KS' }, { seat: 1, card: '7S' }] }); // won without a Jack: no credit
    await gameRewards.onRound(players(u), { bid: 21, result: { declarerSeat: 0, winnerTeam: 'A' }, _tricks: tricks });
    await gameRewards.onRound(players(u), { bid: 19, result: { declarerSeat: 0, winnerTeam: 'A' }, _tricks: [] }); // bid below 20
    let m = (await missions.daily(u.id)).missions;
    expect(m.find((x) => x.key === 'jack_3_tricks')).toMatchObject({ progress: 3, status: 'COMPLETED' });
    expect(m.find((x) => x.key === 'bid_20')).toMatchObject({ progress: 1, status: 'COMPLETED' });
    const game = { id: `g-${u.id}`, roomId: null };
    const result = { winnerTeam: 'A', draw: false, rounds: [{ declarerTeam: 'A', success: true, bid: 20, multiplier: 1 }] };
    await gameRewards.onMatchFinished(game, players(u), result);
    m = (await missions.daily(u.id)).missions;
    expect(m.find((x) => x.key === 'play_2_games').progress).toBe(1);
    await gameRewards.onMatchFinished({ ...game, id: `${game.id}-2` }, players(u), result);
    m = (await missions.daily(u.id)).missions;
    expect(m.find((x) => x.key === 'play_2_games')).toMatchObject({ progress: 2, status: 'COMPLETED' });
  });

  test('claim pays once through the ledger (type MISSION), is idempotent and rejects unfinished missions', async () => {
    const u = await registerUser(ctx, 'clm');
    const list = (await api(ctx, u).get('/missions/daily')).body.data.missions;
    const m = list[0];
    const early = await api(ctx, u).post(`/missions/${m.id}/claim`);
    expect(early.status).toBe(400);
    expect(early.body.code).toBe('MISSION_NOT_COMPLETED');
    await ctx.ds.getRepository('UserMission').update({ id: m.id }, { progress: m.target });
    const before = await balanceOf(u);
    const c1 = await api(ctx, u).post(`/missions/${m.id}/claim`);
    expect(c1.status).toBe(200);
    expect(c1.body.data).toMatchObject({ claimed: true, rewardCoins: m.rewardCoins });
    const c2 = await api(ctx, u).post(`/missions/${m.id}/claim`);
    expect(c2.body.data).toMatchObject({ claimed: false, alreadyClaimed: true });
    expect(await balanceOf(u)).toBe(before + m.rewardCoins);
    const rows = await ctx.ds.getRepository('CoinTransaction').find({ where: { userId: u.id, type: 'MISSION' } });
    expect(rows).toHaveLength(1);
    const after = (await api(ctx, u).get('/missions/daily')).body.data.missions.find((x) => x.id === m.id);
    expect(after.status).toBe('CLAIMED');
    // someone else's mission is not claimable
    const other = await registerUser(ctx, 'oth');
    const steal = await api(ctx, other).post(`/missions/${m.id}/claim`);
    expect(steal.status).toBe(404);
  });

  test('missions reset at midnight Asia/Kolkata: a new day gives fresh missions and old ones expire', async () => {
    const u = await registerUser(ctx, 'rst');
    const d1 = await missions.daily(u.id);
    const old = d1.missions[0];
    await ctx.ds.getRepository('UserMission').update({ id: old.id }, { progress: old.target });
    const real = missions.clock;
    missions.clock = () => Date.now() + DAY;
    try {
      const d2 = await missions.daily(u.id);
      expect(d2.day).not.toBe(d1.day);
      expect(d2.missions.every((m) => m.progress === 0)).toBe(true);
      await expect(missions.claim(u.id, old.id)).rejects.toMatchObject({ code: 'MISSION_EXPIRED' });
    } finally { missions.clock = real; }
  });
});

describe('lucky spin', () => {
  test('one free spin per day; reward is inside the table and credited once', async () => {
    const u = await registerUser(ctx, 'spn');
    const st = (await api(ctx, u).get('/rewards/spin')).body.data;
    expect(st.canSpin).toBe(true);
    expect(st.table.length).toBe(SPIN_TABLE.length);
    const before = await balanceOf(u);
    const r = await api(ctx, u).post('/rewards/spin');
    expect(r.status).toBe(200);
    const reward = r.body.data.reward;
    expect(SPIN_TABLE.some((t) => t.key === reward.key && t.amount === reward.amount && t.kind === reward.kind)).toBe(true);
    if (reward.kind === 'COINS') {
      expect(reward.amount).toBeGreaterThanOrEqual(20);
      expect(reward.amount).toBeLessThanOrEqual(500);
      expect(await balanceOf(u)).toBe(before + reward.amount);
    } else expect(await balanceOf(u)).toBe(before);
    const again = await api(ctx, u).post('/rewards/spin');
    expect(again.body.data).toMatchObject({ spun: false, alreadySpun: true });
    expect(again.body.data.reward).toEqual(reward);
    expect(again.body.data.status.canSpin).toBe(false);
    expect(await ctx.ds.getRepository('UserSpin').count({ where: { userId: u.id } })).toBe(1);
    expect(await ctx.ds.getRepository('CoinTransaction').count({ where: { userId: u.id, type: 'SPIN' } })).toBe(reward.kind === 'COINS' ? 1 : 0);
  });

  test('parallel spins still pay once; the next day allows another spin; rng drives the weighted pick', async () => {
    const u = await registerUser(ctx, 'par');
    const res = await Promise.all([1, 2, 3].map(() => spin.spin(u.id)));
    expect(res.filter((x) => x.spun)).toHaveLength(1);
    const real = spin.clock; const realRng = spin.rng;
    spin.clock = () => Date.now() + DAY;
    spin.rng = () => 0; // first row of the table
    try {
      const next = await spin.spin(u.id);
      expect(next.spun).toBe(true);
      expect(next.reward.key).toBe(SPIN_TABLE[0].key);
      spin.rng = (total) => total - 1; // last row
      const rows = await spin.table();
      expect(spin.choose(rows).key).toBe(rows[rows.length - 1].key);
    } finally { spin.clock = real; spin.rng = realRng; }
  });

  test('admin can read mission templates and spin table (settings.view) and edit weights', async () => {
    const admin = await adminLogin(ctx);
    const t = await ctx.http.get('/api/admin/missions/templates').set(admin.auth);
    expect(t.status).toBe(200);
    expect(t.body.data.length).toBeGreaterThanOrEqual(5);
    const sp = await ctx.http.get('/api/admin/spin-table').set(admin.auth);
    expect(sp.body.data.map((r) => r.key)).toContain('coins_500');
    const up = await ctx.http.put('/api/admin/spin-table/coins_500').set(admin.auth).send({ weight: 3 });
    expect(up.status).toBe(200);
    expect(up.body.data.weight).toBe(3);
    await ctx.http.put('/api/admin/spin-table/coins_500').set(admin.auth).send({ weight: 2 });
    const anon = await ctx.http.get('/api/admin/spin-table');
    expect([401, 403]).toContain(anon.status);
  });
});
