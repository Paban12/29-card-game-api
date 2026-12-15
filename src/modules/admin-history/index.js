'use strict';
/**
 * Read-only admin history endpoints (games, coins, purchases, robot actions, per-user timeline), the dashboard
 * insights widget data and the broadcast composer. Every list is paginated and filterable by date / user / type.
 * Hidden information (hands, a live game's trump) is never returned: game history is limited to finished games.
 */
const { Module, Injectable, Dependencies, Controller, Get, Post, Bind, Req, Param, Query, Body, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, In, Not, Between, MoreThanOrEqual, LessThanOrEqual, Like } = require('typeorm');
const { Secured, AuditService } = require('../../core/core.module');
const { NotificationsModule, NotificationsService } = require('../notifications');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { badRequest, notFound, conflict } = require('../../common/errors');

const perm = (...perms) => Secured({ type: 'admin', perms });
const PURCHASE_TYPES = ['STORE_PURCHASE', 'THEME_PURCHASE'];
const REWARD_TYPES = ['DAILY_CLAIM', 'ACHIEVEMENT', 'LEVEL_UP', 'SIGNUP_BONUS', 'GAME_WIN', 'SPIN', 'MISSION'];
const BROADCAST_CAP = 5000;

/** Parses ?from / ?to (ISO date or datetime). A date-only `to` covers the whole day. */
function dateRange(q) {
  const parse = (val, name, end) => {
    if (val === undefined || val === null || val === '') return null;
    const s = String(val);
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : s);
    if (Number.isNaN(d.getTime())) throw badRequest(`${name} is not a valid date`, 'INVALID_DATE', [{ field: name, message: `${name} is not a valid date` }]);
    return d;
  };
  const from = parse(q.from, 'from', false);
  const to = parse(q.to, 'to', true);
  if (from && to && to < from) throw badRequest('to must not be before from', 'INVALID_RANGE', [{ field: 'to', message: 'to must not be before from' }]);
  return { from, to };
}
const rangeOp = ({ from, to }) => (from && to ? Between(from, to) : from ? MoreThanOrEqual(from) : to ? LessThanOrEqual(to) : undefined);
const withRange = (where, field, r) => { const op = rangeOp(r); if (op) where[field] = op; return where; };
const sortOf = (q, allowed, def) => {
  const [f, d] = String(q.sort || def).split(':');
  return { [allowed.includes(f) ? f : def.split(':')[0]]: String(d).toUpperCase() === 'ASC' ? 'ASC' : 'DESC' };
};
const like = (s) => `%${String(s).replace(/[%_]/g, '').toLowerCase()}%`;

@Injectable()
@Dependencies(DataSource, NotificationsService, AuditService)
class AdminHistoryService {
  constructor(ds, notifications, audit) { Object.assign(this, { ds, notifications, audit }); }

  async userIdsByName(search) {
    const rows = await this.ds.getRepository('User').createQueryBuilder('u')
      .where('(LOWER(u.username) LIKE :s OR LOWER(u.email) LIKE :s)', { s: like(search) }).take(200).getMany();
    return rows.map((r) => r.id);
  }
  async names(ids) {
    const list = [...new Set(ids.filter(Boolean))];
    const rows = list.length ? await this.ds.getRepository('User').find({ where: { id: In(list) } }) : [];
    return Object.fromEntries(rows.map((u) => [u.id, u.username]));
  }

