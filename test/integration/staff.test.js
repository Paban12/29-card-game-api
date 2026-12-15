'use strict';
const { boot, registerUser, api, adminLogin } = require('./helpers');

let ctx; let owner;
beforeAll(async () => { ctx = await boot(); owner = await adminLogin(ctx); });
afterAll(async () => { if (ctx) await ctx.close(); });

const PW = 'Str0ng!Passw0rd';
const as = (auth) => ({
  get: (p) => ctx.http.get('/api' + p).set(auth),
  post: (p, b) => ctx.http.post('/api' + p).set(auth).send(b || {}),
  put: (p, b) => ctx.http.put('/api' + p).set(auth).send(b || {}),
});
const login = async (email, password = PW) => {
  const r = await ctx.http.post('/api/admin/auth/login').send({ email, password });
  return { status: r.status, body: r.body, auth: r.status === 200 ? { Authorization: `Bearer ${r.body.data.accessToken}` } : null, id: r.body.data && r.body.data.admin.id };
};
const mk = async (name, roleKey) => {
  const r = await as(owner.auth).post('/admin/staff', { name, email: `${name}@staff.local`, password: PW, roleKey });
  expect(r.status).toBe(200 === r.status ? 200 : 201);
  return r.body.data;
};

describe('staff accounts', () => {
  test('seeded roles: admin, moderator and support have the intended permissions', async () => {
    const m = (await as(owner.auth).get('/admin/staff/matrix')).body.data;
    const perms = (k) => m.roles.find((r) => r.key === k).permissions;
    expect(m.roles.map((r) => r.key)).toEqual(['SUPER_ADMIN', 'ADMIN', 'MODERATOR', 'SUPPORT']);
    expect(perms('ADMIN')).toEqual(expect.arrayContaining(['staff.manage', 'settings.edit', 'wallet.adjust']));
    expect(perms('MODERATOR')).toEqual(expect.arrayContaining(['users.block', 'rooms.manage', 'audit.view', 'broadcast.view']));
    expect(perms('MODERATOR')).not.toEqual(expect.arrayContaining(['settings.edit']));
    expect(perms('MODERATOR')).not.toContain('wallet.adjust');
    for (const bad of ['users.edit', 'users.block', 'wallet.adjust', 'settings.view', 'settings.edit', 'staff.view', 'broadcast.send']) expect(perms('SUPPORT')).not.toContain(bad);
    expect(m.permissions.length).toBeGreaterThan(15);
  });

  test('create validates email, password strength and uniqueness; the audit log has no password', async () => {
    const a = as(owner.auth);
    expect((await a.post('/admin/staff', { name: 'Bad', email: 'nope', password: PW, roleKey: 'SUPPORT' })).status).toBe(400);
    expect((await a.post('/admin/staff', { name: 'Bad', email: 'bad@staff.local', password: 'weakpass', roleKey: 'SUPPORT' })).status).toBe(400);
    expect((await a.post('/admin/staff', { name: 'Bad', email: 'bad@staff.local', password: PW, roleKey: 'SUPER_ADMIN' })).status).toBe(400);
    await mk('uniq', 'SUPPORT');
    expect((await a.post('/admin/staff', { name: 'Dup', email: 'UNIQ@staff.local', password: PW, roleKey: 'SUPPORT' })).status).toBe(409);
    const logs = await ctx.ds.getRepository('AdminActivityLog').find({ where: { action: 'staff.create' } });
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(PW);
  });

  test('guards enforce each level (403) and never leak across levels', async () => {
    await mk('mod1', 'MODERATOR'); await mk('sup1', 'SUPPORT'); await mk('adm1', 'ADMIN');
    const mod = await login('mod1@staff.local'); const sup = await login('sup1@staff.local'); const adm = await login('adm1@staff.local');
    expect(mod.status).toBe(200);
    const u = await registerUser(ctx, 'tgt');
    expect((await as(sup.auth).get('/admin/users')).status).toBe(200);
    expect((await as(sup.auth).post(`/admin/users/${u.id}/block`)).status).toBe(403);
    expect((await as(sup.auth).post(`/admin/users/${u.id}/wallet/adjust`, { amount: 10, reason: 'x' })).status).toBe(403);
    expect((await as(sup.auth).get('/admin/settings')).status).toBe(403);
    expect((await as(sup.auth).get('/admin/staff')).status).toBe(403);
    expect((await as(mod.auth).post(`/admin/users/${u.id}/block`, { reason: 'test' })).status).toBe(200);
    expect((await as(mod.auth).post(`/admin/users/${u.id}/wallet/adjust`, { amount: 10, reason: 'x' })).status).toBe(403);
    expect((await as(mod.auth).put('/admin/settings', { 'general.settings': { appName: 'x' } })).status).toBe(403);
    expect((await as(mod.auth).get('/admin/audit-logs')).status).toBe(200);
    expect((await as(mod.auth).post('/admin/staff', { name: 'Zed', email: 'z@staff.local', password: PW, roleKey: 'SUPPORT' })).status).toBe(403);
    expect((await as(adm.auth).get('/admin/staff')).status).toBe(200);
    expect((await as(adm.auth).put('/admin/settings', { 'general.settings': { appName: '29 Card Game' } })).status).toBe(200);
  });

  test('self protection, last-admin rule, deactivate and password reset take effect at once', async () => {
    const adm = await login('adm1@staff.local');
    const me = adm.id;
    expect((await as(adm.auth).put(`/admin/staff/${me}`, { roleKey: 'SUPPORT' })).status).toBe(403);
    expect((await as(adm.auth).post(`/admin/staff/${me}/deactivate`)).status).toBe(403);
    // Super Admin can only be touched by a Super Admin
    const ownerId = (await as(owner.auth).get('/admin/staff')).body.data.find((s) => s.roleKey === 'SUPER_ADMIN').id;
    expect((await as(adm.auth).post(`/admin/staff/${ownerId}/deactivate`)).status).toBe(403);
    expect((await as(adm.auth).post(`/admin/staff/${ownerId}/reset-password`, { password: PW })).status).toBe(403);

    // last admin: with admin pool = super admin + adm1, removing adm1 is fine, removing the super admin is not
    expect((await as(owner.auth).post(`/admin/staff/${me}/deactivate`)).status).toBe(200);
    expect((await as(adm.auth).get('/admin/users')).status).toBe(401); // deactivated => token rejected immediately
    expect((await login('adm1@staff.local')).status).toBe(403);
    expect((await as(owner.auth).post(`/admin/staff/${ownerId}/deactivate`)).status).toBe(403); // self
    expect((await as(owner.auth).post(`/admin/staff/${me}/activate`)).status).toBe(200);
    expect((await as(owner.auth).put(`/admin/staff/${me}`, { roleKey: 'MODERATOR' })).status).toBe(200); // another admin still exists (owner)
    const second = await login('adm1@staff.local');
    expect((await as(second.auth).get('/admin/staff')).status).toBe(403); // role change applied without re-login

    // promote back, then the owner is no longer the only admin; make adm1 the only admin to test the rule from its side
    await as(owner.auth).put(`/admin/staff/${me}`, { roleKey: 'ADMIN' });
    const adm2 = await login('adm1@staff.local');
    const dem = await as(adm2.auth).put(`/admin/staff/${ownerId}`, { roleKey: 'SUPPORT' });
    expect(dem.status).toBe(403); // super admin role is protected

    const rp = await as(owner.auth).post(`/admin/staff/${me}/reset-password`, { password: 'weak' });
    expect(rp.status).toBe(400);
    expect((await as(owner.auth).post(`/admin/staff/${me}/reset-password`, { password: 'N3w!Passw0rdX' })).status).toBe(200);
    expect((await login('adm1@staff.local', PW)).status).toBe(401);
    expect((await login('adm1@staff.local', 'N3w!Passw0rdX')).status).toBe(200);
  });

  test('the last active Admin cannot be demoted or deactivated (even by a custom staff manager)', async () => {
    const repo = ctx.ds.getRepository('Admin');
    // admin pool = adm1 only: deactivate the owner and every other admin directly in the DB
    for (const a of await repo.find({ relations: ['role'] })) if (['ADMIN', 'SUPER_ADMIN'].includes(a.role.key) && a.email !== 'adm1@staff.local') await repo.update({ id: a.id }, { status: 'INACTIVE' });
    // give Moderators staff.manage so a non-admin actor can try to remove the last admin
    const perm = await ctx.ds.getRepository('Permission').findOne({ where: { key: 'staff.manage' } });
    const mod = await ctx.ds.getRepository('Role').findOne({ where: { key: 'MODERATOR' } });
    await ctx.ds.getRepository('RolePermission').save({ roleId: mod.id, permissionId: perm.id });
    require('../../src/core/core.module').clearAdminCache();
    const m = await login('mod1@staff.local');
    const adm = (await repo.findOne({ where: { email: 'adm1@staff.local' } })).id;
    const r1 = await as(m.auth).post(`/admin/staff/${adm}/deactivate`);
    expect(r1.status).toBe(409);
    expect(r1.body.code).toBe('LAST_ADMIN');
    const r2 = await as(m.auth).put(`/admin/staff/${adm}`, { roleKey: 'SUPPORT' });
    expect(r2.status).toBe(409);
    expect((await as(m.auth).put(`/admin/staff/${adm}`, { roleKey: 'ADMIN', name: 'Renamed Admin' })).status).toBe(200);
  });
});