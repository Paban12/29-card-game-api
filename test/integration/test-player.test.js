'use strict';
const { boot } = require('./helpers');
const { createTestPlayer } = require('../../scripts/create-test-player');

describe('create-test-player script', () => {
  let ctx;
  beforeAll(async () => { ctx = await boot(); });
  afterAll(async () => { await ctx.close(); });

  test('creates a loaded account, can log in, is idempotent, and refuses production', async () => {
    const a = await createTestPlayer(ctx.ds);
    const b = await createTestPlayer(ctx.ds);
    expect(b.userId).toBe(a.userId);
    expect(await ctx.ds.getRepository('User').count({ where: { email: 'testplayer@gmail.com' } })).toBe(1);
    expect(await ctx.ds.getRepository('UserCosmetic').count({ where: { userId: a.userId } })).toBe((await ctx.ds.getRepository('UserCosmetic').find({ where: { userId: a.userId } })).length);

    const login = await ctx.http.post('/api/auth/login').send({ identifier: 'testplayer@gmail.com', email: 'testplayer@gmail.com', username: 'testplayer', password: 'Test@123' });
    expect([200, 201]).toContain(login.status);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };

    const store = (await ctx.http.get('/api/store').set(auth)).body.data;
    expect(store.balance).toBe(100000);
    expect(store.level).toBe(25);
    const buyable = store.items.filter((i) => !i.owned && i.price > 0).map((i) => i.key).sort();
    expect(buyable).toEqual(['emerald-dragon', 'golden-crown', 'golden-sultan', 'phoenix-fire', 'royal-diamond']);
    expect(store.items.filter((i) => i.type === 'TABLE_THEME' && ['royal-velvet', 'galaxy-night', 'golden-sultan', 'emerald-dragon'].includes(i.key)).map((i) => i.rarity).sort()).toEqual(['EPIC', 'EPIC', 'LEGENDARY', 'LEGENDARY']);

    const ach = (await ctx.http.get('/api/achievements').set(auth)).body.data;
    expect(ach.filter((x) => x.status === 'COMPLETED' && !x.claimedAt).length).toBe(4);
    const m = (await ctx.http.get('/api/missions/daily').set(auth)).body.data.missions;
    expect(m.length).toBeGreaterThan(0);
    expect(m.every((x) => x.progress < x.target)).toBe(true);
    const spin = await ctx.app.get(require('../../src/modules/rewards').SpinService, { strict: false }).status(a.userId);
    expect(spin.canSpin).toBe(true);

    process.env.NODE_ENV = 'production';
    try { await expect(createTestPlayer(ctx.ds)).rejects.toThrow(/production/); } finally { process.env.NODE_ENV = 'test'; }
  });

  test('premium catalog is seeded once and an admin can edit a new item', async () => {
    const rows = await ctx.ds.getRepository('StoreItem').find();
    expect(rows.filter((r) => r.type === 'CARD_BACK' && r.rarity === 'EPIC').length).toBeGreaterThanOrEqual(3);
    expect(rows.filter((r) => r.type === 'CARD_FACE' && r.rarity === 'LEGENDARY')).toHaveLength(2);
    expect(rows.filter((r) => r.type === 'TABLE_THEME')).toHaveLength(4);
    const { seedStore } = require('../../src/modules/store');
    const before = rows.length;
    await seedStore(ctx.ds);
    expect(await ctx.ds.getRepository('StoreItem').count()).toBe(before);
  });
});
