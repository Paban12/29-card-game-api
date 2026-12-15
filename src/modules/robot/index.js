'use strict';
const crypto = require('crypto');
const { Module, Injectable, Dependencies, Controller, Get, Put, Post, Delete, Param, Bind, Body, Query, Req } = require('@nestjs/common');
const { DataSource } = require('typeorm');
const E = require('../../game-engine');
const { EventBus, Secured, AuditService } = require('../../core/core.module');
const { SettingsService, SettingsModule } = require('../settings');
const { GameModule, GameService } = require('../game');
const { paging, v } = require('../../common/validate');
const { paged } = require('../../common/http');
const { badRequest, notFound, conflict } = require('../../common/errors');
const { ROBOT_AVATARS } = require('./avatars');

const SUITS = ['H', 'D', 'C', 'S'];

/** Hard ceiling for a robot's thinking time. */
const THINK_MAX_MS = 5000;

/**
 * Random human-like thinking time in ms, always within [min, min(max, 5000)].
 * 'quick' (forced / only-legal plays) uses the lowest quarter of the range, 'hard' (card choices) the upper three quarters,
 * 'normal' (bids, trump, double) the whole range.
 */
function thinkDelay(cfg, kind = 'normal', rand = (a, b) => crypto.randomInt(a, b + 1)) {
  const max = Math.min(THINK_MAX_MS, Math.max(0, Number(cfg && cfg.thinkMaxMs) || 0));
  const min = Math.min(max, Math.max(0, Number(cfg && cfg.thinkMinMs) || 0));
  const span = max - min;
  let lo = min; let hi = max;
  if (kind === 'quick') hi = min + Math.floor(span * 0.25);
  else if (kind === 'hard') lo = min + Math.floor(span * 0.25);
  return hi > lo ? rand(lo, hi) : lo;
}
const suitOf = (card) => card.slice(-1);

/** Thin wrappers around the pure engine robot API with safe fallbacks (a robot must never stall a game). */
class RobotBiddingService {
  decide(view, difficulty, profile) {
    let a;
    try { a = E.decideAction(view, difficulty, profile); } catch (e) { a = null; }
    const b = view.bidding;
    if (a && a.type === 'bid' && Number.isInteger(a.amount) && a.amount >= b.nextMinBid && a.amount <= b.maxBid) return a;
    if (a && a.type === 'pass' && b.canPass) return a;
    if (b.canPass) return { type: 'pass' };
    return { type: 'bid', amount: b.nextMinBid };
  }
}
Injectable()(RobotBiddingService);

class RobotTrumpService {
  decide(view, difficulty, profile) {
    let a;
    try { a = E.decideAction(view, difficulty, profile); } catch (e) { a = null; }
    if (a && a.type === 'trump' && SUITS.includes(a.suit)) return a;
    if (a && a.type === 'trump' && a.mode === 'SEVENTH_CARD' && view.rules && view.rules.seventhCardMode) return a;
    const counts = {};
    for (const c of view.myCards) if (SUITS.includes(suitOf(c))) counts[suitOf(c)] = (counts[suitOf(c)] || 0) + 1;
    const suit = Object.keys(counts).sort((x, y) => counts[y] - counts[x])[0] || 'S';
    return { type: 'trump', suit };
  }
}
Injectable()(RobotTrumpService);

class RobotCardPlayService {
  decide(view, difficulty, profile) {
    let a;
    const pair = E.decidePair(view); // a robot holding the trump K+Q declares first (then plays on the next tick)
    if (pair) return pair;
    try { a = E.decideAction(view, difficulty, profile); } catch (e) { a = null; }
    if (a && a.type === 'play' && view.legalCards.includes(a.card)) return a;
    if (a && a.type === 'reveal' && view.canRevealTrump) return a;
    return { type: 'play', card: view.legalCards[0] || view.myCards[0] };
  }
}
Injectable()(RobotCardPlayService);

/** Joker pick: robots (and timed-out humans) pick a random face-down slot. */
class RobotJokerPickService {
  decide() { return { type: 'jokerPick', slot: crypto.randomInt(0, 4) }; }
}
Injectable()(RobotJokerPickService);

