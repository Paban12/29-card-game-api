'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Module, Global, Injectable, Dependencies, SetMetadata, UseGuards, applyDecorators } = require('@nestjs/common');
const { Reflector } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { DataSource } = require('typeorm');
const { env } = require('../config/env');
const { unauthorized, forbidden } = require('../common/errors');

/** In-process pub/sub that decouples game logic from sockets/robots (no module cycles). */
class EventBus extends EventEmitter {
  constructor() { super(); this.setMaxListeners(100); }
  publish(type, payload) { this.emit(type, payload); this.emit('*', { type, payload }); }
}
Injectable()(EventBus);

/** Key-value store with TTL + SET NX. Redis when REDIS_URL set, otherwise in-memory. */
class KvService {
  constructor() {
    this.mem = new Map();
    this.redis = null;
    const url = env().redisUrl;
    if (url) {
      const Redis = require('ioredis');
      this.redis = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
      this.redis.on('error', () => {});
    }
  }
  async setNx(key, ttlSeconds = 3600) {
    if (this.redis) return (await this.redis.set(key, '1', 'EX', ttlSeconds, 'NX')) === 'OK';
    const now = Date.now();
    const e = this.mem.get(key);
    if (e && e > now) return false;
    this.mem.set(key, now + ttlSeconds * 1000);
    if (this.mem.size > 20000) for (const [k, exp] of this.mem) if (exp < now) this.mem.delete(k);
    return true;
  }
  async del(key) { if (this.redis) await this.redis.del(key); else this.mem.delete(key); }
  async onModuleDestroy() { if (this.redis) this.redis.disconnect(); }
}
Injectable()(KvService);

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Access JWT + rotating, hashed refresh tokens with reuse detection. */
class TokenService {
  constructor(ds) { this.ds = ds; this.jwt = new JwtService({}); }
  signAccess(claims) {
    const c = env();
    return this.jwt.sign(claims, { secret: c.jwtSecret, expiresIn: c.accessTtl });
  }
  verifyAccess(token) {
    return this.jwt.verify(token, { secret: env().jwtSecret });
  }
  async issue(subject, ctx = {}, familyId) {
    const c = env();
    const fam = familyId || crypto.randomUUID();
    const refreshToken = this.jwt.sign(
      { sub: subject.id, type: subject.type, fam, jti: crypto.randomUUID() },
      { secret: c.jwtRefreshSecret, expiresIn: `${c.refreshTtlDays}d` },
    );
    await this.ds.getRepository('UserSession').save({
      subjectType: subject.type,
      subjectId: subject.id,
      refreshTokenHash: sha256(refreshToken),
      familyId: fam,
      expiresAt: new Date(Date.now() + c.refreshTtlDays * 86400000),
      ip: ctx.ip || null,
      userAgent: ctx.userAgent ? String(ctx.userAgent).slice(0, 250) : null,
    });
    const accessToken = this.signAccess({
      sub: subject.id, type: subject.type, role: subject.role, permissions: subject.permissions,
    });
    return { accessToken, refreshToken };
  }
  /** Returns { payload, session } after validating + revoking the presented refresh token (rotation). */
  async consume(refreshToken, expectedType) {
    let payload;
    try {
      payload = this.jwt.verify(refreshToken, { secret: env().jwtRefreshSecret });
    } catch (e) {
      throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }
    if (expectedType && payload.type !== expectedType) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    const repo = this.ds.getRepository('UserSession');
    const session = await repo.findOne({ where: { refreshTokenHash: sha256(refreshToken) } });
    if (!session) throw unauthorized('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    if (session.revokedAt) {
      // token reuse => revoke the whole family
      await repo.createQueryBuilder().update().set({ revokedAt: new Date() }).where('"familyId" = :f AND "revokedAt" IS NULL', { f: session.familyId }).execute();
      throw unauthorized('Refresh token reuse detected', 'REFRESH_TOKEN_REUSED');
    }
    if (new Date(session.expiresAt) < new Date()) throw unauthorized('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    await repo.update({ id: session.id }, { revokedAt: new Date() });
    return { payload, session };
  }
  async revoke(refreshToken) {
    await this.ds.getRepository('UserSession').update({ refreshTokenHash: sha256(refreshToken) }, { revokedAt: new Date() });
  }
}
Dependencies(DataSource)(TokenService);
Injectable()(TokenService);

/** Writes append-only admin/user activity rows. */
class AuditService {
  constructor(ds) { this.ds = ds; }
  admin(req, action, entityType, entityId, before, after) {
    const adminId = req && req.auth && req.auth.type === 'admin' ? req.auth.sub : null;
    return this.ds.getRepository('AdminActivityLog').save({
      adminId, action, entityType: entityType || null, entityId: entityId ? String(entityId) : null,
      before: before === undefined ? null : before, after: after === undefined ? null : after, ip: req && req.ip ? req.ip : null,
    });
  }
  user(userId, action, meta, ip) {
    return this.ds.getRepository('UserActivityLog').save({ userId: userId || null, action, meta: meta || null, ip: ip || null }).catch(() => null);
  }
}
Dependencies(DataSource)(AuditService);
Injectable()(AuditService);

/** Tracks which users have a live socket on this node (used for online counts and admin monitoring). */
class PresenceService {
  constructor() { this.users = new Map(); }
  add(userId, socketId) {
    if (!this.users.has(userId)) this.users.set(userId, new Set());
    this.users.get(userId).add(socketId);
  }
  /** Returns true when the user has no sockets left. */
  remove(userId, socketId) {
    const s = this.users.get(userId);
    if (!s) return true;
    s.delete(socketId);
    if (s.size === 0) { this.users.delete(userId); return true; }
    return false;
  }
  isOnline(userId) { return this.users.has(userId); }
  count() { return this.users.size; }
  list() { return [...this.users.keys()]; }
}
Injectable()(PresenceService);

/** Short-lived cache of each admin's live status + permissions, so deactivation and role edits apply within seconds. */
const adminCache = new Map();
const clearAdminCache = () => adminCache.clear();

/** Bearer JWT guard driven by @Secured metadata. */
class JwtGuard {
  constructor(reflector, tokens, ds) { this.reflector = reflector; this.tokens = tokens; this.ds = ds; }
  /** Current { status, role, permissions } of an admin (not the possibly stale ones inside the token). */
  async liveAdmin(id) {
    const hit = adminCache.get(id);
    if (hit && hit.exp > Date.now()) return hit.value;
    const admin = await this.ds.getRepository('Admin').findOne({ where: { id }, relations: ['role'] });
    let value = null;
    if (admin) {
      const rps = await this.ds.getRepository('RolePermission').find({ where: { roleId: admin.roleId }, relations: ['permission'] });
      value = { status: admin.status, role: admin.role.key, permissions: rps.map((r) => r.permission.key) };
    }
    adminCache.set(id, { value, exp: Date.now() + 3000 });
    return value;
  }
  async canActivate(context) {
    const req = context.switchToHttp().getRequest();
    const meta = this.reflector.getAllAndOverride('secured', [context.getHandler(), context.getClass()]) || {};
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw unauthorized('Missing access token', 'MISSING_TOKEN');
    let claims;
    try {
      claims = this.tokens.verifyAccess(token);
    } catch (e) {
      throw unauthorized('Invalid or expired access token', 'INVALID_TOKEN');
    }
    const type = meta.type || 'user';
    if (type !== 'any' && claims.type !== type) throw forbidden('Wrong token type', 'WRONG_TOKEN_TYPE');
    if (claims.type === 'admin') {
      const live = await this.liveAdmin(claims.sub);
      if (!live || live.status !== 'ACTIVE') throw unauthorized('Admin account disabled', 'ACCOUNT_INACTIVE');
      claims = { ...claims, role: live.role, permissions: live.permissions };
    }
    if (meta.perms && meta.perms.length) {
      const have = claims.permissions || [];
      const ok = claims.role === 'SUPER_ADMIN' || meta.perms.every((p) => have.includes(p));
      if (!ok) throw forbidden('Missing permission: ' + meta.perms.join(', '), 'MISSING_PERMISSION');
    }
    req.auth = claims;
    return true;
  }
}
Dependencies(Reflector, TokenService, DataSource)(JwtGuard);
Injectable()(JwtGuard);

/** @Secured({type:'user'|'admin'|'any', perms:[..]}) */
const Secured = (opts = {}) => applyDecorators(SetMetadata('secured', opts), UseGuards(JwtGuard));

class CoreModule {}
Global()(CoreModule);
Module({
  providers: [EventBus, KvService, TokenService, AuditService, JwtGuard, PresenceService],
  exports: [EventBus, KvService, TokenService, AuditService, JwtGuard, PresenceService],
})(CoreModule);

module.exports = { clearAdminCache, CoreModule, EventBus, KvService, TokenService, AuditService, JwtGuard, Secured, sha256, PresenceService };
