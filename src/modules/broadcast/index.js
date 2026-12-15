'use strict';
/**
 * Admin broadcasts: audience targeting, recipient preview, optional once-only coin reward, history, resend, recall.
 * Each recipient gets an in-app notification (type ANNOUNCEMENT, data.kind = INFO|PROMO|MAINTENANCE|REWARD) pushed live
 * through the existing notification socket event. A reward is claimed with POST /notifications/:id/claim and paid
 * through the shared coin ledger (type BROADCAST, unique per notification), so it can only be claimed once.
 *
 * Not built: scheduled sends. The backend has no scheduler/cron facility (no timers or @nestjs/schedule), so a
 * "send later" feature would need a new job runner. Broadcasts are sent immediately.
 */
const { Module, Injectable, Dependencies, Controller, Get, Post, Delete, Bind, Req, Param, Body, Query, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, In } = require('typeorm');
const { Secured, AuditService, PresenceService } = require('../../core/core.module');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { badRequest, notFound, forbidden } = require('../../common/errors');
const { NotificationsModule, NotificationsService } = require('../notifications');
const { RewardsModule, WalletService } = require('../rewards');

const KINDS = ['INFO', 'PROMO', 'MAINTENANCE', 'REWARD'];
const MODES = ['ALL', 'SELECTED', 'TEST'];
const RECIPIENT_CAP = 5000; // one broadcast never reaches more than this many players
const MAX_COINS_EACH = 5000;
const MAX_COINS_TOTAL = 1000000;
const isTestName = (name) => /^test/i.test(name);

/** Validate + normalise the audience object. Throws 400 with field errors. */
function cleanAudience(a) {
  const err = (field, message) => { throw badRequest(message, 'VALIDATION_ERROR', [{ field: `audience.${field}`, message }]); };
  if (!a || typeof a !== 'object' || Array.isArray(a)) err('mode', 'Choose who should receive the broadcast');
  if (!MODES.includes(a.mode)) err('mode', `Audience must be one of ${MODES.join(', ')}`);
  const out = { mode: a.mode };
  if (a.mode === 'SELECTED') {
    if (!Array.isArray(a.userIds) || a.userIds.length === 0) err('userIds', 'Select at least one player');
    if (a.userIds.length > 200) err('userIds', 'Select at most 200 players');
    if (a.userIds.some((id) => typeof id !== 'string' || id.length < 8 || id.length > 64)) err('userIds', 'Invalid player id');
    out.userIds = [...new Set(a.userIds)];
    return out;
  }
  if (a.mode === 'TEST') return out;
  const int = (key, lo, hi) => {
    if (a[key] === undefined || a[key] === null || a[key] === '') return;
    const n = Number(a[key]);
    if (!Number.isInteger(n) || n < lo || n > hi) err(key, `${key} must be a whole number ${lo}..${hi}`);
    out[key] = n;
  };
  int('levelMin', 1, 1000); int('levelMax', 1, 1000); int('topRank', 1, RECIPIENT_CAP);
  if (out.levelMin && out.levelMax && out.levelMin > out.levelMax) err('levelMax', 'Maximum level must not be below the minimum');
  for (const key of ['lastLoginFrom', 'lastLoginTo']) {
    if (!a[key]) continue;
    if (Number.isNaN(Date.parse(a[key]))) err(key, 'Not a valid date');
    out[key] = new Date(a[key]).toISOString();
  }
  if (out.lastLoginFrom && out.lastLoginTo && out.lastLoginFrom > out.lastLoginTo) err('lastLoginTo', 'End of the login range must not be before its start');
  if (a.onlyOnline) out.onlyOnline = true;
  return out;
}

class BroadcastService {
  constructor(ds, notifications, audit, presence, wallet) { Object.assign(this, { ds, notifications, audit, presence, wallet }); }
  get repo() { return this.ds.getRepository('Broadcast'); }

  /** Active players matching the audience: [{ id, username }] (at most RECIPIENT_CAP, `total` is the uncapped count). */
  async resolve(audience) {
    const users = await this.ds.getRepository('User').find({ where: { status: 'ACTIVE' }, select: ['id', 'username', 'lastLoginAt'] });
    let rows = users;
    if (audience.mode === 'SELECTED') {
      const want = new Set(audience.userIds);
      rows = users.filter((u) => want.has(u.id));
    } else if (audience.mode === 'TEST') {
      rows = users.filter((u) => isTestName(u.username));
    } else {
      const needProfile = audience.levelMin || audience.levelMax || audience.topRank;
      if (needProfile) {
        const profiles = await this.ds.getRepository('UserProfile').find({ select: ['userId', 'level', 'gamesWon', 'totalPoints'] });
        const by = new Map(profiles.map((p) => [p.userId, p]));
        rows = rows.filter((u) => {
          const p = by.get(u.id);
          const lvl = p ? p.level : 1;
          return (!audience.levelMin || lvl >= audience.levelMin) && (!audience.levelMax || lvl <= audience.levelMax);
        });
        if (audience.topRank) {
          // leaderboard rank: most games won first, then total points
          const rank = [...profiles].sort((a, b) => b.gamesWon - a.gamesWon || b.totalPoints - a.totalPoints).slice(0, audience.topRank).map((p) => p.userId);
          const top = new Set(rank);
          rows = rows.filter((u) => top.has(u.id));
        }
      }
      if (audience.lastLoginFrom) rows = rows.filter((u) => u.lastLoginAt && new Date(u.lastLoginAt).toISOString() >= audience.lastLoginFrom);
      if (audience.lastLoginTo) rows = rows.filter((u) => u.lastLoginAt && new Date(u.lastLoginAt).toISOString() <= audience.lastLoginTo);
      if (audience.onlyOnline) rows = rows.filter((u) => this.presence.isOnline(u.id));
    }
    const total = rows.length;
    return { total, capped: total > RECIPIENT_CAP, users: rows.slice(0, RECIPIENT_CAP).map((u) => ({ id: u.id, username: u.username })) };
  }

