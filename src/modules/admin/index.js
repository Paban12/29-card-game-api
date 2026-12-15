'use strict';
const { Module, Controller, Get, Post, Patch, Put, Bind, Req, Param, Body, Query, HttpCode, Dependencies } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { Secured, AuditService } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { GameModule } = require('../game');
const { RoomsModule } = require('../rooms');
const { SettingsModule, SettingsService } = require('../settings');
const { AdminService } = require('./admin.service');
const { badRequest } = require('../../common/errors');
const { MaintenanceService } = require('../maintenance');

/** Admin game settings validation (only the keys present are checked). */
function checkGameSettings(g) {
  const rng = (key, lo, hi) => {
    if (g[key] === undefined) return;
    if (!Number.isInteger(g[key]) || g[key] < lo || g[key] > hi) throw badRequest(`${key} must be an integer ${lo}..${hi}`, 'INVALID_SETTING');
  };
  rng('winTarget', 3, 12);
  rng('maxRounds', 6, 200);
  rng('eventDelayMs', 0, 15000);
}

/** Maintenance fields of general.settings (the rest of the object is passed through). */
function checkGeneralSettings(g) {
  const fail = (field, message) => { throw badRequest(message, 'INVALID_SETTING', [{ field, message }]); };
  if (g.maintenanceMessage !== undefined && (typeof g.maintenanceMessage !== 'string' || g.maintenanceMessage.length > 300)) fail('maintenanceMessage', 'Maintenance message must be text of at most 300 characters');
  if (g.maintenanceEndsAt) {
    const t = Date.parse(g.maintenanceEndsAt);
    if (Number.isNaN(t)) fail('maintenanceEndsAt', 'End time is not a valid date');
    if (g.maintenanceMode && t <= Date.now()) fail('maintenanceEndsAt', 'End time must be in the future');
  }
  if (g.maintenanceAllowList !== undefined) {
    const l = g.maintenanceAllowList;
    if (!Array.isArray(l) || l.length > 20) fail('maintenanceAllowList', 'Allow-list must be a list of at most 20 usernames');
    if (l.some((u) => typeof u !== 'string' || !/^[A-Za-z0-9_.-]{3,30}$/.test(u))) fail('maintenanceAllowList', 'Usernames must be 3-30 letters, digits, _ . -');
  }
}

const perm = (...perms) => Secured({ type: 'admin', perms });

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
@Dependencies(AdminService, SettingsService, AuditService, MaintenanceService)
class AdminController {
  constructor(admin, settings, audit, maintenance) { Object.assign(this, { admin, settings, audit, maintenance }); }

  // ---- dashboard
  @Get('dashboard/stats') @perm('dashboard.view')
  stats() { return this.admin.stats(); }
  @Get('dashboard/charts') @perm('dashboard.view')
  @Bind(Query())
  charts(q) { return this.admin.charts(q); }
  @Get('dashboard/recent') @perm('dashboard.view')
  recent() { return this.admin.recent(); }

  // ---- users
  @Get('users') @perm('users.view')
  @Bind(Query())
  users(q) { return this.admin.users(q); }
  @Get('users/:id') @perm('users.view')
  @Bind(Param('id'))
  user(id) { return this.admin.user(id); }
  @Patch('users/:id') @perm('users.edit')
  @Bind(Req(), Param('id'), Body(v({
    email: { required: false, max: 160, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, lower: true },
    mobile: { required: false, pattern: /^\+?[0-9]{8,15}$/ },
    displayName: { required: false, min: 1, max: 60 },
    avatar: { required: false, max: 255 },
  })))
  updateUser(req, id, b) { return this.admin.updateUser(req, id, b); }
  @Post('users/:id/activate') @HttpCode(200) @perm('users.block')
  @Bind(Req(), Param('id'))
  activate(req, id) { return this.admin.setUserStatus(req, id, 'ACTIVE', 'user.activate'); }
  @Post('users/:id/deactivate') @HttpCode(200) @perm('users.block')
  @Bind(Req(), Param('id'))
  deactivate(req, id) { return this.admin.setUserStatus(req, id, 'INACTIVE', 'user.deactivate'); }
  @Post('users/:id/block') @HttpCode(200) @perm('users.block')
  @Bind(Req(), Param('id'), Body())
  block(req, id, b) { return this.admin.setUserStatus(req, id, 'BLOCKED', 'user.block', b && b.reason ? String(b.reason).slice(0, 250) : null); }
  @Post('users/:id/unblock') @HttpCode(200) @perm('users.block')
  @Bind(Req(), Param('id'))
  unblock(req, id) { return this.admin.setUserStatus(req, id, 'ACTIVE', 'user.unblock'); }
  @Get('users/:id/games') @perm('users.view')
  @Bind(Param('id'), Query())
  userGames(id, q) { return this.admin.userGames(id, q); }
  @Get('users/:id/logins') @perm('users.view')
  @Bind(Param('id'), Query())
  userLogins(id, q) { return this.admin.userLogins(id, q); }
  @Get('users/:id/activity') @perm('users.view')
  @Bind(Param('id'), Query())
  userActivity(id, q) { return this.admin.userActivity(id, q); }
  @Get('users/:id/devices') @perm('users.view')
  @Bind(Param('id'))
  userDevices(id) { return this.admin.userDevices(id); }

