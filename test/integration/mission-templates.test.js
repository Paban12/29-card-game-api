'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');
const { MissionsService } = require('../../src/modules/rewards');

let ctx; let admin; let missions;
beforeAll(async () => { ctx = await boot(); admin = await adminLogin(ctx); missions = ctx.app.get(MissionsService, { strict: false }); });
afterAll(async () => { if (ctx) await ctx.close(); });
const a = () => ({
  get: (p) => ctx.http.get('/api/admin' + p).set(admin.auth),
  post: (p, b) => ctx.http.post('/api/admin' + p).set(admin.auth).send(b),
  put: (p, b) => ctx.http.put('/api/admin' + p).set(admin.auth).send(b),
  del: (p) => ctx.http.delete('/api/admin' + p).set(admin.auth),
});
const good = { title: 'Win tricks', description: 'Win three rounds today', metric: 'ROUNDS_WON', target: 3, rewardCoins: 40, xpReward: 15, difficulty: 'MEDIUM' };

describe('mission templates admin', () => {
  test('seeded defaults are listed with completion counts', async () => {
    const r = await a().get('/missions/templates');
    expect(r.status).toBe(200);
    const list = r.body.data;
    expect(list.length).toBeGreaterThanOrEqual(6);
    expect(list[0]).toMatchObject({ assigned: expect.any(Number), completed: expect.any(Number), claimed: expect.any(Number) });
  });

  test('validation rejects bad metric, target, reward and date order', async () => {
    for (const bad of [{ ...good, metric: 'USE_PAIR' }, { ...good, target: 0 }, { ...good, rewardCoins: -1 }, { ...good, title: 'x' }, { ...good, startDate: '2026-12-10', endDate: '2026-12-01' }, { ...good, startDate: 'tomorrow' }]) {
      const r = await a().post('/missions/templates', bad);
      expect(r.status).toBe(400);
    }
  });

  test('create, edit, disable, reorder and delete are audited; players see DB templates with XP', async () => {
    const created = (await a().post('/missions/templates', good)).body.data;
    expect(created).toMatchObject({ metric: 'ROUNDS_WON', xpReward: 15, difficulty: 'MEDIUM', active: true });
    const upd = await a().put(`/missions/templates/${created.key}`, { rewardCoins: 55, active: false });
    expect(upd.body.data).toMatchObject({ rewardCoins: 55, active: false });
    expect((await a().put(`/missions/templates/${created.key}`, { target: 0 })).status).toBe(400);
    expect((await a().put('/missions/templates/nope', { target: 2 })).status).toBe(404);

    const keys = (await a().get('/missions/templates')).body.data.map((t) => t.key).reverse();
    const re = await a().put('/missions/templates-order', { keys });
    expect(re.body.data.map((t) => t.key)).toEqual(keys);
    expect((await a().put('/missions/templates-order', { keys: keys.slice(1) })).status).toBe(400);

    // only the new template is active + in date range => the player must get it (and its XP) from the DB
    const repo = ctx.ds.getRepository('MissionTemplate');
    await repo.update({ active: true }, { active: false });
    await repo.update({ key: created.key }, { active: true, startDate: '2000-01-01', endDate: '2999-12-31' });
    const u = await registerUser(ctx, 'tpl');
    const day = (await api(ctx, u).get('/missions/daily')).body.data.missions;
    expect(day).toHaveLength(1);
    expect(day[0]).toMatchObject({ key: created.key, xpReward: 15, difficulty: 'MEDIUM', target: 3 });

    // a template that has not started yet is not handed out
    await repo.update({ key: created.key }, { startDate: '2999-01-01', endDate: null });
    const u2 = await registerUser(ctx, 'tp2');
    expect((await api(ctx, u2).get('/missions/daily')).body.data.missions).toHaveLength(0);

    const del = await a().del(`/missions/templates/${created.key}`);
    expect(del.body.data).toMatchObject({ deleted: true });
    expect((await a().del(`/missions/templates/${created.key}`)).status).toBe(404);
    const logs = await ctx.ds.getRepository('AdminActivityLog').find();
    for (const act of ['mission.create', 'mission.update', 'mission.reorder', 'mission.delete']) expect(logs.some((l) => l.action === act)).toBe(true);
  });

  test('claiming a completed mission pays the XP reward', async () => {
    const repo = ctx.ds.getRepository('MissionTemplate');
    await repo.update({ active: true }, { active: false });
    const t = (await a().post('/missions/templates', { ...good, target: 1, xpReward: 40 })).body.data;
    const u = await registerUser(ctx, 'xp');
    const m = (await api(ctx, u).get('/missions/daily')).body.data.missions[0];
    expect(m.key).toBe(t.key);
    await missions.record(u.id, 'ROUNDS_WON', 1);
    const claim = (await api(ctx, u).post(`/missions/${m.id}/claim`)).body.data;
    expect(claim).toMatchObject({ claimed: true, rewardCoins: 40, xpReward: 40 });
    const stat = (await a().get('/missions/templates')).body.data.find((x) => x.key === t.key);
    expect(stat).toMatchObject({ assigned: 1, completed: 1, claimed: 1 });
  });

  test('creating a template without a token is rejected (401)', async () => {
    const r = await ctx.http.post('/api/admin/missions/templates').send(good);
    expect(r.status).toBe(401);
  });
});
