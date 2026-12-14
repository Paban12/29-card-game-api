'use strict';
const crypto = require('crypto');
const { Module, Injectable, Dependencies, Controller, Get, Post, Bind, Req, Param, Body, Query, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource, In } = require('typeorm');
const { EventBus, Secured } = require('../../core/core.module');
const { SettingsService, SettingsModule } = require('../settings');
const { GameModule, GameService } = require('../game');
const { RobotModule, RobotService } = require('../robot');
const { ProfilesModule, ProfilesService } = require('../profiles');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { badRequest, notFound, forbidden, conflict } = require('../../common/errors');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const teamOf = (seat) => (seat % 2 === 0 ? 'A' : 'B');

@Injectable()
@Dependencies(DataSource, EventBus, SettingsService, GameService, RobotService, ProfilesService)
class RoomsService {
  constructor(ds, bus, settings, games, robots, profiles) {
    Object.assign(this, { ds, bus, settings, games, robots, profiles });
    this.timers = new Map();
    this.stopped = false;
  }
  get rooms() { return this.ds.getRepository('GameRoom'); }
  get seatsRepo() { return this.ds.getRepository('RoomPlayer'); }

  async onApplicationBootstrap() {
    const waiting = await this.rooms.find({ where: { status: 'WAITING' } });
    for (const r of waiting) if (r.waitingDeadline && r.robotsAllowed) this.scheduleFill(r.id, new Date(r.waitingDeadline));
  }
  onModuleDestroy() { this.stopped = true; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }

  // ------------------------------------------------------------ serialization
  async toJson(room) {
    const rows = await this.seatsRepo.find({ where: { roomId: room.id, status: 'ACTIVE' }, relations: ['user'] });
    const profiles = rows.some((r) => r.userId)
      ? await this.ds.getRepository('UserProfile').find({ where: { userId: In(rows.filter((r) => r.userId).map((r) => r.userId)) } })
      : [];
    const seats = [0, 1, 2, 3].map((seat) => {
      const r = rows.find((x) => x.seat === seat);
      const prof = r && r.userId ? profiles.find((p) => p.userId === r.userId) : null;
      return {
        seat, team: teamOf(seat), userId: r ? r.userId : null,
        username: r ? (r.isRobot ? r.robotName : (prof && prof.displayName) || r.user.username) : null,
        avatar: r && r.isRobot ? r.robotAvatar || null : prof ? prof.avatar : null, level: prof ? prof.level || 1 : 1, isRobot: r ? r.isRobot : false, robotDifficulty: r ? r.robotDifficulty : null,
        ready: r ? r.ready : false, connected: r ? r.connected : false,
      };
    });
    return {
      id: room.id, code: room.isPrivate ? room.code : room.code, name: room.name, isPrivate: room.isPrivate, status: room.status, hostId: room.hostId,
      robotsAllowed: room.robotsAllowed, mode: room.mode, variant: (room.settings && room.settings.variant) || 'STANDARD', waitingDeadline: room.waitingDeadline, gameId: room.gameId || null, seats,
    };
  }
  async load(id) {
    const room = await this.rooms.findOne({ where: { id } });
    if (!room) throw notFound('Room not found', 'ROOM_NOT_FOUND');
    return room;
  }
  emit(room, events, extra = {}) {
    this.bus.publish('room.changed', { roomId: room.id, room, events, ...extra });
  }
  async broadcast(roomId, events, extra = {}) {
    const room = await this.load(roomId);
    const json = await this.toJson(room);
    this.emit(room, events.map((e) => ({ name: e.name, payload: { ...(e.payload || {}), room: json } })), extra);
    this.bus.publish('room.status', { roomId, room: json });
    return json;
  }

  // ------------------------------------------------------------ queries
  async list(q, userId) {
    const { page, limit, skip } = paging(q);
    const qb = this.rooms.createQueryBuilder('r');
    if (q.status) qb.andWhere('r.status = :s', { s: q.status });
    if (q.isPrivate === 'true' || q.isPrivate === true) {
      // private rooms are only visible to their members
      qb.andWhere('r.isPrivate = :p AND r.id IN (SELECT rp."roomId" FROM room_players rp WHERE rp."userId" = :u)', { p: true, u: userId });
    } else {
      qb.andWhere('r.isPrivate = :p', { p: false });
    }
    qb.orderBy('r.createdAt', 'DESC').skip(skip).take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return paged(await Promise.all(rows.map((r) => this.toJson(r))), page, limit, total);
  }
  async get(id, userId) {
    const room = await this.load(id);
    if (room.isPrivate) {
      const member = await this.seatsRepo.findOne({ where: { roomId: id, userId, status: 'ACTIVE' } });
      if (!member) throw forbidden('Private room', 'PRIVATE_ROOM');
    }
    return this.toJson(room);
  }
  async players(id, userId) { return (await this.get(id, userId)).seats.filter((s) => s.userId || s.isRobot); }

