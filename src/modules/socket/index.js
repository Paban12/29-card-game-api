'use strict';
const { Module, Injectable, Dependencies, Logger } = require('@nestjs/common');
const { WebSocketGateway } = require('@nestjs/websockets');
const { DataSource } = require('typeorm');
const { env } = require('../../config/env');
const { EventBus, TokenService, PresenceService } = require('../../core/core.module');
const { GameModule, GameService } = require('../game');
const { TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService } = require('../game/rule-services');
const { RoomsModule, RoomsService } = require('../rooms');
const { ChatModule, ChatService } = require('../chat');
const { MaintenanceService } = require('../maintenance');

/** Map engine event types to the public socket event names from CONTRACT.md. */
const EVENT_NAMES = { trumpSuitPrivate: 'trumpSelected', redeal: 'redealt' };
const SKIP = new Set(['gameCompleted', 'matchCompleted']);
/** Additional (namespaced) names emitted ALONGSIDE the legacy event, to the same audience. */
const ALIASES = {
  trumpSelected: ['trump:selected'],
  trumpSuitPrivate: ['trump:selected'],
  seventhCardSlots: ['seventh-card:slots'],
  seventhCardSelected: ['seventh-card:selected'],
  seventhCardPrivate: ['seventh-card:selected'],
  seventhCardRevealed: ['seventh-card:revealed'],
  jokerSelected: ['joker:selected'],
  jokerPrivate: ['joker:selected'],
  jokerPlayed: ['joker:played'],
  trickCompleted: ['trick:winner'],
  roundCompleted: ['round:completed'],
  pairDeclared: ['pair:declared'],
};
const needGame = (p) => {
  if (!p || typeof p.gameId !== 'string' || p.gameId.length < 8 || p.gameId.length > 64) {
    const e = new Error('gameId is required'); e.code = 'INVALID_GAME_ID'; throw e;
  }
  return p.gameId;
};

function errorPayload(e) {
  const body = e && typeof e.getResponse === 'function' ? e.getResponse() : null;
  return {
    success: false,
    message: (body && body.message) || (e && e.message) || 'Error',
    code: (body && body.code) || (e && e.code) || 'ERROR',
    ...(body && body.errors ? { errors: body.errors } : {}),
  };
}

/**
 * JWT-authenticated Socket.IO gateway. Rooms: room:<id>, game:<id>, user:<id>, admin.
 * Game state is always pushed per user (`gameState`) so private cards never go to a shared channel.
 */
@WebSocketGateway({ cors: { origin: true, credentials: true }, pingInterval: 10000, pingTimeout: 15000 })
@Dependencies(TokenService, PresenceService, EventBus, GameService, RoomsService, ChatService, DataSource, TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService, MaintenanceService)
class GameGateway {
  constructor(tokens, presence, bus, games, rooms, chat, ds, trumpSel, seventh, jokerSel, jokerRules, maintenance) {
    Object.assign(this, { tokens, presence, bus, games, rooms, chat, ds, trumpSel, seventh, jokerSel, jokerRules, maintenance });
    this.log = new Logger('Socket');
    this.server = null;
    this.handlers = [];
    this.subscribe();
  }

  afterInit(server) {
    this.server = server;
    const url = env().redisUrl;
    if (url) {
      const Redis = require('ioredis');
      const { createAdapter } = require('@socket.io/redis-adapter');
      this.pub = new Redis(url, { maxRetriesPerRequest: 2 });
      this.sub = this.pub.duplicate();
      this.pub.on('error', () => {}); this.sub.on('error', () => {});
      server.adapter(createAdapter(this.pub, this.sub));
      this.log.log('Redis adapter enabled');
    }
  }

  onModuleDestroy() {
    for (const [evt, fn] of this.handlers) this.bus.off(evt, fn);
    this.handlers = [];
    if (this.pub) { this.pub.disconnect(); this.sub.disconnect(); }
  }

  // ------------------------------------------------------------ bus -> sockets
  sub_(evt, fn) {
    const wrapped = (p) => { try { const r = fn(p); if (r && r.catch) r.catch((e) => this.log.warn(String(e && e.message))); } catch (e) { this.log.warn(String(e && e.message)); } };
    this.bus.on(evt, wrapped);
    this.handlers.push([evt, wrapped]);
  }
  to(room, event, payload) { if (this.server) this.server.to(room).emit(event, payload); }