class RobotDoublingService {
  decide(view, difficulty, profile) {
    let a;
    try { a = E.decideAction(view, difficulty, profile); } catch (e) { a = null; }
    const d = view.doubling || {};
    if (a && a.type === 'double' && d.canDouble) return a;
    if (a && a.type === 'redouble' && d.canRedouble) return a;
    return { type: 'decline' };
  }
}
Injectable()(RobotDoublingService);

class RobotDecisionService {
  constructor(bidding, trump, play, doubling, joker) { this.bidding = bidding; this.trump = trump; this.play = play; this.doubling = doubling; this.joker = joker; }
  decide(view, difficulty = 'MEDIUM', profile) {
    switch (view.phase) {
      case 'BIDDING': return this.bidding.decide(view, difficulty, profile);
      case 'TRUMP_SELECTION': return this.trump.decide(view, difficulty, profile);
      case 'SEVENTH_CARD_PICK': return { type: 'seventhPick', slot: crypto.randomInt(0, 4) };
      case 'JOKER_PICK': return this.joker.decide(view, difficulty, profile);
      case 'DOUBLING': return this.doubling.decide(view, difficulty, profile);
      case 'GAME_PLAYING': return this.play.decide(view, difficulty, profile);
      default: return null;
    }
  }
}
Dependencies(RobotBiddingService, RobotTrumpService, RobotCardPlayService, RobotDoublingService, RobotJokerPickService)(RobotDecisionService);
Injectable()(RobotDecisionService);

/** Shared scheduling machinery: one pending action per game, ignored when the game moved on. */
class TurnScheduler {
  constructor() { this.timers = new Map(); }
  clear(gameId) { const t = this.timers.get(gameId); if (t) { clearTimeout(t); this.timers.delete(gameId); } }
  set(gameId, ms, fn) {
    this.clear(gameId);
    const t = setTimeout(() => { this.timers.delete(gameId); fn(); }, Math.max(0, ms));
    this.timers.set(gameId, t);
  }
  clearAll() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }
}

/** Robot seats act server-side after a thinking delay, through the same GameService path as humans. */
class RobotTurnService {
  constructor(ds, bus, games, decisions, settings) {
    Object.assign(this, { ds, bus, games, decisions, settings });
    this.sched = new TurnScheduler();
    this.stopped = false;
    this.onChange = (p) => this.consider(p).catch(() => {});
    this.bus.on('game.changed', this.onChange);
  }
  async onApplicationBootstrap() {
    const rows = await this.ds.getRepository('Game').find({ where: { status: 'PLAYING' } });
    for (const g of rows) {
      const snap = g.snapshot;
      await this.consider({
        gameId: g.id, version: g.version, status: g.status, phase: g.phase, players: snap.match.players,
        turnSeat: require('../game/game.service').turnSeatOf(snap.engine), gateUntil: require('../game/game.service').GameService.prototype.gateUntil(snap) || null,
      });
    }
  }
  onModuleDestroy() { this.stopped = true; this.bus.off('game.changed', this.onChange); this.sched.clearAll(); }

  async consider(p) {
    if (this.stopped) return;
    if (p.status !== 'PLAYING' || p.turnSeat === null || p.turnSeat === undefined) { this.sched.clear(p.gameId); return; }
    const player = p.players.find((x) => x.seat === p.turnSeat);
    if (!player || !player.isRobot) { this.sched.clear(p.gameId); return; }
    const cfg = await this.settings.get('robots.config');
    let forced = false;
    if (p.phase === 'GAME_PLAYING') {
      // Only one legal card: a human would play it almost at once.
      const game = await this.games.load(p.gameId).catch(() => null);
      if (game && game.snapshot) {
        const view = this.games.viewFor(game, game.snapshot, p.turnSeat);
        forced = Array.isArray(view.legalCards) && view.legalCards.length === 1;
      }
    }
    const pauseLeft = p.gateUntil ? Math.max(0, p.gateUntil - Date.now()) : 0;
    const delay = thinkDelay(cfg, forced ? 'quick' : p.phase === 'GAME_PLAYING' ? 'hard' : 'normal') + pauseLeft;
    this.sched.set(p.gameId, delay, () => this.act(p.gameId, p.version, p.turnSeat, delay).catch(() => {}));
  }

