'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

describe('auth', () => {
  test('register validates input and hashes passwords', async () => {
    let r = await ctx.http.post('/api/auth/register').send({ username: 'a', email: 'bad', password: '123' });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(r.body.errors.length).toBeGreaterThanOrEqual(3);
    const u = await registerUser(ctx, 'reg');
    const row = await ctx.ds.getRepository('User').findOne({ where: { id: u.id } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$/);
    r = await ctx.http.post('/api/auth/register').send({ username: u.username, email: 'x@y.zz', password: 'Passw0rd!' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('USERNAME_TAKEN');
  });

  test('login by username/email, wrong password rejected, /users/me and profile update', async () => {
    const u = await registerUser(ctx, 'log');
    expect((await ctx.http.post('/api/auth/login').send({ identifier: u.username, password: 'nope-nope1' })).status).toBe(401);
    const ok = await ctx.http.post('/api/auth/login').send({ identifier: `${u.username}@t.local`, password: 'Passw0rd!' });
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body.data.accessToken).toBeTruthy();
    expect(JSON.stringify(ok.body)).not.toContain('passwordHash');
    const me = await api(ctx, u).get('/users/me');
    expect(me.body.data.username).toBe(u.username);
    const upd = await api(ctx, u).patch('/users/me', { displayName: 'Ace', avatar: 'avatar-3' });
    expect(upd.body.data.profile.displayName).toBe('Ace');
    expect((await ctx.http.get('/api/users/me')).status).toBe(401);
  });

  test('refresh tokens rotate, are stored hashed, and reuse revokes the family', async () => {
    const u = await registerUser(ctx, 'rot');
    const r1 = await ctx.http.post('/api/auth/refresh').send({ refreshToken: u.refresh });
    expect(r1.status).toBe(200);
    const next = r1.body.data.refreshToken;
    expect(next).not.toBe(u.refresh);
    const sessions = await ctx.ds.getRepository('UserSession').find({ where: { subjectId: u.id } });
    expect(sessions.some((s) => s.refreshTokenHash === u.refresh || s.refreshTokenHash === next)).toBe(false);
    // reuse of the first token => 401 and the rotated one dies too
    const reuse = await ctx.http.post('/api/auth/refresh').send({ refreshToken: u.refresh });
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe('REFRESH_TOKEN_REUSED');
    expect((await ctx.http.post('/api/auth/refresh').send({ refreshToken: next })).status).toBe(401);
    // logout revokes
    const v = await registerUser(ctx, 'out');
    await ctx.http.post('/api/auth/logout').send({ refreshToken: v.refresh });
    expect((await ctx.http.post('/api/auth/refresh').send({ refreshToken: v.refresh })).status).toBe(401);
  });

  test('OTP login with the fixed dev code creates the account', async () => {
    const mobile = '+9199' + String(Date.now()).slice(-8);
    expect((await ctx.http.post('/api/auth/otp/request').send({ mobile })).status).toBe(200);
    expect((await ctx.http.post('/api/auth/otp/verify').send({ mobile, otp: '000000' })).status).toBe(400);
    const ok = await ctx.http.post('/api/auth/otp/verify').send({ mobile, otp: '123456' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.user.mobile).toBe(mobile);
  });

  test('forgot / reset password', async () => {
    const u = await registerUser(ctx, 'pw');
    const f = await ctx.http.post('/api/auth/forgot-password').send({ email: `${u.username}@t.local` });
    expect(f.status).toBe(200);
    const token = f.body.data.devResetToken;
    expect(token).toBeTruthy();
    expect((await ctx.http.post('/api/auth/reset-password').send({ token, password: 'NewPassw0rd!' })).status).toBe(200);
    expect((await ctx.http.post('/api/auth/reset-password').send({ token, password: 'Another1pass' })).status).toBe(400);
    expect((await ctx.http.post('/api/auth/login').send({ identifier: u.username, password: 'NewPassw0rd!' })).status).toBe(200);
    expect((await ctx.http.post('/api/auth/login').send({ identifier: u.username, password: 'Passw0rd!' })).status).toBe(401);
  });

  test('blocked users cannot log in', async () => {
    const u = await registerUser(ctx, 'blk');
    const admin = await adminLogin(ctx);
    await ctx.http.post(`/api/admin/users/${u.id}/block`).set(admin.auth).send({ reason: 'abuse' });
    const r = await ctx.http.post('/api/auth/login').send({ identifier: u.username, password: 'Passw0rd!' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('ACCOUNT_BLOCKED');
    expect((await ctx.http.post('/api/auth/refresh').send({ refreshToken: u.refresh })).status).toBe(401);
  });
});

describe('admin RBAC', () => {
  test('seeded roles/permissions, custom role limits access, every mutation is audited', async () => {
    const admin = await adminLogin(ctx);
    expect(admin.permissions).toHaveLength(20); // every catalogue permission (incl. staff, broadcast, wallet.adjust)
    const roles = (await ctx.http.get('/api/admin/roles').set(admin.auth)).body.data;
    expect(roles.map((r) => r.key).sort()).toEqual(['ADMIN', 'MODERATOR', 'SUPER_ADMIN', 'SUPPORT']);
    const perms = (await ctx.http.get('/api/admin/permissions').set(admin.auth)).body.data;
    expect(perms).toHaveLength(20);
    // create a role with only users.view and an admin account for it
    const role = (await ctx.http.post('/api/admin/roles').set(admin.auth).send({ key: 'viewer', name: 'Viewer', permissions: ['users.view'] })).body.data;
    expect(role.permissions).toEqual(['users.view']);
    const bcrypt = require('bcryptjs');
    await ctx.ds.getRepository('Admin').save({ email: 'viewer@29cards.local', name: 'V', passwordHash: await bcrypt.hash('Viewer@12345', 4), roleId: role.id });
    const login = await ctx.http.post('/api/admin/auth/login').send({ email: 'viewer@29cards.local', password: 'Viewer@12345' });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    expect((await ctx.http.get('/api/admin/users').set(auth)).status).toBe(200);
    const denied = await ctx.http.get('/api/admin/dashboard/stats').set(auth);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('MISSING_PERMISSION');
    expect((await ctx.http.post('/api/admin/roles').set(auth).send({ key: 'x', name: 'xx' })).status).toBe(403);
    // super admin role is protected
    const sa = roles.find((r) => r.key === 'SUPER_ADMIN');
    expect((await ctx.http.put(`/api/admin/roles/${sa.id}`).set(admin.auth).send({ permissions: [] })).status).toBe(403);
    // settings + rule profiles + audit
    const s = await ctx.http.put('/api/admin/settings').set(admin.auth).send({ 'robots.config': { waitSeconds: 45 } });
    expect(s.body.data['robots.config'].waitSeconds).toBe(45);
    const rp = await ctx.http.get('/api/admin/settings/rule-profiles').set(admin.auth);
    expect(rp.body.data[0].isDefault).toBe(true);
    const bad = await ctx.http.put('/api/admin/settings/rule-profiles').set(admin.auth).send({ name: 'bad', config: { minBid: 30, maxBid: 20 } });
    expect(bad.status).toBe(400);
    const logs = (await ctx.http.get('/api/admin/audit-logs').set(admin.auth)).body.data.map((l) => l.action);
    expect(logs).toEqual(expect.arrayContaining(['role.create', 'settings.update']));
    // admin token refresh keeps permissions
    const rf = await ctx.http.post('/api/admin/auth/refresh').send({ refreshToken: admin.refresh });
    expect(rf.status).toBe(200);
    expect(rf.body.data.permissions).toHaveLength(20);
    // robots config
    const rc = await ctx.http.put('/api/admin/robots/config').set(admin.auth).send({ thinkMinMs: 10, thinkMaxMs: 20 });
    expect(rc.body.data.thinkMinMs).toBe(10);
    // reports
    for (const t of ['daily', 'weekly', 'monthly', 'users', 'rooms', 'games', 'robots']) {
      expect((await ctx.http.get(`/api/admin/reports/${t}`).set(admin.auth)).status).toBe(200);
    }
    expect((await ctx.http.get('/api/admin/reports/nope').set(admin.auth)).status).toBe(400);
  });

  test('admin lists users/rooms/games with pagination meta, leaderboard and health', async () => {
    const admin = await adminLogin(ctx);
    const u = await registerUser(ctx, 'lst');
    const users = await ctx.http.get('/api/admin/users?search=lst&page=1&limit=5').set(admin.auth);
    expect(users.body.meta).toMatchObject({ page: 1, limit: 5 });
    expect(users.body.data.some((x) => x.id === u.id)).toBe(true);
    const room = (await api(ctx, u).post('/rooms', { name: 'adm', robotsAllowed: false })).body.data;
    const rooms = await ctx.http.get('/api/admin/rooms?status=WAITING').set(admin.auth);
    expect(rooms.body.data.some((r) => r.id === room.id)).toBe(true);
    const cancel = await ctx.http.post(`/api/admin/rooms/${room.id}/cancel`).set(admin.auth);
    expect(cancel.body.data.status).toBe('CANCELLED');
    expect((await ctx.http.get('/api/admin/games/active').set(admin.auth)).status).toBe(200);
    expect((await api(ctx, u).get('/leaderboard')).status).toBe(200);
    expect((await ctx.http.get('/api/online-count')).body.data).toHaveProperty('online');
    expect((await ctx.http.get('/api/health')).body.data.db).toBe('up');
    expect((await ctx.http.get('/api/docs-json')).body.paths['/api/auth/login']).toBeTruthy();
  });
});