  subscribe() {
    this.sub_('room.changed', (p) => {
      if (!this.server) return;
      for (const uid of p.join || []) this.server.in(`user:${uid}`).socketsJoin(`room:${p.roomId}`);
      for (const e of p.events) this.to(`room:${p.roomId}`, e.name, e.payload || { room: p.room });
      for (const uid of p.leave || []) this.server.in(`user:${uid}`).socketsLeave(`room:${p.roomId}`);
      // keep players of a finished room able to read the result, but drop leavers from the game channel
    });
    this.sub_('game.started', (p) => {
      if (!this.server) return;
      this.server.in(`room:${p.roomId}`).socketsJoin(`game:${p.gameId}`);
      this.to(`room:${p.roomId}`, 'gameStarted', { gameId: p.gameId, roomId: p.roomId });
    });
    this.sub_('game.changed', (p) => this.onGameChanged(p));
    this.sub_('game.left', (p) => { if (this.server) this.server.in(`user:${p.userId}`).socketsLeave(`game:${p.gameId}`); });
    this.sub_('game.timeout', (p) => this.to(`game:${p.gameId}`, 'playerTimeout', { gameId: p.gameId, seat: p.seat }));
    this.sub_('chat.message', (p) => this.to(p.roomId ? `room:${p.roomId}` : `game:${p.gameId}`, 'receiveMessage', p.message));
    this.sub_('user.emit', (p) => this.to(`user:${p.userId}`, p.event, p.payload));
    this.sub_('notification', (p) => this.to(`user:${p.userId}`, 'notification', p.notification));
    this.sub_('maintenance.changed', (p) => this.onMaintenance(p));
    this.sub_('admin.emit', (p) => this.to('admin', p.event, p.payload));
    this.sub_('room.status', (p) => this.to('admin', 'roomStatusUpdated', p));
    this.sub_('robot.status', (p) => this.to('admin', 'robotStatusUpdated', p));
    this.sub_('robot.activity', (p) => this.to('admin', 'robotStatusUpdated', p));
  }

  /** Tell every connected player (not admins, not allow-listed users) that maintenance started or ended. Running matches go on. */
  async onMaintenance(p) {
    if (!this.server) return;
    const event = p.active ? 'maintenance:started' : 'maintenance:ended';
    const st = p.active ? await this.maintenance.status() : null;
    for (const s of this.server.sockets.sockets.values()) {
      const a = s.data && s.data.auth;
      if (!a || a.type !== 'user') continue;
      if (st && (await this.maintenance.isAllowedUser(a.sub, st))) continue;
      s.emit(event, { message: p.message, endsAt: p.endsAt, serverTime: p.serverTime });
    }
  }

  onGameChanged(p) {
    if (!this.server) return;
    const byseat = new Map(p.players.map((x) => [x.seat, x]));
    for (const ev of p.events) {
      if (SKIP.has(ev.type)) continue;
      const { visibleTo, ...data } = ev;
      if (ev.type === 'turnChanged') data.turnDeadline = p.turnDeadline ? new Date(p.turnDeadline).toISOString() : null;
      if (ev.type === 'trickCompleted') { data.trickPauseUntil = p.trickPauseUntil ? new Date(p.trickPauseUntil).toISOString() : null; data.trickPauseMs = p.trickPauseUntil ? Math.max(0, p.trickPauseUntil - Date.now()) : 0; }
      if (ev.type === 'seventhCardSlots') data.deadline = p.turnDeadline ? new Date(p.turnDeadline).toISOString() : null;
      const name = EVENT_NAMES[ev.type] || ev.type;
      const names = [name, ...(ALIASES[ev.type] || [])];
      if (visibleTo === 'all') names.forEach((n) => this.to(`game:${p.gameId}`, n, { gameId: p.gameId, ...data }));
      else if (Number.isInteger(visibleTo)) {
        const pl = byseat.get(visibleTo);
        if (pl && pl.userId && !pl.isRobot) names.forEach((n) => this.to(`user:${pl.userId}`, n, { gameId: p.gameId, ...data }));
      }
    }
    const st = p.publicState || {};
    if (st.rules && (p.started || p.roundStarted)) this.to(`game:${p.gameId}`, 'game:rules:updated', { gameId: p.gameId, rules: st.rules });
    if (st.rules && st.rules.jokerMode && !p.presence) this.to(`game:${p.gameId}`, 'joker:status', { gameId: p.gameId, ...st.jokerStatus });
    if (p.finished) {
      const r = p.resultSummary;
      this.to(`game:${p.gameId}`, 'gameCompleted', {
        gameId: p.gameId, winnerTeam: r.winnerTeam, draw: r.draw, matchScore: r.matchScore, rounds: r.rounds, result: r,
      });
    }
    // per-user private state (own cards only)
    for (const [userId, view] of Object.entries(p.views || {})) this.to(`user:${userId}`, 'gameState', view);
    // admin: public state only, never hands
    this.to('admin', 'activeGameUpdated', { gameId: p.gameId, roomId: p.roomId, status: p.status, phase: p.phase, state: p.publicState });
    if (p.finished || p.started) this.to('admin', 'dashboardUpdated', { reason: p.finished ? 'gameCompleted' : 'gameStarted', gameId: p.gameId });
  }

