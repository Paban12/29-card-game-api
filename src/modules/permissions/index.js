'use strict';
const { Module, Injectable, Dependencies, Controller, Get } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured } = require('../../core/core.module');

const PERMISSIONS = [
  ['dashboard.view', 'View the admin dashboard'], ['users.view', 'View users'], ['users.edit', 'Edit users'], ['users.block', 'Block / deactivate users'],
  ['rooms.view', 'View rooms'], ['rooms.manage', 'Cancel / close rooms'], ['games.view', 'View games'], ['games.manage', 'Manage games'],
  ['reports.view', 'View reports'], ['reports.export', 'Export reports'], ['settings.view', 'View settings'], ['settings.edit', 'Edit settings'],
  ['robots.manage', 'Manage robots'], ['roles.manage', 'Manage roles and permissions'], ['audit.view', 'View audit logs'],
  ['staff.view', 'View staff accounts and the permission matrix'], ['staff.manage', 'Create, edit, deactivate staff and reset their passwords'],
  ['broadcast.view', 'View broadcast history'], ['broadcast.send', 'Send, resend and delete broadcasts'], ['wallet.adjust', 'Adjust player coin balances'],
];

@Injectable()
@Dependencies(DataSource)
class PermissionsService {
  constructor(ds) { this.ds = ds; }
  list() { return this.ds.getRepository('Permission').find({ order: { key: 'ASC' } }); }
}

@ApiTags('admin-permissions')
@ApiBearerAuth()
@Controller('admin/permissions')
@Secured({ type: 'admin', perms: ['roles.manage'] })
@Dependencies(PermissionsService)
class PermissionsController {
  constructor(svc) { this.svc = svc; }
  @Get()
  list() { return this.svc.list(); }
}

@Module({ controllers: [PermissionsController], providers: [PermissionsService], exports: [PermissionsService] })
class PermissionsModule {}

module.exports = { PermissionsModule, PermissionsService, PERMISSIONS };
