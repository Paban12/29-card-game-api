'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Post, Put, Bind, Req, Param, Body } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, In } = require('typeorm');
const { Secured, AuditService, clearAdminCache } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { notFound, conflict, forbidden, badRequest } = require('../../common/errors');

@Injectable()
@Dependencies(DataSource, AuditService)
class RolesService {
  constructor(ds, audit) { this.ds = ds; this.audit = audit; }

  async json(role) {
    const rps = await this.ds.getRepository('RolePermission').find({ where: { roleId: role.id }, relations: ['permission'] });
    return { id: role.id, key: role.key, name: role.name, description: role.description, isSystem: role.isSystem, permissions: rps.map((r) => r.permission.key).sort() };
  }
  async list() {
    const roles = await this.ds.getRepository('Role').find({ order: { createdAt: 'ASC' } });
    return Promise.all(roles.map((r) => this.json(r)));
  }
  async setPermissions(roleId, keys) {
    const perms = keys.length ? await this.ds.getRepository('Permission').find({ where: { key: In(keys) } }) : [];
    if (perms.length !== new Set(keys).size) throw badRequest('Unknown permission key', 'UNKNOWN_PERMISSION');
    const rp = this.ds.getRepository('RolePermission');
    await rp.delete({ roleId });
    for (const p of perms) await rp.save({ roleId, permissionId: p.id });
    clearAdminCache();
  }
  async create(req, dto) {
    const repo = this.ds.getRepository('Role');
    const key = dto.key.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    if (await repo.findOne({ where: { key } })) throw conflict('Role key already exists', 'ROLE_EXISTS');
    const role = await repo.save({ key, name: dto.name, description: dto.description || null, isSystem: false });
    await this.setPermissions(role.id, dto.permissions || []);
    const out = await this.json(role);
    await this.audit.admin(req, 'role.create', 'Role', role.id, null, out);
    return out;
  }
  async update(req, id, dto) {
    const repo = this.ds.getRepository('Role');
    const role = await repo.findOne({ where: { id } });
    if (!role) throw notFound('Role not found');
    if (role.key === 'SUPER_ADMIN') throw forbidden('SUPER_ADMIN cannot be modified', 'ROLE_PROTECTED');
    const before = await this.json(role);
    const patch = {};
    if (dto.name) patch.name = dto.name;
    if (dto.description !== undefined) patch.description = dto.description;
    if (Object.keys(patch).length) await repo.update({ id }, patch);
    if (dto.permissions) await this.setPermissions(id, dto.permissions);
    const out = await this.json(await repo.findOne({ where: { id } }));
    await this.audit.admin(req, 'role.update', 'Role', id, before, out);
    return out;
  }
}

@ApiTags('admin-roles')
@ApiBearerAuth()
@Controller('admin/roles')
@Secured({ type: 'admin', perms: ['roles.manage'] })
@Dependencies(RolesService)
class RolesController {
  constructor(svc) { this.svc = svc; }
  @Get()
  list() { return this.svc.list(); }

  @Post()
  @Bind(Req(), Body(v({
    key: { min: 2, max: 40 }, name: { min: 2, max: 80 }, description: { required: false, max: 255 },
    permissions: { type: 'array', required: false },
  })))
  create(req, b) { return this.svc.create(req, b); }

  @Put(':id')
  @Bind(Req(), Param('id'), Body(v({
    name: { required: false, min: 2, max: 80 }, description: { required: false, max: 255 }, permissions: { type: 'array', required: false },
  })))
  update(req, id, b) { return this.svc.update(req, id, b); }
}

@Module({ controllers: [RolesController], providers: [RolesService], exports: [RolesService] })
class RolesModule {}

module.exports = { RolesModule, RolesService };