  // ------------------------------------------------------------ mutations
  async activeMembership(userId) {
    const rows = await this.seatsRepo.find({ where: { userId, status: 'ACTIVE' }, relations: ['room'] });
    return rows.find((r) => r.room.status === 'WAITING' || r.room.status === 'PLAYING' || r.room.status === 'STARTING') || null;
  }
  async uniqueCode() {
    for (let i = 0; i < 20; i++) {
      let code = '';
      for (let k = 0; k < 6; k++) code += CODE_CHARS[crypto.randomInt(0, CODE_CHARS.length)];
      if (!(await this.rooms.findOne({ where: { code } }))) return code;
    }
    throw conflict('Could not allocate room code', 'CODE_ALLOCATION');
  }

  async create(userId, dto) {
    const existing = await this.activeMembership(userId);
    if (existing) throw conflict('You are already in an active room', 'ALREADY_IN_ROOM');
    const robotCfg = await this.settings.get('robots.config');
    const robotsAllowed = dto.robotsAllowed !== false && robotCfg.enabled;
    const mode = dto.mode || 'NORMAL';
    let variant = dto.variant || null;
    if (variant) {
      const gs = await this.settings.get('game.settings');
      if (!gs.allowRoomVariants && variant !== 'STANDARD') throw forbidden('Room variants are not enabled by the admin', 'VARIANT_NOT_ALLOWED');
      if (!gs.allowRoomVariants) variant = null;
    }
    const room = await this.rooms.save({
      settings: variant ? { variant } : null,
      code: await this.uniqueCode(), name: dto.name, isPrivate: !!dto.isPrivate, robotsAllowed, mode, status: 'WAITING', hostId: userId,
      waitingDeadline: robotsAllowed && mode !== 'QUICK' ? new Date(Date.now() + robotCfg.waitSeconds * 1000) : null,
    });
    await this.seatsRepo.save({ roomId: room.id, seat: 0, userId, ready: false, connected: true, joinedAt: new Date() });
    let json = await this.broadcast(room.id, [{ name: 'roomCreated' }], { join: [userId] });
    if (robotsAllowed && mode === 'QUICK') {
      await this.fillAndStart(room.id, 'quick');
      json = await this.toJson(await this.load(room.id));
    } else if (room.waitingDeadline) {
      this.scheduleFill(room.id, new Date(room.waitingDeadline));
    }
    return json;
  }

  async join(roomId, userId, code) {
    return this.withLock(roomId, async () => {
      const room = await this.load(roomId);
      const mine = await this.seatsRepo.findOne({ where: { roomId, userId, status: 'ACTIVE' } });
      if (mine) return this.toJson(room); // idempotent re-join
      if (room.isPrivate && room.code !== (code || '').toUpperCase()) throw forbidden('Private room: use the room code', 'PRIVATE_ROOM');
      if (room.status !== 'WAITING') throw conflict('Room is not accepting players', 'ROOM_NOT_WAITING');
      const other = await this.activeMembership(userId);
      if (other) throw conflict('You are already in an active room', 'ALREADY_IN_ROOM');
      const taken = (await this.seatsRepo.find({ where: { roomId, status: 'ACTIVE' } })).map((s) => s.seat);
      const seat = [0, 1, 2, 3].find((s) => !taken.includes(s));
      if (seat === undefined) throw conflict('Room is full', 'ROOM_FULL');
      await this.seatsRepo.save({ roomId, seat, userId, ready: false, connected: true, joinedAt: new Date() });
      const user = await this.ds.getRepository('User').findOne({ where: { id: userId } });
      const events = [{ name: 'playerJoined', payload: { userId, username: user.username, seat } }, { name: 'roomUpdated' }];
      if (taken.length + 1 === 4) events.push({ name: 'roomFull' });
      return this.broadcast(roomId, events, { join: [userId] });
    });
  }