  // ------------------------------------------------------------ games
  async games(q) {
    const { page, limit, skip } = paging(q);
    const r = dateRange(q);
    const qb = this.ds.getRepository('Game').createQueryBuilder('g');
    const status = q.status ? String(q.status).toUpperCase() : null;
    if (status && !['COMPLETED', 'CANCELLED'].includes(status)) throw badRequest('status must be COMPLETED or CANCELLED', 'INVALID_STATUS');
    qb.where(status ? 'g.status = :st' : 'g.status IN (:...sts)', status ? { st: status } : { sts: ['COMPLETED', 'CANCELLED'] });
    if (r.from) qb.andWhere('g.startedAt >= :from', { from: r.from });
    if (r.to) qb.andWhere('g.startedAt <= :to', { to: r.to });
    if (q.variant) qb.andWhere('g.variant = :variant', { variant: String(q.variant).toUpperCase() });
    if (q.userId) qb.andWhere('g.id IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = :uid)', { uid: String(q.userId) });
    if (q.search) {
      qb.andWhere('(g.id LIKE :idl OR g.roomId LIKE :idl OR g.id IN (SELECT gp2."gameId" FROM game_players gp2 WHERE LOWER(gp2.username) LIKE :s))', { idl: `${String(q.search).trim()}%`, s: like(q.search) });
    }
    const order = sortOf(q, ['startedAt', 'endedAt'], 'startedAt:desc');
    const [field, dir] = Object.entries(order)[0];
    qb.orderBy(`g.${field}`, dir).skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return paged(await Promise.all(rows.map((g) => this.gameSummary(g))), page, limit, total);
  }
  async gameSummary(g) {
    const [players, result, rounds] = await Promise.all([
      this.ds.getRepository('GamePlayer').find({ where: { gameId: g.id }, order: { seat: 'ASC' } }),
      this.ds.getRepository('GameResult').findOne({ where: { gameId: g.id } }),
      this.ds.getRepository('GameRound').find({ where: { gameId: g.id }, order: { roundNumber: 'ASC' } }),
    ]);
    const end = g.endedAt || (result && result.endedAt);
    return {
      id: g.id, roomId: g.roomId, variant: g.variant || 'STANDARD', status: g.status, startedAt: g.startedAt, endedAt: end || null,
      durationSec: g.startedAt && end ? Math.max(0, Math.round((new Date(end) - new Date(g.startedAt)) / 1000)) : null,
      players: players.map((p) => ({ seat: p.seat, team: p.team, userId: p.userId, username: p.username, isRobot: p.isRobot })),
      winnerTeam: result ? result.winnerTeam : null, scoreA: result ? result.scoreA : null, scoreB: result ? result.scoreB : null,
      roundsPlayed: rounds.length, rounds: rounds.map((x) => this.roundJson(x)),
    };
  }
  roundJson(r) {
    return {
      round: r.roundNumber, status: r.status, dealerSeat: r.dealerSeat, contractAmount: r.contractAmount, contractTeam: r.contractTeam, contractSeat: r.contractSeat,
      trumpSuit: r.trumpSuit, multiplier: r.multiplier, success: r.success, gamePointsDelta: r.gamePointsDelta, pairInfo: r.pairInfo || null,
      trumpSelectionMode: r.trumpSelectionMode, startedAt: r.startedAt, endedAt: r.endedAt,
    };
  }
  /** Full record of one finished game: rounds, bids and (when stored) the cards of every trick. */
  async game(id) {
    const g = await this.ds.getRepository('Game').findOne({ where: { id } });
    if (!g) throw notFound('Game not found', 'GAME_NOT_FOUND');
    if (g.status === 'PLAYING') throw conflict('The game is still running; open it from Live Games', 'GAME_IN_PROGRESS');
    const [summary, bids, tricks, plays, rounds, history] = await Promise.all([
      this.gameSummary(g),
      this.ds.getRepository('BidHistory').find({ where: { gameId: id }, order: { createdAt: 'ASC', seq: 'ASC' } }),
      this.ds.getRepository('Trick').find({ where: { gameId: id }, order: { createdAt: 'ASC', trickNumber: 'ASC' } }),
      this.ds.getRepository('CardPlay').find({ where: { gameId: id }, order: { createdAt: 'ASC', playOrder: 'ASC' } }),
      this.ds.getRepository('GameRound').find({ where: { gameId: id } }),
      this.ds.getRepository('GameHistory').find({ where: { gameId: id }, order: { seq: 'ASC' } }),
    ]);
    const roundNo = Object.fromEntries(rounds.map((r) => [r.id, r.roundNumber]));
    const scores = await this.ds.getRepository('GameScore').find({ where: { gameId: id }, order: { createdAt: 'ASC' } });
    return {
      ...summary,
      bids: bids.map((b) => ({ round: roundNo[b.roundId] || null, seat: b.seat, action: b.action, amount: b.amount, isRobot: b.isRobot, at: b.createdAt })),
      tricks: tricks.map((t) => ({
        round: roundNo[t.roundId] || null, trickNumber: t.trickNumber, leadSeat: t.leadSeat, winnerSeat: t.winnerSeat, points: t.points,
        plays: plays.filter((p) => p.trickId === t.id).map((p) => ({ seat: p.seat, card: p.card })),
      })),
      tricksStored: tricks.length > 0,
      scores: scores.map((s) => ({ round: s.roundNumber, team: s.team, points: s.points, tricks: s.tricks, lastTrickBonus: s.lastTrickBonus, contractMade: s.contractMade, matchScoreAfter: s.matchScoreAfter, gamePointsDelta: s.gamePointsDelta })),
      doubleHistory: history.filter((h) => h.type === 'doubleUpdated').map((h) => ({ round: h.data && h.data.round, state: h.data && h.data.state, multiplier: h.data && h.data.multiplier, by: h.data && h.data.by, at: h.createdAt })),
    };
  }

