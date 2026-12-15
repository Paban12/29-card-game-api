'use strict';
/**
 * Maintenance mode, enforced end to end.
 *
 * Settings live in `general.settings`: maintenanceMode, maintenanceMessage, maintenanceEndsAt (ISO, optional),
 * maintenanceAllowList (usernames that may still log in and play, e.g. a test player). Admins are always allowed.
 * The mode switches itself off once maintenanceEndsAt has passed.
 *
 * Policy while it is on:
 *  - Player HTTP API: every request answers 503 { code: 'MAINTENANCE', message, endsAt }, except health, the public
 *    status endpoint, /admin/* and allow-listed users (login, refresh and everything else).
 *  - Sockets: new player connections are refused (`maintenance:started` + `authenticationFailed`), connected players get
 *    `maintenance:started`, and createRoom / joinRoom / startGame are rejected.
 *  - Matches already running are NOT interrupted: a player seated in a PLAYING room keeps their socket and may call the
 *    non-creating HTTP routes (leave, state, wallet, ...) so the match can finish. Creating, joining or starting a room is
 *    blocked for them too, so no NEW game can begin.
 */
const { Module, Global, Injectable, Dependencies, Controller, Get } = require('@nestjs/common');
const { ApiTags } = require('@nestjs/swagger');
const { SkipThrottle } = require('@nestjs/throttler');
const { DataSource } = require('typeorm');
const { SettingsService } = require('../settings');
const { TokenService, EventBus } = require('../../core/core.module');
const { AppError } = require('../../common/errors');
const { env } = require('../../config/env');

const DEFAULT_MESSAGE = 'We are making the game better. Please check back soon.';
const PUBLIC_PREFIXES = ['admin', 'health', 'maintenance', 'docs'];
/** HTTP routes that start a new room/game (blocked even for players who are in a running match). */
const NEW_PLAY_ROUTES = [
  ['POST', /^rooms\/?$/], ['POST', /^rooms\/join-by-code\/?$/], ['POST', /^rooms\/[^/]+\/join\/?$/], ['POST', /^rooms\/[^/]+\/start\/?$/],
];

class MaintenanceError extends AppError {
  constructor(st) {
    super('MAINTENANCE', st.message, 503, undefined);
    this.endsAt = st.endsAt;
  }
  getResponse() { return { code: 'MAINTENANCE', message: this.message, endsAt: this.endsAt }; }
}

class MaintenanceService {
  constructor(ds, settings, tokens, bus) {
    Object.assign(this, { ds, settings, tokens, bus });
    this.names = new Map(); // userId -> { name, exp }
    this.last = null;
  }

  /** Effective state (the switch is off by itself once endsAt has passed). */
  async status() {
    const g = await this.settings.get('general.settings');
    const endsAt = g.maintenanceEndsAt ? new Date(g.maintenanceEndsAt) : null;
    const validEnd = endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt : null;
    const active = Boolean(g.maintenanceMode) && !(validEnd && validEnd.getTime() <= Date.now());
    return {
      active, enabled: Boolean(g.maintenanceMode), message: (g.maintenanceMessage || '').trim() || DEFAULT_MESSAGE,
      endsAt: validEnd ? validEnd.toISOString() : null,
      allowList: (g.maintenanceAllowList || []).map((s) => String(s).toLowerCase()),
    };
  }
  publicStatus(st) { return { active: st.active, message: st.message, endsAt: st.endsAt, serverTime: new Date().toISOString() }; }

  async usernameOf(userId) {
    const hit = this.names.get(userId);
    if (hit && hit.exp > Date.now()) return hit.name;
    const u = await this.ds.getRepository('User').findOne({ where: { id: userId }, select: ['id', 'username'] });
    const name = u ? u.username.toLowerCase() : null;
    this.names.set(userId, { name, exp: Date.now() + 60000 });
    return name;
  }
  async isAllowedUser(userId, st) { return st.allowList.length > 0 && st.allowList.includes(await this.usernameOf(userId)); }
  async inRunningMatch(userId) {
    const n = await this.ds.getRepository('RoomPlayer').createQueryBuilder('p').innerJoin('p.room', 'r')
      .where('p.userId = :userId AND r.status = :s', { userId, s: 'PLAYING' }).getCount();
    return n > 0;
  }

