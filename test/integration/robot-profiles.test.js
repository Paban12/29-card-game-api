'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');

let ctx; let admin;
const A = (m, p, b) => {
  const r = ctx.http[m]('/api/admin/robots' + p).set(admin.auth);
  return b ? r.send(b) : r;
};
beforeAll(async () => { ctx = await boot(); admin = await adminLogin(ctx); });
afterAll(async () => { if (ctx) await ctx.close(); });

describe('admin robot profiles', () => {
  test('requires auth and robots.manage; exposes avatar catalog', async () => {
    expect((await ctx.http.get('/api/admin/robots/avatars')).status).toBe(401);
    const u = await registerUser(ctx, 'rb');
    expect((await api(ctx, u).get('/admin/robots/avatars')).status).toBeGreaterThanOrEqual(401);
    const r = await A('get', '/avatars');
    expect(r.status).toBe(200);
    expect(r.body.data.avatars).toEqual(Array.from({ length: 12 }, (_, i) => `robot-${i + 1}`));
    const cfg = await A('get', '/config');
    expect(cfg.body.data.profiles.length).toBeGreaterThan(0);
    expect(cfg.body.data.profiles[0].avatar).toMatch(/^robot-\d+$/);
  });

  test('create, rename, avatar change with validation, uniqueness, audit and names sync', async () => {
    const bad = await A('post', '/profiles', { name: 'x' });
    expect(bad.status).toBe(400);
    const created = await A('post', '/profiles', { name: '  Bot Zed  ', avatar: 'robot-12', difficulty: 'HARD' });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Bot Zed', avatar: 'robot-12', difficulty: 'HARD', enabled: true });
    const id = created.body.data.id;
    expect((await A('post', '/profiles', { name: 'bot zed' })).status).toBe(409);
    expect((await A('put', `/profiles/${id}`, { avatar: 'robot-99' })).status).toBe(400);
    expect((await A('put', `/profiles/${id}`, { name: 'a'.repeat(25) })).status).toBe(400);
    expect((await A('put', `/profiles/${id}`, { name: 'Bot Meera' })).status).toBe(409);
    expect((await A('put', '/profiles/nope', { name: 'Fine Name' })).status).toBe(404);
    const upd = await A('put', `/profiles/${id}`, { name: 'Bot Zack', avatar: 'robot-3', difficulty: 'EXPERT' });
    expect(upd.status).toBe(200);
    expect(upd.body.data).toMatchObject({ name: 'Bot Zack', avatar: 'robot-3', difficulty: 'EXPERT' });
    let names = (await A('get', '/config')).body.data.config.names;
    expect(names).toContain('Bot Zack');
    expect(names).not.toContain('Bot Zed');
    await A('put', `/profiles/${id}`, { enabled: false });
    names = (await A('get', '/config')).body.data.config.names;
    expect(names).not.toContain('Bot Zack');
    const logs = await ctx.ds.getRepository('AdminActivityLog').find({ where: { entityType: 'RobotProfile', entityId: id } });
    expect(logs.map((l) => l.action).sort()).toEqual(['robots.profile.create', 'robots.profile.update', 'robots.profile.update']);
  });

  test('delete hard-deletes unused profiles', async () => {
    const c = await A('post', '/profiles', { name: 'Bot Temp' });
    const del = await ctx.http.delete(`/api/admin/robots/profiles/${c.body.data.id}`).set(admin.auth);
    expect(del.status).toBe(200);
    expect(del.body.data).toMatchObject({ deleted: true, disabled: false });
    expect(await ctx.ds.getRepository('RobotProfile').findOne({ where: { id: c.body.data.id } })).toBeNull();
  });

  test('robots joining rooms use current name/avatar; games keep their snapshot; referenced delete soft-disables', async () => {
    const repo = ctx.ds.getRepository('RobotProfile');
    const all = await repo.find();
    // leave exactly three enabled profiles so every robot seat is a known profile
    for (const p of all.slice(3)) await A('put', `/profiles/${p.id}`, { enabled: false });
    const keep = all.slice(0, 3);
    await A('put', `/profiles/${keep[0].id}`, { name: 'Renamed One', avatar: 'robot-7' });
    const host = await registerUser(ctx, 'rh');
    const room = (await api(ctx, host).post('/rooms', { name: 'robot avatars', robotsAllowed: true })).body.data;
    const started = await api(ctx, host).post(`/rooms/${room.id}/start`);
    expect(started.status).toBe(200);
    const gameId = started.body.data.gameId;
    const seats = started.body.data.seats.filter((s) => s.isRobot);
    expect(seats).toHaveLength(3);
    expect(seats.map((s) => s.username).sort()).toEqual(['Renamed One', keep[1].name, keep[2].name].sort());
    expect(seats.find((s) => s.username === 'Renamed One').avatar).toBe('robot-7');
    const state = (await api(ctx, host).get(`/games/${gameId}/state`)).body.data;
    const p = state.players.find((x) => x.username === 'Renamed One');
    expect(p).toMatchObject({ isRobot: true, avatar: 'robot-7' });

    // later edits do not touch the running game
    await A('put', `/profiles/${keep[0].id}`, { name: 'Renamed Two', avatar: 'robot-8' });
    const state2 = (await api(ctx, host).get(`/games/${gameId}/state`)).body.data;
    expect(state2.players.find((x) => x.seat === p.seat)).toMatchObject({ username: 'Renamed One', avatar: 'robot-7' });

    // name is referenced by a seat/game -> soft-disable
    await A('put', `/profiles/${keep[1].id}`, { enabled: true });
    const del = await ctx.http.delete(`/api/admin/robots/profiles/${keep[1].id}`).set(admin.auth);
    expect(del.body.data).toMatchObject({ deleted: false, disabled: true });
    expect((await repo.findOne({ where: { id: keep[1].id } })).enabled).toBe(false);
  });
});