  async preview(rawAudience) {
    const r = await this.resolve(cleanAudience(rawAudience));
    return { count: Math.min(r.total, RECIPIENT_CAP), total: r.total, capped: r.capped, cap: RECIPIENT_CAP, sample: r.users.slice(0, 5) };
  }

  assertCoins(req, kind, coins, count) {
    if (!coins) return;
    if (kind !== 'REWARD') throw badRequest('A coin reward can only be attached to a Reward broadcast', 'VALIDATION_ERROR', [{ field: 'coinReward', message: 'Choose the Reward type to attach coins' }]);
    const a = req.auth || {};
    if (a.role !== 'SUPER_ADMIN' && !(a.permissions || []).includes('wallet.adjust')) throw forbidden('Attaching coins needs the wallet.adjust permission', 'MISSING_PERMISSION');
    if (coins * count > MAX_COINS_TOTAL) throw badRequest(`This would give out ${coins * count} coins in total; the limit per broadcast is ${MAX_COINS_TOTAL}`, 'COIN_LIMIT', [{ field: 'coinReward', message: `Total coins (${coins * count}) exceed the limit of ${MAX_COINS_TOTAL}` }]);
  }

  async send(req, dto, { sourceId } = {}) {
    const audience = cleanAudience(dto.audience);
    const kind = dto.kind || 'INFO';
    const coins = dto.coinReward || 0;
    if (kind === 'REWARD' && !coins) throw badRequest('A Reward broadcast needs a coin amount', 'VALIDATION_ERROR', [{ field: 'coinReward', message: 'Enter how many coins to give' }]);
    const r = await this.resolve(audience);
    if (r.users.length === 0) throw badRequest('No active players match this audience', 'NO_RECIPIENTS');
    this.assertCoins(req, kind, coins, r.users.length);
    const row = await this.repo.save({
      title: dto.title, body: dto.body || null, kind, coinReward: coins, audience, recipients: r.users.length, status: 'SENT',
      sourceId: sourceId || null, adminId: req.auth.sub,
    });
    for (const u of r.users) {
      await this.notifications.create(u.id, {
        type: 'ANNOUNCEMENT', title: dto.title, body: dto.body || null, broadcastId: row.id,
        data: { from: 'admin', broadcastId: row.id, kind, ...(coins ? { coins } : {}) },
      });
    }
    await this.audit.admin(req, sourceId ? 'broadcast.resend' : 'broadcast.send', 'Broadcast', row.id, null, { title: dto.title, kind, coinReward: coins, audience, recipients: r.users.length, capped: r.capped });
    return { ...row, capped: r.capped };
  }

  async list(q) {
    const { page, limit, skip } = paging(q);
    const [items, total] = await this.repo.findAndCount({ order: { createdAt: 'DESC' }, skip, take: limit });
    const out = [];
    for (const b of items) {
      let claims = 0;
      if (b.coinReward) {
        const notes = await this.ds.getRepository('Notification').find({ where: { broadcastId: b.id }, select: ['id'] });
        if (notes.length) claims = await this.ds.getRepository('CoinTransaction').count({ where: { type: 'BROADCAST', refId: In(notes.map((n) => n.id)) } });
      }
      out.push({ ...b, claimed: claims });
    }
    return paged(out, page, limit, total);
  }

  async resend(req, id) {
    const b = await this.repo.findOne({ where: { id } });
    if (!b) throw notFound('Broadcast not found', 'BROADCAST_NOT_FOUND');
    return this.send(req, { title: b.title, body: b.body, kind: b.kind, coinReward: b.coinReward, audience: b.audience }, { sourceId: b.id });
  }

  /** Delete the history row and recall the notifications players have not opened yet. Opened/claimed ones stay. */
  async remove(req, id) {
    const b = await this.repo.findOne({ where: { id } });
    if (!b) throw notFound('Broadcast not found', 'BROADCAST_NOT_FOUND');
    const notes = this.ds.getRepository('Notification');
    const unread = await notes.createQueryBuilder('n').where('n.broadcastId = :id AND n.readAt IS NULL', { id }).getCount();
    await notes.createQueryBuilder().delete().where('"broadcastId" = :id AND "readAt" IS NULL', { id }).execute();
    await this.repo.delete({ id });
    await this.audit.admin(req, 'broadcast.delete', 'Broadcast', id, { title: b.title, recipients: b.recipients }, { recalledUnread: unread });
    return { deleted: true, recalledUnread: unread };
  }

