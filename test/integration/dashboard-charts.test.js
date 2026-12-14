'use strict';
const { boot, adminLogin } = require('./helpers');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

describe('dashboard charts range', () => {
  test('defaults to 14 days and honours ?days=7|14|30|90 with the extra series', async () => {
    const a = await adminLogin(ctx);
    const def = await ctx.http.get('/api/admin/dashboard/charts').set(a.auth);
    expect(def.status).toBe(200);
    expect(def.body.data.labels).toHaveLength(14);
    for (const days of [7, 30, 90]) {
      const r = await ctx.http.get(`/api/admin/dashboard/charts?days=${days}`).set(a.auth);
      expect(r.status).toBe(200);
      const d = r.body.data;
      expect(d.days).toBe(days);
      expect(d.labels).toHaveLength(days);
      for (const k of ['registrations', 'games', 'robotActions', 'completedGames', 'abandonedGames', 'rooms']) expect(d[k]).toHaveLength(days);
    }
  });

  test('rejects unsupported ranges', async () => {
    const a = await adminLogin(ctx);
    const r = await ctx.http.get('/api/admin/dashboard/charts?days=5').set(a.auth);
    expect(r.status).toBe(400);
    expect(r.body.code || (r.body.error && r.body.error.code)).toBe('INVALID_RANGE');
  });
});
