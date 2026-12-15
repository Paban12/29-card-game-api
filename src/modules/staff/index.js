'use strict';
/**
 * Staff accounts (admins table) with three levels: Admin, Moderator, Support. Built on the existing roles and
 * permissions tables; the owner account keeps the SUPER_ADMIN role and is shown as "Super Admin".
 * Rules: nobody changes their own role or deactivates themselves, the last active Admin can never be removed,
 * demoted or deactivated, and only a Super Admin may touch a Super Admin.
 */
const bcrypt = require('bcryptjs');
const { Module, Injectable, Dependencies, Controller, Get, Post, Put, Bind, Req, Param, Body, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, In } = require('typeorm');
const { Secured, AuditService, clearAdminCache } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { badRequest, notFound, conflict, forbidden } = require('../../common/errors');

const LEVELS = ['ADMIN', 'MODERATOR', 'SUPPORT'];
const ADMIN_KEYS = ['ADMIN', 'SUPER_ADMIN'];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STRONG = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{10,100}$/;
const STRONG_MSG = 'Password must be 10+ characters with an uppercase letter, a lowercase letter, a number and a symbol';
const password = { type: 'string', min: 10, max: 100, pattern: STRONG, patternMessage: STRONG_MSG };
const groupOf = (key) => key.split('.')[0];

const json = (a, selfId) => ({
  id: a.id, name: a.name, email: a.email, status: a.status, lastLoginAt: a.lastLoginAt, createdAt: a.createdAt,
  roleKey: a.role ? a.role.key : null, roleName: a.role ? a.role.name : null, isSelf: a.id === selfId,
});

class StaffService {
  constructor(ds, audit) { this.ds = ds; this.audit = audit; }
  get repo() { return this.ds.getRepository('Admin'); }

  async roleByKey(key) {
    const role = await this.ds.getRepository('Role').findOne({ where: { key } });
    if (!role) throw badRequest(`Role ${key} does not exist`, 'ROLE_NOT_FOUND');
    return role;
  }
  async get(id) {
    const a = await this.repo.findOne({ where: { id }, relations: ['role'] });
    if (!a) throw notFound('Staff member not found', 'STAFF_NOT_FOUND');
    return a;
  }
  /** The signed-in actor, with role. */
  async actor(req) { return this.get(req.auth.sub); }

  async list(req) {
    const rows = await this.repo.find({ relations: ['role'], order: { createdAt: 'ASC' } });
    return rows.map((a) => json(a, req.auth.sub));
  }

  async matrix() {
    const perms = await this.ds.getRepository('Permission').find({ order: { key: 'ASC' } });
    const roles = await this.ds.getRepository('Role').find({ where: { key: In(['SUPER_ADMIN', ...LEVELS]) } });
    const rps = await this.ds.getRepository('RolePermission').find({ relations: ['permission'] });
    const order = ['SUPER_ADMIN', ...LEVELS];
    return {
      levels: LEVELS,
      permissions: perms.map((p) => ({ key: p.key, description: p.description, group: groupOf(p.key) })),
      roles: roles.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map((r) => ({
        key: r.key, name: r.name, description: r.description, permissions: rps.filter((x) => x.roleId === r.id).map((x) => x.permission.key).sort(),
      })),
    };
  }

  async activeAdminsExcept(id) {
    const rows = await this.repo.find({ where: { status: 'ACTIVE' }, relations: ['role'] });
    return rows.filter((a) => a.id !== id && ADMIN_KEYS.includes(a.role.key)).length;
  }
  async assertCanTouch(req, target) {
    const me = await this.actor(req);
    if (target.role.key === 'SUPER_ADMIN' && me.role.key !== 'SUPER_ADMIN') throw forbidden('Only a Super Admin can change a Super Admin account', 'ROLE_PROTECTED');
    return me;
  }
  /** Throws when removing `target` from the active Admin pool would leave nobody. */
  async assertNotLastAdmin(target) {
    if (target.status === 'ACTIVE' && ADMIN_KEYS.includes(target.role.key) && (await this.activeAdminsExcept(target.id)) === 0) {
      throw conflict('This is the last active Admin. Make another account an Admin first.', 'LAST_ADMIN');
    }
  }

  async create(req, dto) {
    const email = dto.email.toLowerCase();
    if (await this.repo.findOne({ where: { email } })) throw conflict('A staff account with this email already exists', 'EMAIL_TAKEN');
    const role = await this.roleByKey(dto.roleKey);
    const row = await this.repo.save({ email, name: dto.name, passwordHash: await bcrypt.hash(dto.password, 10), status: 'ACTIVE', roleId: role.id });
    const out = json(await this.get(row.id), req.auth.sub);
    await this.audit.admin(req, 'staff.create', 'Admin', row.id, null, { email, name: dto.name, role: role.key });
    return out;
  }