  // ------------------------------------------------------------ coins / purchases
  async coins(q, fixedTypes) {
    const { page, limit, skip } = paging(q);
    const where = withRange({}, 'createdAt', dateRange(q));
    if (q.userId) where.userId = String(q.userId);
    else if (q.search) {
      const ids = await this.userIdsByName(q.search);
      where.userId = In(ids.length ? ids : ['none']);
    }
    if (fixedTypes) where.type = q.type && fixedTypes.includes(String(q.type).toUpperCase()) ? String(q.type).toUpperCase() : In(fixedTypes);
    else if (q.type) where.type = String(q.type).toUpperCase();
    if (q.direction === 'credit') where.amount = MoreThanOrEqual(0);
    else if (q.direction === 'debit') where.amount = LessThanOrEqual(-1);
    const order = sortOf(q, ['createdAt', 'amount'], 'createdAt:desc');
    const [rows, total] = await this.ds.getRepository('CoinTransaction').findAndCount({ where, order, skip, take: limit });
    const names = await this.names(rows.map((r) => r.userId));
    return paged(rows.map((t) => ({
      id: t.id, userId: t.userId, username: names[t.userId] || null, amount: t.amount, type: t.type, refId: t.refId, balanceAfter: t.balanceAfter, note: t.note, createdAt: t.createdAt,
    })), page, limit, total);
  }

  // ------------------------------------------------------------ robots
  async robots(q) {
    const { page, limit, skip } = paging(q);
    const where = withRange({}, 'createdAt', dateRange(q));
    if (q.gameId) where.gameId = String(q.gameId);
    if (q.actionType) where.actionType = String(q.actionType);
    if (q.difficulty) where.difficulty = String(q.difficulty).toUpperCase();
    if (q.success === 'true' || q.success === 'false') where.success = q.success === 'true';
    if (q.search) where.robotName = Like(`%${String(q.search).replace(/[%_]/g, '')}%`);
    const order = sortOf(q, ['createdAt', 'delayMs'], 'createdAt:desc');
    const [rows, total] = await this.ds.getRepository('RobotActivityLog').findAndCount({ where, order, skip, take: limit });
    return paged(rows.map((r) => ({
      id: r.id, gameId: r.gameId, roomId: r.roomId, seat: r.seat, robotName: r.robotName, difficulty: r.difficulty, actionType: r.actionType,
      payload: r.payload, delayMs: r.delayMs, success: r.success, error: r.error, createdAt: r.createdAt,
    })), page, limit, total);
  }

  // ------------------------------------------------------------ user timeline
  async timeline(userId, q) {
    const user = await this.ds.getRepository('User').findOne({ where: { id: userId } });
    if (!user) throw notFound('User not found');
    const { page, limit, skip } = paging(q);
    const r = dateRange(q);
    const kinds = ['login', 'game', 'coin', 'purchase', 'reward', 'achievement', 'activity'];
    const type = q.type ? String(q.type) : null;
    if (type && !kinds.includes(type)) throw badRequest(`type must be one of ${kinds.join(', ')}`, 'INVALID_TYPE');
    const want = (k) => !type || type === k;
    const need = skip + limit;
    const parts = [];
    const take = async (repoName, where, order, map) => {
      const [rows, n] = await this.ds.getRepository(repoName).findAndCount({ where, order, take: need });
      parts.push({ n, items: rows.map(map) });
    };
    if (want('login')) {
      await take('UserSession', withRange({ subjectId: userId, subjectType: 'user' }, 'createdAt', r), { createdAt: 'DESC' }, (s) => ({
        id: `login:${s.id}`, type: 'login', at: s.createdAt, title: 'Logged in', detail: [s.ip, s.userAgent].filter(Boolean).join(' - ') || null,
      }));
    }
    if (want('activity')) {
      await take('UserActivityLog', withRange({ userId }, 'createdAt', r), { createdAt: 'DESC' }, (a) => ({
        id: `activity:${a.id}`, type: 'activity', at: a.createdAt, title: a.action, detail: a.ip || null,
      }));
    }
    if (want('game')) {
      await take('GamePlayer', withRange({ userId }, 'createdAt', r), { createdAt: 'DESC' }, (p) => ({
        id: `game:${p.id}`, type: 'game', at: p.createdAt, title: `Played a game (seat ${p.seat}, team ${p.team})`, detail: null, ref: p.gameId,
      }));
    }
    if (want('coin') || want('purchase') || want('reward')) {
      const kindOf = (t) => (PURCHASE_TYPES.includes(t) ? 'purchase' : REWARD_TYPES.includes(t) ? 'reward' : 'coin');
      const where = withRange({ userId }, 'createdAt', r);
      if (type === 'purchase') where.type = In(PURCHASE_TYPES);
      else if (type === 'reward') where.type = In(REWARD_TYPES);
      else if (type === 'coin') where.type = Not(In([...PURCHASE_TYPES, ...REWARD_TYPES]));
      const [rows, n] = await this.ds.getRepository('CoinTransaction').findAndCount({ where, order: { createdAt: 'DESC' }, take: need });
      parts.push({ n, items: rows.map((t) => this.coinItem(t, kindOf(t.type))) });
    }
    if (want('achievement')) {
      const rows = await this.ds.getRepository('UserAchievement').find({ where: { userId } });
      const items = rows.filter((a) => a.completedAt).map((a) => ({
        id: `achievement:${a.id}`, type: 'achievement', at: a.claimedAt || a.completedAt, title: `Achievement ${a.claimedAt ? 'claimed' : 'completed'}: ${a.achievementKey}`, detail: null,
      })).filter((x) => (!r.from || new Date(x.at) >= r.from) && (!r.to || new Date(x.at) <= r.to));
      parts.push({ n: items.length, items });
    }
    const merged = parts.flatMap((p) => p.items).sort((a, b) => new Date(b.at) - new Date(a.at));
    const total = parts.reduce((a, p) => a + p.n, 0);
    return paged(merged.slice(skip, skip + limit), page, limit, total);
  }
  coinItem(t, kind) {
    return {
      id: `coin:${t.id}`, type: kind, at: t.createdAt, title: `${t.type} ${t.amount >= 0 ? '+' : ''}${t.amount} coins`,
      detail: t.note || t.refId || null, amount: t.amount, balanceAfter: t.balanceAfter,
    };
  }