  async act(gameId, version, seat, delay) {
    if (this.stopped) return;
    const game = await this.games.load(gameId).catch(() => null);
    if (!game || game.status !== 'PLAYING' || game.version !== version) return; // stale; a newer change event reschedules
    const snap = game.snapshot;
    const gate = this.games.gateUntil(snap);
    if (gate && Date.now() < gate) { // never act before the trick-win / event pause ends
      this.sched.set(gameId, gate - Date.now() + 5, () => this.act(gameId, version, seat, delay).catch(() => {}));
      return;
    }
    const player = snap.match.players[seat];
    const view = this.games.viewFor(game, snap, seat);
    view.playedCards = view.playedCards || [];
    const action = this.decisions.decide(view, player.robotDifficulty || 'MEDIUM', snap.match.profile);
    if (!action) return;
    const log = { gameId, seat, robotName: player.username, difficulty: player.robotDifficulty, actionType: action.type, payload: action, delayMs: delay };
    try {
      await this.games.applyAction(gameId, { seat }, action, `r:${version}:${seat}`, { source: 'robot' });
      await this.ds.getRepository('RobotActivityLog').save({ ...log, roomId: game.roomId, success: true });
      this.bus.publish('robot.activity', { gameId, seat, action: action.type });
    } catch (e) {
      await this.ds.getRepository('RobotActivityLog').save({ ...log, roomId: game.roomId, success: false, error: String(e.message).slice(0, 250) }).catch(() => {});
    }
  }
}
Dependencies(DataSource, EventBus, GameService, RobotDecisionService, SettingsService)(RobotTurnService);
Injectable()(RobotTurnService);

/** Auto-plays for a human whose turn timer expires (seat and hand are kept; the human may continue next turn). */
class RobotTimeoutService {
  constructor(ds, bus, games, decisions, settings) {
    Object.assign(this, { ds, bus, games, decisions, settings });
    this.sched = new TurnScheduler();
    this.stopped = false;
    this.onChange = (p) => this.consider(p).catch(() => {});
    this.bus.on('game.changed', this.onChange);
  }
  async onApplicationBootstrap() {
    const rows = await this.ds.getRepository('Game').find({ where: { status: 'PLAYING' } });
    for (const g of rows) {
      const snap = g.snapshot;
      await this.consider({
        gameId: g.id, version: g.version, status: g.status, players: snap.match.players,
        turnSeat: require('../game/game.service').turnSeatOf(snap.engine), gateUntil: require('../game/game.service').GameService.prototype.gateUntil(snap) || null,
      });
    }
  }
  onModuleDestroy() { this.stopped = true; this.bus.off('game.changed', this.onChange); this.sched.clearAll(); }

  async consider(p) {
    if (this.stopped) return;
    if (p.status !== 'PLAYING' || p.turnSeat === null || p.turnSeat === undefined) { this.sched.clear(p.gameId); return; }
    const player = p.players.find((x) => x.seat === p.turnSeat);
    if (!player || player.isRobot) { this.sched.clear(p.gameId); return; }
    const gs = await this.settings.get('game.settings');
    const secs = p.phase === 'DOUBLING' && p.profile && Number.isFinite(p.profile.doubleTimeoutSeconds) ? p.profile.doubleTimeoutSeconds : gs.turnTimeoutSeconds;
    const ms = secs * 1000 + (p.gateUntil ? Math.max(0, p.gateUntil - Date.now()) : 0);
    this.sched.set(p.gameId, ms, () => this.fire(p.gameId, p.version, p.turnSeat).catch(() => {}));
  }