  // ---- rooms
  @Get('rooms') @perm('rooms.view')
  @Bind(Query())
  rooms(q) { return this.admin.roomsList(q); }
  @Get('rooms/:id') @perm('rooms.view')
  @Bind(Param('id'))
  room(id) { return this.admin.room(id); }
  @Post('rooms/:id/cancel') @HttpCode(200) @perm('rooms.manage')
  @Bind(Req(), Param('id'))
  cancel(req, id) { return this.admin.cancelRoom(req, id, false); }
  @Post('rooms/:id/close') @HttpCode(200) @perm('rooms.manage')
  @Bind(Req(), Param('id'))
  close(req, id) { return this.admin.cancelRoom(req, id, true); }
  @Post('rooms/:id/remove-player') @HttpCode(200) @perm('rooms.manage')
  @Bind(Req(), Param('id'), Body(v({ userId: { min: 8, max: 64 } })))
  removePlayer(req, id, b) { return this.admin.removePlayer(req, id, b.userId); }

  // ---- games (declared active before :id)
  @Get('games') @perm('games.view')
  @Bind(Query())
  games(q) { return this.admin.gamesList(q); }
  @Get('games/active') @perm('games.view')
  active() { return this.admin.activeGames(); }
  @Get('games/:id') @perm('games.view')
  @Bind(Param('id'))
  game(id) { return this.admin.game(id); }

  // ---- settings
  @Get('settings') @perm('settings.view')
  async getSettings() { return this.settings.all(); }
  @Put('settings') @perm('settings.edit')
  @Bind(Req(), Body())
  async putSettings(req, body) {
    const allowed = ['robots.config', 'game.settings', 'general.settings', 'rewards.settings'];
    const out = {};
    for (const [k, val] of Object.entries(body || {})) {
      if (!allowed.includes(k) || typeof val !== 'object' || val === null) continue;
      if (k === 'game.settings') checkGameSettings(val);
      if (k === 'general.settings') {
        const merged = { ...(await this.settings.get(k)), ...val };
        if (val.maintenanceAllowList) val.maintenanceAllowList = val.maintenanceAllowList.map((u) => u.trim());
        if (val.maintenanceEndsAt === '') val.maintenanceEndsAt = null;
        if (Object.keys(val).some((key) => key.startsWith('maintenance'))) checkGeneralSettings(merged); // other general edits never trip on an old end time
      }
      const before = await this.settings.get(k);
      out[k] = await this.settings.set(k, val);
      await this.audit.admin(req, 'settings.update', 'AppSettings', k, before, out[k]);
    }
    if (out['general.settings']) await this.maintenance.announce();
    return { ...(await this.settings.all()) };
  }
  @Get('settings/rule-profiles') @perm('settings.view')
  ruleProfiles() { return this.settings.ruleProfiles(); }
  @Put('settings/rule-profiles') @perm('settings.edit')
  @Bind(Req(), Body(v({
    id: { required: false, min: 8, max: 64 }, name: { min: 2, max: 80 }, isDefault: { type: 'boolean', required: false, default: false },
    config: { type: 'object' },
  })))
  async saveRuleProfile(req, b) {
    const row = await this.settings.saveRuleProfile(b);
    await this.audit.admin(req, 'settings.rule-profile.save', 'GameRuleProfile', row.id, null, { name: row.name, config: row.config });
    return row;
  }
}

@Module({
  imports: [GameModule, RoomsModule, SettingsModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
class AdminModule {}

module.exports = { AdminModule, AdminService };