  /** Player claims the coins attached to a notification (once). */
  async claim(userId, notificationId) {
    const n = await this.ds.getRepository('Notification').findOne({ where: { id: notificationId, userId } });
    const coins = n && n.data && n.data.coins;
    if (!n || !coins) throw notFound('This notification has no reward', 'NO_REWARD');
    const out = await this.wallet.run(userId, async (em, ctx) => {
      const r = await this.wallet.applyTx(em, ctx, userId, coins, 'BROADCAST', n.id, `Reward: ${n.title}`.slice(0, 120));
      await em.getRepository('Notification').update({ id: n.id }, { readAt: n.readAt || new Date(), data: { ...n.data, claimedAt: n.data.claimedAt || new Date().toISOString() } });
      return { claimed: r.applied, alreadyClaimed: !r.applied, coins, balance: r.balance };
    });
    return out;
  }

  /** Searchable player picker for the audience selector. */
  async searchUsers(q) {
    const term = String(q.q || '').trim().toLowerCase();
    if (term.length < 2) return [];
    const rows = await this.ds.getRepository('User').createQueryBuilder('u')
      .select(['u.id', 'u.username', 'u.email']).where('u.status = :s AND (LOWER(u.username) LIKE :t OR LOWER(u.email) LIKE :t)', { s: 'ACTIVE', t: `%${term.replace(/[%_]/g, '')}%` })
      .orderBy('u.username', 'ASC').take(20).getMany();
    return rows.map((u) => ({ id: u.id, username: u.username, email: u.email }));
  }
}
Injectable()(BroadcastService);
Dependencies(DataSource, NotificationsService, AuditService, PresenceService, WalletService)(BroadcastService);

class BroadcastAdminController {
  constructor(svc) { this.svc = svc; }
  list(q) { return this.svc.list(q); }
  users(q) { return this.svc.searchUsers(q); }
  preview(b) { return this.svc.preview(b.audience); }
  send(req, b) { return this.svc.send(req, b); }
  resend(req, id) { return this.svc.resend(req, id); }
  remove(req, id) { return this.svc.remove(req, id); }
}
Dependencies(BroadcastService)(BroadcastAdminController);
Controller('admin/broadcasts')(BroadcastAdminController);
ApiTags('admin-broadcast')(BroadcastAdminController); ApiBearerAuth()(BroadcastAdminController);
const route = (C, name, verb, path, secured, args, status) => {
  const d = Object.getOwnPropertyDescriptor(C.prototype, name);
  verb(path)(C.prototype, name, d);
  if (status) HttpCode(status)(C.prototype, name, d);
  Secured(secured)(C.prototype, name, d);
  if (args) Bind(...args)(C.prototype, name, d);
};
const view = { type: 'admin', perms: ['broadcast.view'] };
const send = { type: 'admin', perms: ['broadcast.send'] };
route(BroadcastAdminController, 'list', Get, '', view, [Query()]);
route(BroadcastAdminController, 'users', Get, 'users', view, [Query()]);
route(BroadcastAdminController, 'preview', Post, 'preview', send, [Body(v({ audience: { type: 'object' } }))], 200);
route(BroadcastAdminController, 'send', Post, '', send, [Req(), Body(v({
  title: { type: 'string', min: 2, max: 120 }, body: { type: 'string', max: 500, required: false },
  kind: { type: 'string', enum: KINDS, required: false, default: 'INFO' },
  coinReward: { type: 'int', min: 0, max: MAX_COINS_EACH, required: false, default: 0 },
  audience: { type: 'object' },
}))], 200);
route(BroadcastAdminController, 'resend', Post, ':id/resend', send, [Req(), Param('id')], 200);
route(BroadcastAdminController, 'remove', Delete, ':id', send, [Req(), Param('id')]);

class BroadcastClaimController {
  constructor(svc) { this.svc = svc; }
  claim(req, id) { return this.svc.claim(req.auth.sub, id); }
}
Dependencies(BroadcastService)(BroadcastClaimController);
Controller('notifications')(BroadcastClaimController);
ApiTags('notifications')(BroadcastClaimController); ApiBearerAuth()(BroadcastClaimController);
route(BroadcastClaimController, 'claim', Post, ':id/claim', { type: 'user' }, [Req(), Param('id')], 200);

class BroadcastModule {}
Module({
  imports: [NotificationsModule, RewardsModule],
  controllers: [BroadcastAdminController, BroadcastClaimController], providers: [BroadcastService], exports: [BroadcastService],
})(BroadcastModule);

module.exports = { BroadcastModule, BroadcastService, cleanAudience, KINDS, RECIPIENT_CAP };