  async fire(gameId, version, seat) {
    if (this.stopped) return;
    const game = await this.games.load(gameId).catch(() => null);
    if (!game || game.status !== 'PLAYING' || game.version !== version) return;
    const snap = game.snapshot;
    if (Date.now() < this.games.gateUntil(snap)) return;
    const view = this.games.viewFor(game, snap, seat);
    // a double / redouble window that times out is a decline
    const action = snap.engine.phase === 'DOUBLING' ? { type: 'decline' } : this.decisions.decide(view, 'EASY', snap.match.profile);
    if (!action) return;
    const player = snap.match.players[seat];
    try {
      await this.games.applyAction(gameId, { seat }, action, `t:${version}:${seat}`, { source: 'timeout' });
      this.bus.publish('game.timeout', { gameId, roomId: game.roomId, seat, userId: player.userId, action: action.type });
    } catch (e) { /* the move landed concurrently */ }
  }
}
Dependencies(DataSource, EventBus, GameService, RobotDecisionService, SettingsService)(RobotTimeoutService);
Injectable()(RobotTimeoutService);

/** Facade used by rooms to pick robots for empty seats (names/difficulty from settings). */
class RobotService {
  constructor(ds, settings) { this.ds = ds; this.settings = settings; }
  async pick(usedNames = []) {
    const cfg = await this.settings.get('robots.config');
    const profiles = await this.ds.getRepository('RobotProfile').find({ where: { enabled: true } });
    const pool = profiles.filter((p) => !usedNames.includes(p.name));
    if (pool.length) { const p = pool[crypto.randomInt(0, pool.length)]; return { name: p.name, difficulty: p.difficulty, avatar: p.avatar || null }; }
    const names = cfg.names.filter((n) => !usedNames.includes(n));
    return { name: names[crypto.randomInt(0, names.length)] || `Bot ${crypto.randomInt(100, 999)}`, difficulty: cfg.defaultDifficulty, avatar: null };
  }
  async enabled() { return (await this.settings.get('robots.config')).enabled; }
}
Dependencies(DataSource, SettingsService)(RobotService);
Injectable()(RobotService);

class RobotAdminController {
  constructor(settings, ds, audit) { Object.assign(this, { settings, ds, audit }); }
  @Get('config')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  async config() {
    return { config: await this.settings.get('robots.config'), profiles: await this.ds.getRepository('RobotProfile').find({ order: { createdAt: 'ASC' } }) };
  }

  @Get('avatars')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  avatars() { return { avatars: ROBOT_AVATARS }; }

  /** Trimmed 2-24 char name, unique case-insensitively among profiles. */
  async checkName(raw, exceptId) {
    const name = String(raw).trim();
    if (name.length < 2 || name.length > 24) throw badRequest('Name must be 2-24 characters', 'INVALID_NAME');
    const rows = await this.ds.getRepository('RobotProfile').find();
    if (rows.some((r) => r.id !== exceptId && r.name.toLowerCase() === name.toLowerCase())) throw conflict('A robot with this name already exists', 'NAME_TAKEN');
    return name;
  }
  checkAvatar(a) { if (!ROBOT_AVATARS.includes(a)) throw badRequest('Unknown avatar', 'INVALID_AVATAR'); return a; }
  /** Keep robots.config.names equal to the enabled profile names. */
  async syncNames() {
    const rows = await this.ds.getRepository('RobotProfile').find({ where: { enabled: true }, order: { createdAt: 'ASC' } });
    await this.settings.set('robots.config', { names: rows.map((r) => r.name) });
  }

  @Post('profiles')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  @Bind(Req(), Body(v({
    name: { type: 'string', max: 200 },
    avatar: { type: 'string', required: false, max: 60 },
    difficulty: { enum: ['EASY', 'MEDIUM', 'HARD', 'EXPERT'], required: false },
    enabled: { type: 'boolean', required: false },
  })))
  async create(req, body) {
    const repo = this.ds.getRepository('RobotProfile');
    const name = await this.checkName(body.name);
    const used = (await repo.find()).map((r) => r.avatar);
    const avatar = body.avatar ? this.checkAvatar(body.avatar) : ROBOT_AVATARS.find((a) => !used.includes(a)) || ROBOT_AVATARS[0];
    const row = await repo.save({ name, avatar, difficulty: body.difficulty || 'MEDIUM', enabled: body.enabled !== false });
    await this.syncNames();
    await this.audit.admin(req, 'robots.profile.create', 'RobotProfile', row.id, null, row);
    return row;
  }