  /** Socket/room guard: throws MaintenanceError when this user may not start something new. */
  async assertCanStartNew(userId) {
    const st = await this.status();
    if (!st.active) return;
    if (await this.isAllowedUser(userId, st)) return;
    throw new MaintenanceError(st);
  }
  /** Socket connection guard: true when the connection may proceed. */
  async mayConnect(claims) {
    if (claims.type !== 'user') return { ok: true };
    const st = await this.status();
    if (!st.active || (await this.isAllowedUser(claims.sub, st)) || (await this.inRunningMatch(claims.sub))) return { ok: true };
    return { ok: false, status: st };
  }

  async exempt(req, rest, st) {
    const method = req.method;
    if (rest === 'auth/login' && method === 'POST') {
      const id = req.body && typeof req.body.identifier === 'string' ? req.body.identifier.trim().toLowerCase() : '';
      return Boolean(id) && st.allowList.includes(id);
    }
    if (rest === 'auth/refresh' && method === 'POST') {
      try {
        const p = this.tokens.jwt.verify((req.body && req.body.refreshToken) || '', { secret: env().jwtRefreshSecret });
        return p.type === 'admin' || (await this.isAllowedUser(p.sub, st));
      } catch (e) { return false; }
    }
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return false;
    let claims;
    try { claims = this.tokens.verifyAccess(header.slice(7)); } catch (e) { return false; }
    if (claims.type === 'admin') return true;
    if (await this.isAllowedUser(claims.sub, st)) return true;
    const startsNew = NEW_PLAY_ROUTES.some(([m, re]) => m === method && re.test(rest));
    return !startsNew && (await this.inRunningMatch(claims.sub));
  }

  /** Express middleware (registered in createApp). Fails open: a lookup error must never lock everybody out. */
  middleware() {
    return async (req, res, next) => {
      try {
        const url = (req.originalUrl || req.url || '').split('?')[0];
        if (!url.startsWith('/api/')) return next();
        const rest = url.slice(5).replace(/\/+$/, '');
        if (PUBLIC_PREFIXES.some((p) => rest === p || rest.startsWith(`${p}/`))) return next();
        const st = await this.status();
        if (!st.active) return next();
        if (await this.exempt(req, rest, st)) return next();
        if (st.endsAt) res.setHeader('Retry-After', String(Math.max(1, Math.ceil((Date.parse(st.endsAt) - Date.now()) / 1000))));
        return res.status(503).json({ success: false, code: 'MAINTENANCE', message: st.message, endsAt: st.endsAt });
      } catch (e) { return next(); }
    };
  }

  /** Called after the admin saved settings; tells connected clients. */
  async announce() {
    const st = await this.status();
    const was = this.last;
    this.last = st.active;
    if (st.active) this.bus.publish('maintenance.changed', { active: true, ...this.publicStatus(st) });
    else if (was) this.bus.publish('maintenance.changed', { active: false, ...this.publicStatus(st) });
    return st;
  }
}
Injectable()(MaintenanceService);
Dependencies(DataSource, SettingsService, TokenService, EventBus)(MaintenanceService);

class MaintenanceController {
  constructor(svc) { this.svc = svc; }
  async status() { return this.svc.publicStatus(await this.svc.status()); }
}
Dependencies(MaintenanceService)(MaintenanceController);
Controller('maintenance')(MaintenanceController);
ApiTags('maintenance')(MaintenanceController);
SkipThrottle()(MaintenanceController);
Get('status')(MaintenanceController.prototype, 'status', Object.getOwnPropertyDescriptor(MaintenanceController.prototype, 'status'));

class MaintenanceModule {}
Global()(MaintenanceModule);
Module({ controllers: [MaintenanceController], providers: [MaintenanceService], exports: [MaintenanceService] })(MaintenanceModule);

module.exports = { MaintenanceModule, MaintenanceService, MaintenanceError, DEFAULT_MESSAGE };