  // ------------------------------------------------------------ dashboard insights
  async insights() {
    const profiles = await this.ds.getRepository('UserProfile').find({ order: { gamesWon: 'DESC', totalPoints: 'DESC' }, take: 5 });
    const names = await this.names(profiles.map((p) => p.userId));
    const agg = await this.ds.getRepository('UserWallet').createQueryBuilder('w')
      .select('COALESCE(SUM(w.balance),0)', 'balance').addSelect('COALESCE(SUM(w.totalEarned),0)', 'earned')
      .addSelect('COALESCE(SUM(w.totalSpent),0)', 'spent').addSelect('COUNT(*)', 'wallets').getRawOne();
    return {
      topPlayers: profiles.filter((p) => p.gamesPlayed > 0).map((p) => ({
        userId: p.userId, username: names[p.userId] || p.displayName || null, displayName: p.displayName, level: p.level,
        gamesPlayed: p.gamesPlayed, gamesWon: p.gamesWon, winRate: p.gamesPlayed ? Math.round((p.gamesWon / p.gamesPlayed) * 100) : 0,
      })),
      coins: { inCirculation: Number(agg.balance) || 0, totalEarned: Number(agg.earned) || 0, totalSpent: Number(agg.spent) || 0, wallets: Number(agg.wallets) || 0 },
    };
  }

  // ------------------------------------------------------------ broadcast
  async broadcast(req, { title, body }) {
    const users = await this.ds.getRepository('User').find({ where: { status: 'ACTIVE' }, select: ['id'], take: BROADCAST_CAP });
    for (const u of users) await this.notifications.create(u.id, { type: 'ANNOUNCEMENT', title, body: body || null, data: { from: 'admin' } });
    await this.audit.admin(req, 'broadcast.send', 'Notification', null, null, { title, recipients: users.length });
    return { recipients: users.length, capped: users.length >= BROADCAST_CAP };
  }
}

@ApiTags('admin-history')
@ApiBearerAuth()
@Controller('admin')
@Dependencies(AdminHistoryService)
class AdminHistoryController {
  constructor(svc) { this.svc = svc; }

  @Get('history/games') @perm('games.view')
  @Bind(Query())
  games(q) { return this.svc.games(q); }
  @Get('history/games/:id') @perm('games.view')
  @Bind(Param('id'))
  game(id) { return this.svc.game(id); }
  @Get('history/coins') @perm('users.view')
  @Bind(Query())
  coins(q) { return this.svc.coins(q); }
  @Get('history/purchases') @perm('users.view')
  @Bind(Query())
  purchases(q) { return this.svc.coins(q, PURCHASE_TYPES); }
  @Get('history/robots') @perm('games.view')
  @Bind(Query())
  robots(q) { return this.svc.robots(q); }
  @Get('users/:id/timeline') @perm('users.view')
  @Bind(Param('id'), Query())
  timeline(id, q) { return this.svc.timeline(id, q); }
  @Get('dashboard/insights') @perm('dashboard.view')
  insights() { return this.svc.insights(); }
  @Post('broadcast') @HttpCode(200) @perm('broadcast.send')
  @Bind(Req(), Body(v({ title: { min: 2, max: 120 }, body: { required: false, max: 500 } })))
  broadcast(req, b) { return this.svc.broadcast(req, b); }
}

@Module({ imports: [NotificationsModule], controllers: [AdminHistoryController], providers: [AdminHistoryService] })
class AdminHistoryModule {}

module.exports = { AdminHistoryModule, AdminHistoryService };