  @Put('profiles/:id')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  @Bind(Req(), Param('id'), Body(v({
    name: { type: 'string', required: false, max: 200 },
    avatar: { type: 'string', required: false, max: 60 },
    difficulty: { enum: ['EASY', 'MEDIUM', 'HARD', 'EXPERT'], required: false },
    enabled: { type: 'boolean', required: false },
  })))
  async updateProfile(req, id, body) {
    const repo = this.ds.getRepository('RobotProfile');
    const row = await repo.findOne({ where: { id } });
    if (!row) throw notFound('Robot profile not found', 'ROBOT_NOT_FOUND');
    const before = { ...row };
    const patch = {};
    if (body.name !== undefined) patch.name = await this.checkName(body.name, id);
    if (body.avatar !== undefined) patch.avatar = this.checkAvatar(body.avatar);
    if (body.difficulty !== undefined) patch.difficulty = body.difficulty;
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (Object.keys(patch).length) await repo.update({ id }, patch);
    const after = await repo.findOne({ where: { id } });
    await this.syncNames();
    await this.audit.admin(req, 'robots.profile.update', 'RobotProfile', id, before, after);
    return after;
  }

  /** Hard delete only when no room seat or game player ever used the name; otherwise soft-disable. */
  @Delete('profiles/:id')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  @Bind(Req(), Param('id'))
  async remove(req, id) {
    const repo = this.ds.getRepository('RobotProfile');
    const row = await repo.findOne({ where: { id } });
    if (!row) throw notFound('Robot profile not found', 'ROBOT_NOT_FOUND');
    const refs = (await this.ds.getRepository('RoomPlayer').count({ where: { isRobot: true, robotName: row.name } }))
      + (await this.ds.getRepository('GamePlayer').count({ where: { isRobot: true, username: row.name } }));
    let result;
    if (refs > 0) {
      await repo.update({ id }, { enabled: false });
      result = { id, deleted: false, disabled: true, profile: await repo.findOne({ where: { id } }) };
    } else {
      await repo.delete({ id });
      result = { id, deleted: true, disabled: false, profile: null };
    }
    await this.syncNames();
    await this.audit.admin(req, result.deleted ? 'robots.profile.delete' : 'robots.profile.disable', 'RobotProfile', id, row, result.profile);
    return result;
  }
  @Put('config')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  @Bind(Req(), Body(v({
    enabled: { type: 'boolean', required: false },
    waitSeconds: { type: 'int', min: 0, max: 600, required: false },
    thinkMinMs: { type: 'int', min: 0, max: 5000, required: false },
    thinkMaxMs: { type: 'int', min: 0, max: 5000, required: false },
    defaultDifficulty: { enum: ['EASY', 'MEDIUM', 'HARD', 'EXPERT'], required: false },
  })))
  async update(req, body) {
    const before = await this.settings.get('robots.config');
    const after = await this.settings.set('robots.config', body);
    await this.audit.admin(req, 'robots.config.update', 'AppSettings', 'robots.config', before, after);
    return after;
  }
  @Get('activity')
  @Secured({ type: 'admin', perms: ['robots.manage'] })
  @Bind(Query())
  async activity(q) {
    const { page, limit, skip } = paging(q);
    const [items, total] = await this.ds.getRepository('RobotActivityLog').findAndCount({ order: { createdAt: 'DESC' }, skip, take: limit });
    return paged(items, page, limit, total);
  }
}
Dependencies(SettingsService, DataSource, AuditService)(RobotAdminController);
Controller('admin/robots')(RobotAdminController);

class RobotModule {}
Module({
  imports: [GameModule, SettingsModule],
  controllers: [RobotAdminController],
  providers: [RobotBiddingService, RobotTrumpService, RobotCardPlayService, RobotDoublingService, RobotJokerPickService, RobotDecisionService, RobotTurnService, RobotTimeoutService, RobotService],
  exports: [RobotService, RobotDecisionService],
})(RobotModule);

module.exports = {
  RobotModule, RobotService, RobotTurnService, RobotDecisionService, RobotBiddingService, RobotTrumpService, RobotCardPlayService, RobotTimeoutService, RobotJokerPickService,
  thinkDelay, THINK_MAX_MS,
};

