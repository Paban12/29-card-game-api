'use strict';
const E = require('../../game-engine');
const { Injectable, Dependencies } = require('@nestjs/common');
const { DataSource, MoreThanOrEqual, In } = require('typeorm');
const { EventBus, PresenceService, AuditService } = require('../../core/core.module');
const { GameService } = require('../game');
const { RoomsService } = require('../rooms');
const { paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { notFound, badRequest, conflict } = require('../../common/errors');

const CHART_RANGES = [7, 14, 30, 90];
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
const startOfDay = (offset = 0) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + offset); return d; };

/** Admin back-office queries. Admins never see hands and never modify bids, cards or scores. */
@Injectable()
@Dependencies(DataSource, EventBus, PresenceService, AuditService, GameService, RoomsService)
class AdminService {
  constructor(ds, bus, presence, audit, games, rooms) {
    Object.assign(this, { ds, bus, presence, audit, games, rooms });
    this.timer = null;
    this.handlers = [];
    for (const evt of ['room.changed', 'game.started', 'game.completed']) {
      const fn = () => this.scheduleDashboard();
      this.bus.on(evt, fn);
      this.handlers.push([evt, fn]);
    }
  }
  onModuleDestroy() {
    for (const [e, f] of this.handlers) this.bus.off(e, f);
    if (this.timer) clearTimeout(this.timer);
    this.stopped = true;
  }
  scheduleDashboard() {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      try { this.bus.publish('admin.emit', { event: 'dashboardUpdated', payload: await this.stats() }); } catch (e) { /* shutting down */ }
    }, 300);
    this.timer.unref();
  }

  // ------------------------------------------------------------ dashboard
  async stats() {
    const c = (name, where) => this.ds.getRepository(name).count(where ? { where } : undefined);
    const today = startOfDay(0);
    const [totalUsers, activeUsers, blockedUsers, newUsersToday, waitingRooms, playingRooms, activeGames, completedToday, gamesToday, robotsToday, regWeek, regMonth] = await Promise.all([
      c('User'), c('User', { status: 'ACTIVE' }), c('User', { status: 'BLOCKED' }), c('User', { createdAt: MoreThanOrEqual(today) }),
      c('GameRoom', { status: 'WAITING' }), c('GameRoom', { status: 'PLAYING' }), c('Game', { status: 'PLAYING' }),
      c('Game', { status: 'COMPLETED', endedAt: MoreThanOrEqual(today) }), c('Game', { startedAt: MoreThanOrEqual(today) }),
      c('RobotActivityLog', { createdAt: MoreThanOrEqual(today) }),
      c('User', { createdAt: MoreThanOrEqual(startOfDay(-6)) }), c('User', { createdAt: MoreThanOrEqual(startOfDay(-29)) }),
    ]);
    return {
      totalUsers, activeUsers, blockedUsers, newUsersToday, onlinePlayers: this.presence.count(), waitingRooms, playingRooms, activeRooms: waitingRooms + playingRooms,
      activeGames, completedGamesToday: completedToday, gamesToday, robotActionsToday: robotsToday,
      registrations: { daily: newUsersToday, weekly: regWeek, monthly: regMonth },
    };
  }
  /** Daily series for the last `days` days (7, 14, 30 or 90; default 14). */
  async charts(q = {}) {
    const raw = q && q.days !== undefined ? Number(q.days) : 14;
    if (!CHART_RANGES.includes(raw)) throw badRequest(`days must be one of ${CHART_RANGES.join(', ')}`, 'INVALID_RANGE');
    const days = raw;
    const since = startOfDay(-(days - 1));
    const [users, games, robots, rooms] = await Promise.all([
      this.ds.getRepository('User').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
      this.ds.getRepository('Game').find({ where: { startedAt: MoreThanOrEqual(since) }, select: ['id', 'startedAt', 'status'] }),
      this.ds.getRepository('RobotActivityLog').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
      this.ds.getRepository('GameRoom').find({ where: { createdAt: MoreThanOrEqual(since) }, select: ['id', 'createdAt'] }),
    ]);
    const labels = [];
    for (let i = days - 1; i >= 0; i--) labels.push(dayKey(startOfDay(-i)));
    const bucket = (rows, field) => { const m = Object.fromEntries(labels.map((l) => [l, 0])); rows.forEach((r) => { const k = dayKey(r[field]); if (k in m) m[k] += 1; }); return labels.map((l) => m[l]); };
    return {
      days, labels,
      registrations: bucket(users, 'createdAt'), games: bucket(games, 'startedAt'), robotActions: bucket(robots, 'createdAt'),
      completedGames: bucket(games.filter((g) => g.status === 'COMPLETED'), 'startedAt'),
      abandonedGames: bucket(games.filter((g) => g.status === 'CANCELLED'), 'startedAt'),
      rooms: bucket(rooms, 'createdAt'),
    };
  }
  async recent() {
    const [users, games, activity] = await Promise.all([
      this.ds.getRepository('User').find({ order: { createdAt: 'DESC' }, take: 8 }),
      this.ds.getRepository('Game').find({ order: { createdAt: 'DESC' }, take: 8 }),
      this.ds.getRepository('AdminActivityLog').find({ order: { createdAt: 'DESC' }, take: 8 }),
    ]);
    return {
      users: users.map((u) => ({ id: u.id, username: u.username, email: u.email, status: u.status, createdAt: u.createdAt })),
      games: games.map((g) => ({ id: g.id, status: g.status, phase: g.phase, matchScore: g.matchScore, startedAt: g.startedAt })),
      activity,
    };
  }

  // ------------------------------------------------------------ users
  async users(q) {
    const { page, limit, skip } = paging(q);
    const qb = this.ds.getRepository('User').createQueryBuilder('u');
    if (q.status) qb.andWhere('u.status = :st', { st: String(q.status).toUpperCase() });
    if (q.search) qb.andWhere('(LOWER(u.username) LIKE :s OR LOWER(u.email) LIKE :s OR u.mobile LIKE :s)', { s: `%${String(q.search).toLowerCase()}%` });
    const sortable = { username: 'u.username', createdAt: 'u.createdAt', lastLoginAt: 'u.lastLoginAt', email: 'u.email' };
    let [field, dir] = String(q.sort || 'createdAt:desc').split(':');
    if (!sortable[field]) field = 'createdAt';
    qb.orderBy(sortable[field], String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();
    const profiles = rows.length ? await this.ds.getRepository('UserProfile').find({ where: { userId: In(rows.map((r) => r.id)) } }) : [];
    return paged(rows.map((u) => this.userJson(u, profiles.find((p) => p.userId === u.id))), page, limit, total);
  }
  userJson(u, p) {
    return {
      id: u.id, username: u.username, email: u.email, mobile: u.mobile, status: u.status, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
      online: this.presence.isOnline(u.id), blockedReason: u.blockedReason,
      profile: p ? { displayName: p.displayName, avatar: p.avatar, level: p.level, gamesPlayed: p.gamesPlayed, gamesWon: p.gamesWon, gamesLost: p.gamesLost, totalPoints: p.totalPoints } : null,
    };
  }
  async user(id) {
    const u = await this.ds.getRepository('User').findOne({ where: { id } });
    if (!u) throw notFound('User not found');
    return this.userJson(u, await this.ds.getRepository('UserProfile').findOne({ where: { userId: id } }));
  }
  async updateUser(req, id, patch) {
    const before = await this.user(id);
    const repo = this.ds.getRepository('User');
    const u = {};
    if (patch.email) {
      const other = await repo.findOne({ where: { email: patch.email } });
      if (other && other.id !== id) throw conflict('Email already used', 'EMAIL_TAKEN');
      u.email = patch.email;
    }
    if (patch.mobile) {
      const other = await repo.findOne({ where: { mobile: patch.mobile } });
      if (other && other.id !== id) throw conflict('Mobile already used', 'MOBILE_TAKEN');
      u.mobile = patch.mobile;
    }
    if (Object.keys(u).length) await repo.update({ id }, u);
    if (patch.displayName !== undefined || patch.avatar !== undefined) {
      const pr = this.ds.getRepository('UserProfile');
      const row = await pr.findOne({ where: { userId: id } });
      const p = {};
      if (patch.displayName !== undefined) p.displayName = patch.displayName;
      if (patch.avatar !== undefined) p.avatar = patch.avatar;
      if (row) await pr.update({ id: row.id }, p); else await pr.save({ userId: id, ...p });
    }
    const after = await this.user(id);
    await this.audit.admin(req, 'user.update', 'User', id, before, after);
    return after;
  }
  async setUserStatus(req, id, status, action, reason) {
    const before = await this.user(id);
    await this.ds.getRepository('User').update({ id }, { status, blockedReason: status === 'BLOCKED' ? reason || null : null });
    if (status !== 'ACTIVE') {
      await this.ds.getRepository('UserSession').createQueryBuilder().update().set({ revokedAt: new Date() })
        .where('"subjectId" = :id AND "subjectType" = \'user\' AND "revokedAt" IS NULL', { id }).execute();
    }
    const after = await this.user(id);
    await this.audit.admin(req, action, 'User', id, { status: before.status }, { status: after.status, reason: reason || null });
    return after;
  }
  async userGames(id, q) {
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('GamePlayer').findAndCount({ where: { userId: id }, relations: ['game'], order: { createdAt: 'DESC' }, skip, take: limit });
    return paged(rows.map((r) => ({ gameId: r.gameId, seat: r.seat, team: r.team, status: r.game.status, matchScore: r.game.matchScore, startedAt: r.game.startedAt, endedAt: r.game.endedAt })), page, limit, total);
  }
  async userLogins(id, q) {
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('UserSession').findAndCount({ where: { subjectId: id, subjectType: 'user' }, order: { createdAt: 'DESC' }, skip, take: limit });
    return paged(rows.map((r) => ({ id: r.id, ip: r.ip, userAgent: r.userAgent, createdAt: r.createdAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt })), page, limit, total);
  }
  async userActivity(id, q) {
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('UserActivityLog').findAndCount({ where: { userId: id }, order: { createdAt: 'DESC' }, skip, take: limit });
    return paged(rows, page, limit, total);
  }
  async userDevices(id) { return this.ds.getRepository('UserDevice').find({ where: { userId: id }, order: { lastSeenAt: 'DESC' } }); }

  // ------------------------------------------------------------ rooms
  async roomsList(q) {
    const { page, limit, skip } = paging(q);
    const qb = this.ds.getRepository('GameRoom').createQueryBuilder('r');
    if (q.status) qb.andWhere('r.status = :s', { s: String(q.status).toUpperCase() });
    if (q.isPrivate !== undefined) qb.andWhere('r.isPrivate = :p', { p: q.isPrivate === 'true' });
    qb.orderBy('r.createdAt', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return paged(await Promise.all(rows.map((r) => this.rooms.toJson(r))), page, limit, total);
  }
  async room(id) {
    const r = await this.ds.getRepository('GameRoom').findOne({ where: { id } });
    if (!r) throw notFound('Room not found', 'ROOM_NOT_FOUND');
    return this.rooms.toJson(r);
  }
  async cancelRoom(req, id, close) {
    const room = await this.ds.getRepository('GameRoom').findOne({ where: { id } });
    if (!room) throw notFound('Room not found', 'ROOM_NOT_FOUND');
    if (['COMPLETED', 'CANCELLED'].includes(room.status)) throw conflict('Room already finished', 'ROOM_CLOSED');
    if (room.status === 'PLAYING' && !close) throw conflict('Use close to end a running game', 'GAME_IN_PROGRESS');
    if (room.gameId && room.status === 'PLAYING') await this.games.cancelGame(room.gameId, 'closed by admin');
    await this.ds.getRepository('GameRoom').update({ id }, { status: 'CANCELLED' });
    this.rooms.clearTimer(id);
    await this.rooms.broadcast(id, [{ name: 'roomUpdated' }]);
    await this.audit.admin(req, close ? 'room.close' : 'room.cancel', 'GameRoom', id, { status: room.status }, { status: 'CANCELLED' });
    return this.room(id);
  }
  async removePlayer(req, id, userId) {
    const room = await this.ds.getRepository('GameRoom').findOne({ where: { id } });
    if (!room) throw notFound('Room not found', 'ROOM_NOT_FOUND');
    if (room.status !== 'WAITING') throw conflict('Players can only be removed from waiting rooms', 'GAME_IN_PROGRESS');
    await this.rooms.leave(id, userId);
    await this.audit.admin(req, 'room.remove-player', 'GameRoom', id, { userId }, null);
    return this.room(id);
  }

  // ------------------------------------------------------------ games
  async gamesList(q) {
    const { page, limit, skip } = paging(q);
    const where = q.status ? { status: String(q.status).toUpperCase() } : {};
    const [rows, total] = await this.ds.getRepository('Game').findAndCount({ where, order: { createdAt: 'DESC' }, skip, take: limit });
    const items = [];
    for (const g of rows) items.push(await this.gameRow(g));
    return paged(items, page, limit, total);
  }
  async gameRow(g) {
    const players = await this.ds.getRepository('GamePlayer').find({ where: { gameId: g.id }, order: { seat: 'ASC' } });
    return {
      id: g.id, roomId: g.roomId, variant: g.variant || 'STANDARD', status: g.status, phase: g.phase, roundNumber: g.roundNumber, matchScore: g.matchScore, startedAt: g.startedAt, endedAt: g.endedAt,
      matchStatus: g.matchStatus || (g.status === 'COMPLETED' ? 'COMPLETED' : 'IN_PROGRESS'), winnerTeam: g.winnerTeam || null, redBlack: g.redBlack || (g.snapshot && g.snapshot.match && g.snapshot.match.counts) || null,
      winTarget: g.snapshot && g.snapshot.match ? g.snapshot.match.target : null, maxRounds: g.snapshot && g.snapshot.match ? g.snapshot.match.profile.maxRounds : null,
      roundsPlayed: g.snapshot && g.snapshot.match ? g.snapshot.match.history.length : 0,
      humans: players.filter((p) => !p.isRobot).length, robots: players.filter((p) => p.isRobot).length,
      players: players.map((p) => ({ seat: p.seat, team: p.team, username: p.username, isRobot: p.isRobot })),
    };
  }
  async activeGames() {
    const rows = await this.ds.getRepository('Game').find({ where: { status: 'PLAYING' }, order: { startedAt: 'DESC' } });
    const out = [];
    for (const g of rows) out.push({ ...(await this.gameRow(g)), state: this.games.publicView(g, g.snapshot) });
    return out;
  }
  /** Full audit view: public state only. Hands and the hidden trump suit are never included. */
  async game(id) {
    const g = await this.games.load(id);
    const [players, bids, tricks, scores, robotActivity, audit, history] = await Promise.all([
      this.games.playersOf(id),
      this.ds.getRepository('BidHistory').find({ where: { gameId: id }, order: { createdAt: 'ASC', seq: 'ASC' } }),
      this.ds.getRepository('Trick').find({ where: { gameId: id }, order: { createdAt: 'ASC', trickNumber: 'ASC' } }),
      this.ds.getRepository('GameScore').find({ where: { gameId: id }, order: { createdAt: 'ASC' } }),
      this.ds.getRepository('RobotActivityLog').find({ where: { gameId: id }, order: { createdAt: 'ASC' } }),
      this.ds.getRepository('GameAuditLog').find({ where: { gameId: id }, order: { createdAt: 'ASC' } }),
      this.ds.getRepository('GameHistory').find({ where: { gameId: id }, order: { seq: 'ASC' } }),
    ]);
    const plays = await this.ds.getRepository('CardPlay').find({ where: { gameId: id }, order: { createdAt: 'ASC', playOrder: 'ASC' } });
    const result = await this.ds.getRepository('GameResult').findOne({ where: { gameId: id } });
    const rounds = await this.ds.getRepository('GameRound').find({ where: { gameId: id }, order: { roundNumber: 'ASC' } });
    const snap = g.snapshot;
    return {
      ...(await this.gameRow(g)),
      state: this.games.publicView(g, g.snapshot),
      players: players.map((p) => ({ seat: p.seat, team: p.team, userId: p.userId, username: p.username, isRobot: p.isRobot, robotDifficulty: p.robotDifficulty, disconnectedAt: p.disconnectedAt })),
      bids: bids.map((b) => ({ roundId: b.roundId, seat: b.seat, action: b.action, amount: b.amount, seq: b.seq, isRobot: b.isRobot, at: b.createdAt })),
      tricks: tricks.map((t) => ({ roundId: t.roundId, trickNumber: t.trickNumber, leadSeat: t.leadSeat, winnerSeat: t.winnerSeat, points: t.points, plays: plays.filter((p) => p.trickId === t.id).map((p) => ({ seat: p.seat, card: p.card, isRobot: p.isRobot })) })),
      scores, result, robotActivity,
      rounds: rounds.map((r) => ({ round: r.roundNumber, dealerSeat: r.dealerSeat, status: r.status, contractAmount: r.contractAmount, contractTeam: r.contractTeam, contractSeat: r.contractSeat, multiplier: r.multiplier, success: r.success, gamePointsDelta: r.gamePointsDelta, startedAt: r.startedAt, endedAt: r.endedAt,
        trumpSelectionMode: r.trumpSelectionMode, seventhCardEnabled: r.seventhCardEnabled, jokerEnabled: r.jokerEnabled,
        // live games never expose the face-down 7th card; the joker/swapped card are never exposed at all
        seventhCard: r.selectedSeventhCard ? { status: r.selectedSeventhCard.status, pickedSlot: r.selectedSeventhCard.pickedSlot === undefined ? null : r.selectedSeventhCard.pickedSlot, ...(r.selectedSeventhCard.status === 'REVEALED' || g.status !== 'PLAYING' ? { card: r.selectedSeventhCard.card, suit: r.selectedSeventhCard.suit } : {}) } : null,
        jokerPick: r.selectedJoker ? { slot: r.selectedJoker.slot, hit: r.selectedJoker.hit } : null })),
      variant: g.variant, rules: g.gameRulesConfig ? E.rulesView(g.gameRulesConfig) : null,
      jokerPlays: plays.filter((p) => p.card && p.card.startsWith('JK')).map((p) => ({ roundId: p.roundId, seat: p.seat, card: p.card })),
      multiplier: snap.engine && snap.engine.doubling ? snap.engine.doubling.multiplier : 1,
      matchScore: snap.match ? { A: snap.match.scores.A, B: snap.match.scores.B } : null,
      roundResults: snap.match ? snap.match.history.map((h) => h.summary) : [],
      doubleHistory: history.filter((h) => h.type === 'doubleUpdated').map((h) => ({ round: h.data.round, state: h.data.state, multiplier: h.data.multiplier, by: h.data.by, at: h.createdAt })),
      disconnects: history.filter((h) => h.type === 'playerDisconnected' || h.type === 'playerReconnected').map((h) => ({ type: h.type, seat: h.data.seat, at: h.createdAt })),
      audit,
    };
  }
}

module.exports = { AdminService };