  // ------------------------------------------------------------ connection handling
  handleConnection(client) {
    const hs = client.handshake || {};
    const token = (hs.auth && hs.auth.token) || (hs.headers && hs.headers.authorization && hs.headers.authorization.replace(/^Bearer /, '')) || null;
    client.data.authPromise = token ? this.authenticate(client, token) : Promise.resolve(null);
    this.register(client);
  }

  async authenticate(client, token) {
    try {
      const claims = this.tokens.verifyAccess(token);
      const gate = await this.maintenance.mayConnect(claims);
      if (!gate.ok) {
        client.emit('maintenance:started', { message: gate.status.message, endsAt: gate.status.endsAt, serverTime: new Date().toISOString() });
        client.emit('authenticationFailed', { message: gate.status.message, code: 'MAINTENANCE', endsAt: gate.status.endsAt });
        return null;
      }
      if (claims.type === 'user') {
        const user = await this.ds.getRepository('User').findOne({ where: { id: claims.sub } });
        if (!user || user.status !== 'ACTIVE') throw new Error('Account not active');
      }
      client.data.auth = claims;
      client.join(`user:${claims.sub}`);
      if (claims.type === 'admin') client.join('admin');
      else {
        this.presence.add(claims.sub, client.id);
        this.to('admin', 'onlinePlayersUpdated', { count: this.presence.count() });
      }
      client.emit('authenticated', { userId: claims.sub, type: claims.type });
      if (claims.type === 'user') await this.resume(client, claims.sub);
      return claims;
    } catch (e) {
      client.emit('authenticationFailed', { message: 'Invalid or expired token' });
      return null;
    }
  }

  async resume(client, userId) {
    const m = await this.rooms.activeMembership(userId);
    if (!m) return;
    client.join(`room:${m.roomId}`);
    if (m.room.gameId) client.join(`game:${m.room.gameId}`);
    await this.rooms.setConnected(userId, true);
    if (m.room.gameId && m.room.status === 'PLAYING') {
      const state = await this.games.stateFor(m.room.gameId, userId);
      client.emit('reconnectState', state);
    } else {
      client.emit('reconnectState', { roomId: m.roomId, gameId: null });
    }
  }

  async handleDisconnect(client) {
    const auth = client.data && client.data.auth;
    if (!auth || auth.type !== 'user') return;
    this.presence.remove(auth.sub, client.id);
    this.to('admin', 'onlinePlayersUpdated', { count: this.presence.count() });
    const grace = parseInt(process.env.DISCONNECT_GRACE_MS || '1000', 10);
    setTimeout(async () => {
      try {
        const remaining = this.server ? await this.server.in(`user:${auth.sub}`).fetchSockets() : [];
        if (remaining.length === 0) await this.rooms.setConnected(auth.sub, false);
      } catch (e) { /* app shutting down */ }
    }, grace).unref();
  }