  async update(req, id, dto) {
    const target = await this.get(id);
    await this.assertCanTouch(req, target);
    const patch = {};
    const before = { name: target.name, role: target.role.key };
    if (dto.name) patch.name = dto.name;
    if (dto.roleKey && dto.roleKey !== target.role.key) {
      if (id === req.auth.sub) throw forbidden('You cannot change your own role', 'SELF_ROLE_CHANGE');
      if (target.role.key === 'SUPER_ADMIN') throw forbidden('The Super Admin role cannot be changed here', 'ROLE_PROTECTED');
      const role = await this.roleByKey(dto.roleKey);
      if (!ADMIN_KEYS.includes(role.key)) await this.assertNotLastAdmin(target);
      patch.roleId = role.id;
    }
    if (Object.keys(patch).length) await this.repo.update({ id }, patch);
    clearAdminCache();
    const out = await this.get(id);
    await this.audit.admin(req, 'staff.update', 'Admin', id, before, { name: out.name, role: out.role.key });
    return json(out, req.auth.sub);
  }

  async revokeSessions(id) {
    await this.ds.getRepository('UserSession').createQueryBuilder().update().set({ revokedAt: new Date() })
      .where('"subjectType" = :t AND "subjectId" = :id AND "revokedAt" IS NULL', { t: 'admin', id }).execute();
  }

  async setStatus(req, id, status) {
    const target = await this.get(id);
    await this.assertCanTouch(req, target);
    if (status === 'INACTIVE') {
      if (id === req.auth.sub) throw forbidden('You cannot deactivate your own account', 'SELF_DEACTIVATE');
      await this.assertNotLastAdmin(target);
    }
    await this.repo.update({ id }, { status });
    if (status === 'INACTIVE') await this.revokeSessions(id);
    clearAdminCache();
    await this.audit.admin(req, status === 'ACTIVE' ? 'staff.activate' : 'staff.deactivate', 'Admin', id, { status: target.status }, { status });
    return json(await this.get(id), req.auth.sub);
  }

  async resetPassword(req, id, pw) {
    const target = await this.get(id);
    await this.assertCanTouch(req, target);
    await this.repo.update({ id }, { passwordHash: await bcrypt.hash(pw, 10) });
    await this.revokeSessions(id);
    await this.audit.admin(req, 'staff.reset-password', 'Admin', id, null, { email: target.email });
    return { reset: true };
  }
}
Injectable()(StaffService);
Dependencies(DataSource, AuditService)(StaffService);

class StaffController {
  constructor(svc) { this.svc = svc; }
  list(req) { return this.svc.list(req); }
  matrix() { return this.svc.matrix(); }
  create(req, b) { return this.svc.create(req, b); }
  update(req, id, b) { return this.svc.update(req, id, b); }
  deactivate(req, id) { return this.svc.setStatus(req, id, 'INACTIVE'); }
  activate(req, id) { return this.svc.setStatus(req, id, 'ACTIVE'); }
  reset(req, id, b) { return this.svc.resetPassword(req, id, b.password); }
}
Dependencies(StaffService)(StaffController);
Controller('admin/staff')(StaffController);
ApiTags('admin-staff')(StaffController); ApiBearerAuth()(StaffController);
const route = (name, verb, path, perms, args, status) => {
  const d = Object.getOwnPropertyDescriptor(StaffController.prototype, name);
  verb(path)(StaffController.prototype, name, d);
  if (status) HttpCode(status)(StaffController.prototype, name, d);
  Secured({ type: 'admin', perms })(StaffController.prototype, name, d);
  if (args) Bind(...args)(StaffController.prototype, name, d);
};
const levelRule = { type: 'string', enum: LEVELS };
route('matrix', Get, 'matrix', ['staff.view']);
route('list', Get, '', ['staff.view'], [Req()]);
route('create', Post, '', ['staff.manage'], [Req(), Body(v({
  name: { type: 'string', min: 2, max: 80 },
  email: { type: 'string', max: 160, pattern: EMAIL, patternMessage: 'email is invalid', lower: true },
  password, roleKey: levelRule,
}))]);
route('update', Put, ':id', ['staff.manage'], [Req(), Param('id'), Body(v({ name: { type: 'string', min: 2, max: 80, required: false }, roleKey: { ...levelRule, required: false } }))]);
route('deactivate', Post, ':id/deactivate', ['staff.manage'], [Req(), Param('id')], 200);
route('activate', Post, ':id/activate', ['staff.manage'], [Req(), Param('id')], 200);
route('reset', Post, ':id/reset-password', ['staff.manage'], [Req(), Param('id'), Body(v({ password }))], 200);

class StaffModule {}
Module({ controllers: [StaffController], providers: [StaffService], exports: [StaffService] })(StaffModule);

module.exports = { StaffModule, StaffService, LEVELS, STRONG };