  async joinByCode(code, userId) {
    const room = await this.rooms.findOne({ where: { code: String(code).toUpperCase() } });
    if (!room) throw notFound('Room not found', 'ROOM_NOT_FOUND');
    return this.join(room.id, userId, room.code);
  }

  async leave(roomId, userId) {
    return this.withLock(roomId, async () => {
      const room = await this.load(roomId);
      const mine = await this.seatsRepo.findOne({ where: { roomId, userId, status: 'ACTIVE' } });
      if (!mine) throw badRequest('You are not in this room', 'NOT_IN_ROOM');
      if (room.status === 'PLAYING' && room.gameId) {
        // explicit leave of a live game: penalty, a robot takes the seat (or the game is abandoned)
        return this.games.leaveTable(room.gameId, userId);
      }
      if (room.status !== 'WAITING') throw conflict('Room is closed', 'ROOM_CLOSED');
      await this.seatsRepo.delete({ id: mine.id });
      const rest = await this.seatsRepo.find({ where: { roomId, status: 'ACTIVE' }, order: { seat: 'ASC' } });
      const humans = rest.filter((r) => !r.isRobot);
      if (humans.length === 0) {
        await this.rooms.update({ id: roomId }, { status: 'CANCELLED' });
        this.clearTimer(roomId);
      } else if (room.hostId === userId) {
        await this.rooms.update({ id: roomId }, { hostId: humans[0].userId });
      }
      return this.broadcast(roomId, [{ name: 'playerLeft', payload: { userId, seat: mine.seat } }, { name: 'roomUpdated' }], { leave: [userId] });
    });
  }

  async ready(roomId, userId, ready) {
    const out = await this.withLock(roomId, async () => {
      const room = await this.load(roomId);
      if (room.status !== 'WAITING') throw conflict('Room is not waiting', 'ROOM_NOT_WAITING');
      const mine = await this.seatsRepo.findOne({ where: { roomId, userId, status: 'ACTIVE' } });
      if (!mine) throw badRequest('You are not in this room', 'NOT_IN_ROOM');
      await this.seatsRepo.update({ id: mine.id }, { ready: !!ready });
      return this.broadcast(roomId, [{ name: 'roomUpdated' }]);
    });
    const full = out.seats.every((s) => s.userId || s.isRobot);
    if (full && out.seats.filter((s) => !s.isRobot).every((s) => s.ready)) return this.startRoom(roomId);
    return out;
  }

  async start(roomId, userId) {
    const room = await this.load(roomId);
    if (room.hostId !== userId) throw forbidden('Only the host can start the game', 'NOT_HOST');
    return this.startRoom(roomId);
  }

  async startRoom(roomId) {
    return this.withLock(roomId, async () => {
      const room = await this.load(roomId);
      if (room.status !== 'WAITING') throw conflict('Room already started', 'ROOM_NOT_WAITING');
      const rows = await this.seatsRepo.find({ where: { roomId, status: 'ACTIVE' } });
      if (rows.length < 4) {
        if (!room.robotsAllowed) throw badRequest('Need 4 players (robots are disabled for this room)', 'NOT_ENOUGH_PLAYERS');
        await this.fillRobotsUnlocked(room);
      }
      return this.launch(room);
    });
  }

  async launch(room) {
    this.clearTimer(room.id);
    await this.rooms.update({ id: room.id }, { status: 'STARTING' });
    await this.broadcast(room.id, [{ name: 'gameStarting' }]);
    await this.games.startFromRoom(room.id);
    return this.broadcast(room.id, [{ name: 'roomUpdated' }]);
  }

  async fillRobotsUnlocked(room) {
    const rows = await this.seatsRepo.find({ where: { roomId: room.id, status: 'ACTIVE' } });
    const used = rows.map((r) => r.robotName).filter(Boolean);
    const events = [];
    for (const seat of [0, 1, 2, 3]) {
      if (rows.find((r) => r.seat === seat)) continue;
      const bot = await this.robots.pick(used);
      used.push(bot.name);
      await this.seatsRepo.save({ roomId: room.id, seat, userId: null, isRobot: true, robotName: bot.name, robotAvatar: bot.avatar || null, robotDifficulty: bot.difficulty, ready: true, connected: true, joinedAt: new Date() });
      events.push({ name: 'robotJoined', payload: { seat, username: bot.name, avatar: bot.avatar || null, difficulty: bot.difficulty } });
    }
    events.push({ name: 'roomFull' });
    await this.broadcast(room.id, events);
    this.bus.publish('robot.status', { roomId: room.id, filled: events.length - 1 });
  }