  // ------------------------------------------------------------ client -> server
  register(client) {
    const on = (event, fn, { admin = false } = {}) => {
      client.on(event, async (payload, ack) => {
        if (typeof payload === 'function') { ack = payload; payload = {}; }
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          await client.data.authPromise;
          if (!client.data.auth) return reply({ success: false, message: 'Not authenticated', code: 'UNAUTHENTICATED' });
          if (!admin && client.data.auth.type !== 'user') return reply({ success: false, message: 'User token required', code: 'FORBIDDEN' });
          const data = await fn(client.data.auth.sub, payload || {}, client);
          reply({ success: true, data: data === undefined ? null : data });
        } catch (e) {
          reply(errorPayload(e));
        }
      });
    };
    client.on('authenticate', async (payload, ack) => {
      if (typeof payload === 'function') { ack = payload; payload = {}; }
      client.data.authPromise = this.authenticate(client, payload && payload.token);
      const claims = await client.data.authPromise;
      if (typeof ack === 'function') ack(claims ? { success: true, data: { userId: claims.sub } } : { success: false, message: 'Invalid or expired token', code: 'UNAUTHENTICATED' });
    });
    on('heartbeat', async () => ({ ts: Date.now() }), { admin: true });
    const newPlay = (fn) => async (uid, p, c) => { await this.maintenance.assertCanStartNew(uid); return fn(uid, p, c); };
    on('createRoom', newPlay((uid, p) => this.rooms.create(uid, {
      name: p.name || 'Table', isPrivate: !!p.isPrivate, robotsAllowed: p.robotsAllowed !== false, mode: p.mode === 'QUICK' ? 'QUICK' : 'NORMAL', variant: p.variant,
    })));
    on('joinRoom', newPlay((uid, p) => (p.code ? this.rooms.joinByCode(p.code, uid) : this.rooms.join(p.roomId, uid, p.code))));
    on('leaveRoom', (uid, p) => this.rooms.leave(p.roomId, uid));
    on('leaveTable', async (uid, p) => {
      if (p.gameId) return this.games.leaveTable(p.gameId, uid);
      if (p.roomId) return this.rooms.leave(p.roomId, uid);
      throw new Error('gameId or roomId is required');
    });
    on('playerReady', (uid, p) => this.rooms.ready(p.roomId, uid, p.ready !== false));
    on('startGame', newPlay((uid, p) => this.rooms.start(p.roomId, uid)));
    on('placeBid', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'bid', amount: Number(p.amount) }, p.actionId));
    on('passBid', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'pass' }, p.actionId));
    on('selectTrump', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'trump', suit: p.suit }, p.actionId));
    // namespaced variant events (the legacy names above keep working)
    on('trump:select', (uid, p) => this.trumpSel.select(needGame(p), uid, { suit: p.suit, mode: p.mode, actionId: p.actionId }));
    on('seventh-card:select', (uid, p) => this.seventh.select(needGame(p), uid, p.actionId, p.slot === undefined || p.slot === null ? undefined : Number(p.slot)));
    on('joker:pick', (uid, p) => this.jokerSel.pick(needGame(p), uid, Number.isInteger(p.slot) ? p.slot : Number(p.slot), p.actionId));
    on('joker:play', (uid, p) => this.games.applyAction(needGame(p), { userId: uid }, { type: 'play', card: p.card }, p.actionId));
    on('game:rules:request', async (uid, p, c) => {
      const gameId = needGame(p);
      await this.games.stateFor(gameId, uid); // participants only
      const rules = await this.jokerRules.rules(gameId);
      c.emit('game:rules:updated', { gameId, rules });
      return rules;
    });
    on('doubleGame', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'double' }, p.actionId));
    on('redoubleGame', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'redouble' }, p.actionId));
    on('declineDouble', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'decline' }, p.actionId));
    on('pair:declare', (uid, p) => this.games.declarePair(needGame(p), uid, p.actionId));
    on('revealTrump', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'reveal' }, p.actionId));
    on('playCard', (uid, p) => this.games.applyAction(p.gameId, { userId: uid }, { type: 'play', card: p.card }, p.actionId));
    on('sendMessage', (uid, p) => this.chat.send(uid, { roomId: p.roomId, gameId: p.gameId, text: p.text }));
    on('requestState', async (uid, p, c) => {
      const state = await this.games.stateFor(p.gameId, uid);
      c.emit('gameState', state);
      return state;
    });
  }
}
Injectable()(GameGateway);

@Module({ imports: [GameModule, RoomsModule, ChatModule], providers: [GameGateway], exports: [GameGateway] })
class SocketModule {}

module.exports = { SocketModule, GameGateway };
