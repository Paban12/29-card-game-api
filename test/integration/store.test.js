'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

const catalog = async (u) => (await api(ctx, u).get('/store')).body.data;
const balance = async (u) => (await api(ctx, u).get('/wallet')).body.data.balance;
const setLevel = (u, level) => ctx.ds.getRepository('UserProfile').update({ userId: u.id }, { level });

describe('cosmetic store', () => {
  test('catalog lists backs, faces, suit colours and themes with flags', async () => {
    const u = await registerUser(ctx, 'st');
    const c = await catalog(u);
    const count = (t) => c.items.filter((i) => i.type === t).length;
    expect(count('CARD_BACK')).toBeGreaterThanOrEqual(10);
    expect(count('CARD_FACE')).toBeGreaterThanOrEqual(6);
    expect(count('SUIT_COLORS')).toBeGreaterThanOrEqual(2);
    expect(count('TABLE_THEME')).toBeGreaterThanOrEqual(1);
    const royal = c.items.find((i) => i.key === 'royal-red');
    expect(royal).toMatchObject({ owned: true, equipped: true });
    expect(c.items.find((i) => i.key === 'dragon')).toMatchObject({ locked: true, owned: false });
    expect((await api(ctx, u).get('/themes')).status).toBe(200);
  });

  test('buy once: charges, ledger row, no double charge on repeat', async () => {
    const u = await registerUser(ctx, 'buy');
    const r1 = await api(ctx, u).post('/store/ocean-blue/buy');
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ purchased: true, balance: 350 });
    const r2 = await api(ctx, u).post('/store/ocean-blue/buy');
    expect(r2.body.data).toMatchObject({ purchased: false, alreadyOwned: true });
    expect(await balance(u)).toBe(350);
    const rows = await ctx.ds.getRepository('CoinTransaction').find({ where: { userId: u.id, type: 'STORE_PURCHASE' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ refId: 'ocean-blue', amount: -150 });
    const parallel = await Promise.all([1, 2, 3].map(() => api(ctx, u).post('/store/emerald/buy')));
    expect(parallel.every((p) => p.status === 200)).toBe(true);
    expect(await balance(u)).toBe(200);
  });

  test('insufficient coins is rejected without changes', async () => {
    const u = await registerUser(ctx, 'poor');
    await setLevel(u, 10);
    const r = await api(ctx, u).post('/store/dragon/buy');
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INSUFFICIENT_COINS');
    expect(await balance(u)).toBe(500);
    expect((await catalog(u)).items.find((i) => i.key === 'dragon').affordable).toBe(false);
  });

  test('level lock rejects until the level is reached', async () => {
    const u = await registerUser(ctx, 'lvl');
    const r = await api(ctx, u).post('/store/mandala/buy');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('LEVEL_TOO_LOW');
    expect(await balance(u)).toBe(500);
    await setLevel(u, 3);
    expect((await api(ctx, u).post('/store/mandala/buy')).body.data.purchased).toBe(true);
    expect(await balance(u)).toBe(100);
  }, 20000);

  test('equip only owned items; selection shows in catalog and seat state', async () => {
    const u = await registerUser(ctx, 'eq');
    const no = await api(ctx, u).post('/store/midnight/equip');
    expect(no.status).toBe(403);
    expect(no.body.code).toBe('ITEM_NOT_OWNED');
    await api(ctx, u).post('/store/ocean-blue/buy');
    expect((await api(ctx, u).post('/store/ocean-blue/equip')).status).toBe(200);
    const c = await catalog(u);
    expect(c.selected.CARD_BACK).toBe('ocean-blue');
    expect(c.items.find((i) => i.key === 'ocean-blue').equipped).toBe(true);
    expect((await api(ctx, u).post('/store/large-index/equip')).status).toBe(200);
    expect((await api(ctx, u).post('/store/nope/equip')).status).toBe(404);
  });

  test('themes are purchasable through the store', async () => {
    const u = await registerUser(ctx, 'thm');
    const r = await api(ctx, u).post('/store/royal-blue/buy');
    expect(r.body.data).toMatchObject({ purchased: true, type: 'TABLE_THEME' });
    expect((await api(ctx, u).post('/store/royal-blue/equip')).status).toBe(200);
  });

  test('admin edits price/active with permission and audit; inactive items cannot be bought', async () => {
    const adm = await adminLogin(ctx);
    expect((await ctx.http.put('/api/admin/store/items/rose-lace').send({ price: 1 })).status).toBe(401);
    const bad = await ctx.http.put('/api/admin/store/items/rose-lace').set(adm.auth).send({ rarity: 'MYTHIC' });
    expect(bad.status).toBe(400);
    const ok = await ctx.http.put('/api/admin/store/items/rose-lace').set(adm.auth).send({ price: 100, active: false });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ price: 100, active: false });
    const logs = await ctx.ds.getRepository('AdminActivityLog').find({ where: { action: 'store.update', entityId: 'rose-lace' } });
    expect(logs).toHaveLength(1);
    const u = await registerUser(ctx, 'ina');
    await setLevel(u, 5);
    expect((await api(ctx, u).post('/store/rose-lace/buy')).status).toBe(400);
    expect((await catalog(u)).items.find((i) => i.key === 'rose-lace')).toBeUndefined();
    expect((await ctx.http.get('/api/admin/store/items').set(adm.auth)).body.data.length).toBeGreaterThanOrEqual(19);
  });

  test('admin stats: purchase counts and coins per item come from the ledger', async () => {
    const admin = await adminLogin(ctx);
    const before = (await ctx.http.get('/api/admin/store/stats').set(admin.auth)).body.data;
    const u = await registerUser(ctx, 'stat');
    await api(ctx, u).post('/store/ocean-blue/buy');
    await api(ctx, u).post('/store/ocean-blue/buy'); // repeat never charges twice
    const after = (await ctx.http.get('/api/admin/store/stats').set(admin.auth)).body.data;
    expect(after.purchases).toBe(before.purchases + 1);
    expect(after.coins).toBe(before.coins + 150);
    expect(after.items['ocean-blue'].purchases).toBe(((before.items['ocean-blue'] || {}).purchases || 0) + 1);
    expect((await ctx.http.get('/api/admin/store/stats')).status).toBe(401);
  });});

describe('artwork items (collection 3)', () => {
  test('image back and image theme are listed with their asset paths, and can be bought and equipped', async () => {
    const u = await registerUser(ctx, 'art');
    await setLevel(u, 10);
    const c = await catalog(u);
    const back = c.items.find((i) => i.key === 'neon-wave');
    expect(back.config).toMatchObject({ pattern: 'image', image: '/store/backs/neon-wave.png' });
    const theme = c.items.find((i) => i.key === 'wooden-classic');
    expect(theme.config).toMatchObject({ image: '/store/themes/wooden-classic.png' });
    expect(c.items.find((i) => i.key === 'galaxy-blue').config.badge).toBe('HOT');
    expect((await api(ctx, u).post('/store/neon-wave/buy')).body.data).toMatchObject({ purchased: true });
    expect((await api(ctx, u).post('/store/neon-wave/equip')).body.data).toMatchObject({ equipped: 'neon-wave' });
    expect((await catalog(u)).selected.CARD_BACK).toBe('neon-wave');
  });
});