  async fillAndStart(roomId, reason) {
    return this.withLock(roomId, async () => {
      const room = await this.load(roomId);
      if (room.status !== 'WAITING' || !room.robotsAllowed) return null;
      const humans = await this.seatsRepo.count({ where: { roomId, status: 'ACTIVE', isRobot: false } });
      if (humans === 0) return null;
      await this.fillRobotsUnlocked(room);
      return this.launch(room);
    });
  }

  // ------------------------------------------------------------ robot fill timer
  scheduleFill(roomId, deadline) {
    this.clearTimer(roomId);
    if (this.stopped) return;
    const t = setTimeout(() => {
      this.timers.delete(roomId);
      this.fillAndStart(roomId, 'timeout').catch(() => {});
    }, Math.max(0, deadline.getTime() - Date.now()));
    this.timers.set(roomId, t);
  }
  clearTimer(roomId) { const t = this.timers.get(roomId); if (t) { clearTimeout(t); this.timers.delete(roomId); } }

  // ------------------------------------------------------------ presence
  async setConnected(userId, connected) {
    const m = await this.activeMembership(userId);
    if (!m) return null;
    await this.seatsRepo.update({ id: m.id }, { connected });
    if (m.room.status === 'PLAYING' && m.room.gameId) await this.games.setConnected(m.room.gameId, userId, connected);
    await this.broadcast(m.roomId, [{ name: 'roomUpdated' }]);
    return m;
  }

  // ------------------------------------------------------------ locking
  withLock(roomId, fn) { return this.games.lock(`rooms:${roomId}`, fn); }
}

const strRoom = {
  name: { min: 2, max: 80 },
  isPrivate: { type: 'boolean', required: false, default: false },
  robotsAllowed: { type: 'boolean', required: false, default: true },
  mode: { enum: ['NORMAL', 'QUICK'], required: false, default: 'NORMAL' },
  variant: { enum: ['STANDARD', 'SEVENTH_CARD', 'JOKER'], required: false },
};

@ApiTags('rooms')
@ApiBearerAuth()
@Controller('rooms')
@Secured({ type: 'user' })
@Dependencies(RoomsService)
class RoomsController {
  constructor(rooms) { this.rooms = rooms; }

  @Post()
  @Bind(Req(), Body(v(strRoom)))
  create(req, b) { return this.rooms.create(req.auth.sub, b); }

  @Get()
  @Bind(Req(), Query())
  list(req, q) { return this.rooms.list(q, req.auth.sub); }

  @Post('join-by-code') @HttpCode(200)
  @Bind(Req(), Body(v({ code: { min: 4, max: 10 } })))
  byCode(req, b) { return this.rooms.joinByCode(b.code, req.auth.sub); }

  @Get(':id')
  @Bind(Req(), Param('id'))
  get(req, id) { return this.rooms.get(id, req.auth.sub); }

  @Post(':id/join') @HttpCode(200)
  @Bind(Req(), Param('id'), Body())
  join(req, id, b) { return this.rooms.join(id, req.auth.sub, b && b.code); }

  @Post(':id/leave') @HttpCode(200)
  @Bind(Req(), Param('id'))
  leave(req, id) { return this.rooms.leave(id, req.auth.sub); }

  @Post(':id/ready') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ ready: { type: 'boolean' } })))
  ready(req, id, b) { return this.rooms.ready(id, req.auth.sub, b.ready); }

  @Post(':id/start') @HttpCode(200)
  @Bind(Req(), Param('id'))
  start(req, id) { return this.rooms.start(id, req.auth.sub); }

  @Get(':id/players')
  @Bind(Req(), Param('id'))
  players(req, id) { return this.rooms.players(id, req.auth.sub); }
}

@Module({
  imports: [GameModule, RobotModule, SettingsModule, ProfilesModule],
  controllers: [RoomsController],
  providers: [RoomsService],
  exports: [RoomsService],
})
class RoomsModule {}

module.exports = { RoomsModule, RoomsService };
