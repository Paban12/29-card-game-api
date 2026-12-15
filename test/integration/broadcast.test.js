'use strict';
const { boot, registerUser, api, adminLogin, connect, sleep } = require('./helpers');

let ctx; let owner;
beforeAll(async () => { ctx = await boot(); owner = await adminLogin(ctx); });
afterAll(async () => { if (ctx) await ctx.close(); });
const adm = (auth = owner.auth) => ({
  get: (p) => ctx.http.get('/api/admin' + p).set(auth),
  post: (p, b) => ctx.http.post('/api/admin' + p).set(auth).send(b || {}),
  del: (p) => ctx.http.delete('/api/admin' + p).set(auth),
});

describe('broadcasts', () => {
  let a; let b; let tp;
  beforeAll(async () => {
    a = await registerUser(ctx, 'bca'); b = await registerUser(ctx, 'bcb'); tp = await registerUser(ctx, 'testbc');
    const prof = ctx.ds.getRepository('UserProfile');
    await prof.update({ userId: a.id }, { level: 5 });
    await prof.update({ userId: b.id }, { level: 20 });
  });

  test('audience validation and recipient preview', async () => {
    for (const bad of [{}, { mode: 'EVERYONE' }, { mode: 'SELECTED', userIds: [] }, { mode: 'ALL', levelMin: 9, levelMax: 2 }, { mode: 'ALL', levelMin: 'x' }, { mode: 'ALL', lastLoginFrom: 'zzz' }, { mode: 'ALL', lastLoginFrom: '2026-02-01', lastLoginTo: '2026-01-01' }]) {
      expect((await adm().post('/broadcasts/preview', { audience: bad })).status).toBe(400);
    }
    const all = (await adm().post('/broadcasts/preview', { audience: { mode: 'ALL' } })).body.data;
    expect(all.count).toBeGreaterThanOrEqual(3);
    const lvl = (await adm().post('/broadcasts/preview', { audience: { mode: 'ALL', levelMin: 10, levelMax: 30 } })).body.data;
    expect(lvl.sample.map((s) => s.id)).toEqual([b.id]);
    const test = (await adm().post('/broadcasts/preview', { audience: { mode: 'TEST' } })).body.data;
    expect(test.sample.map((s) => s.id)).toEqual([tp.id]);
    const sel = (await adm().post('/broadcasts/preview', { audience: { mode: 'SELECTED', userIds: [a.id, b.id] } })).body.data;
    expect(sel.count).toBe(2);
    const online = await connect(ctx, a.token);
    const on = (await adm().post('/broadcasts/preview', { audience: { mode: 'ALL', onlyOnline: true } })).body.data;
    expect(on.sample.map((s) => s.id)).toEqual([a.id]);
    online.close();
    const future = (await adm().post('/broadcasts/preview', { audience: { mode: 'ALL', lastLoginFrom: '2999-01-01' } })).body.data;
    expect(future.count).toBe(0);
    const found = (await adm().get('/broadcasts/users?q=bcb')).body.data;
    expect(found.map((u) => u.id)).toEqual([b.id]);
  });

  test('send validates fields, delivers live notifications, writes history and an audit entry', async () => {
    expect((await adm().post('/broadcasts', { title: 'x', audience: { mode: 'ALL' } })).status).toBe(400);
    expect((await adm().post('/broadcasts', { title: 'Hello', kind: 'NEWS', audience: { mode: 'ALL' } })).status).toBe(400);
    expect((await adm().post('/broadcasts', { title: 'Hello', body: 'y'.repeat(501), audience: { mode: 'ALL' } })).status).toBe(400);
    expect((await adm().post('/broadcasts', { title: 'Hello', audience: { mode: 'ALL', levelMin: 900 } })).status).toBe(400);
    const sock = await connect(ctx, b.token);
    const r = await adm().post('/broadcasts', { title: 'Weekend promo', body: 'Double XP', kind: 'PROMO', audience: { mode: 'SELECTED', userIds: [b.id] } });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ recipients: 1, kind: 'PROMO' });
    await sleep(200);
    expect(sock.log.some((l) => l.event === 'notification' && l.payload.title === 'Weekend promo')).toBe(true);
    const list = (await api(ctx, b).get('/notifications')).body.data;
    expect(list[0]).toMatchObject({ title: 'Weekend promo', type: 'ANNOUNCEMENT' });
    expect(list[0].data).toMatchObject({ kind: 'PROMO' });
    expect((await api(ctx, a).get('/notifications')).body.data.some((n) => n.title === 'Weekend promo')).toBe(false);
    const hist = (await adm().get('/broadcasts')).body;
    expect(hist.data[0]).toMatchObject({ title: 'Weekend promo', recipients: 1 });
    const logs = await ctx.ds.getRepository('AdminActivityLog').find({ where: { action: 'broadcast.send' } });
    expect(logs.length).toBeGreaterThan(0);
  });

  test('coin rewards: only on Reward type, claimable exactly once, limited per broadcast', async () => {
    expect((await adm().post('/broadcasts', { title: 'Coins', kind: 'INFO', coinReward: 50, audience: { mode: 'SELECTED', userIds: [a.id] } })).status).toBe(400);
    expect((await adm().post('/broadcasts', { title: 'Coins', kind: 'REWARD', audience: { mode: 'SELECTED', userIds: [a.id] } })).status).toBe(400);
    expect((await adm().post('/broadcasts', { title: 'Coins', kind: 'REWARD', coinReward: 5001, audience: { mode: 'SELECTED', userIds: [a.id] } })).status).toBe(400);
    const r = await adm().post('/broadcasts', { title: 'Gift', body: 'Enjoy', kind: 'REWARD', coinReward: 75, audience: { mode: 'SELECTED', userIds: [a.id] } });
    expect(r.status).toBe(200);
    const n = (await api(ctx, a).get('/notifications')).body.data.find((x) => x.title === 'Gift');
    expect(n.data.coins).toBe(75);
    const before = (await api(ctx, a).get('/wallet')).body.data.balance;
    const c1 = await api(ctx, a).post(`/notifications/${n.id}/claim`);
    expect(c1.body.data).toMatchObject({ claimed: true, coins: 75 });
    const c2 = await api(ctx, a).post(`/notifications/${n.id}/claim`);
    expect(c2.body.data).toMatchObject({ claimed: false, alreadyClaimed: true });
    expect((await api(ctx, a).get('/wallet')).body.data.balance).toBe(before + 75);
    expect((await api(ctx, b).post(`/notifications/${n.id}/claim`)).status).toBe(404); // not the recipient
    expect((await adm().get('/broadcasts')).body.data.find((x) => x.title === 'Gift').claimed).toBe(1);
  });

  test('resend and delete (recalls unread notifications)', async () => {
    const hist = (await adm().get('/broadcasts')).body.data;
    const promo = hist.find((x) => x.title === 'Weekend promo');
    const re = await adm().post(`/broadcasts/${promo.id}/resend`);
    expect(re.status).toBe(200);
    expect(re.body.data.sourceId).toBe(promo.id);
    const del = await adm().del(`/broadcasts/${re.body.data.id}`);
    expect(del.body.data).toMatchObject({ deleted: true, recalledUnread: 1 });
    expect((await adm().del(`/broadcasts/${re.body.data.id}`)).status).toBe(404);
  });

  test('moderator can read history but not send; support cannot even read', async () => {
    const mk = async (roleKey) => {
      const email = `${roleKey.toLowerCase()}@bc.local`;
      await adm().post('/staff', { name: roleKey, email, password: 'Str0ng!Passw0rd', roleKey });
      const l = await ctx.http.post('/api/admin/auth/login').send({ email, password: 'Str0ng!Passw0rd' });
      return { Authorization: `Bearer ${l.body.data.accessToken}` };
    };
    const mod = await mk('MODERATOR'); const sup = await mk('SUPPORT');
    expect((await adm(mod).get('/broadcasts')).status).toBe(200);
    expect((await adm(mod).post('/broadcasts', { title: 'Nope', audience: { mode: 'ALL' } })).status).toBe(403);
    expect((await adm(sup).get('/broadcasts')).status).toBe(403);
  });
});
