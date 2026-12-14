'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Bind, Req, Param } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured, EventBus } = require('../../core/core.module');
const { SettingsService } = require('../settings');
const { badRequest, forbidden } = require('../../common/errors');

const BLOCKED = /\b(fuck|shit|bitch|asshole)\b/gi;

@Injectable()
@Dependencies(DataSource, EventBus, SettingsService)
class ChatService {
  constructor(ds, bus, settings) { this.ds = ds; this.bus = bus; this.settings = settings; this.last = new Map(); }

  /** Persist and broadcast a chat message to a room or game channel. Throttled to 1 message/500ms per user. */
  async send(userId, { roomId, gameId, text }) {
    const cfg = await this.settings.get('game.settings');
    if (!cfg.chatEnabled) throw forbidden('Chat is disabled', 'CHAT_DISABLED');
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) throw badRequest('Message is empty', 'EMPTY_MESSAGE');
    if (!roomId && !gameId) throw badRequest('roomId or gameId required', 'VALIDATION_ERROR');
    const now = Date.now();
    if (now - (this.last.get(userId) || 0) < 500) throw new (require('../../common/errors').AppError)('RATE_LIMITED', 'Slow down', 429);
    this.last.set(userId, now);
    let gid = gameId || null;
    let rid = roomId || null;
    if (gid) {
      const gp = await this.ds.getRepository('GamePlayer').findOne({ where: { gameId: gid, userId }, relations: ['game'] });
      if (!gp) throw forbidden('Not a participant', 'NOT_PARTICIPANT');
      rid = gp.game.roomId;
    } else {
      const rp = await this.ds.getRepository('RoomPlayer').findOne({ where: { roomId: rid, userId } });
      if (!rp) throw forbidden('Not in this room', 'NOT_PARTICIPANT');
    }
    const user = await this.ds.getRepository('User').findOne({ where: { id: userId } });
    const flagged = BLOCKED.test(clean);
    const shown = clean.replace(BLOCKED, (m) => '*'.repeat(m.length));
    const row = await this.ds.getRepository('ChatMessage').save({ roomId: rid, gameId: gid, userId, text: shown, flagged, username: user.username });
    const msg = { id: row.id, roomId: rid, gameId: gid, userId, username: user.username, text: shown, createdAt: row.createdAt };
    this.bus.publish('chat.message', { roomId: rid, gameId: gid, message: msg });
    return msg;
  }

  async history(userId, roomId) {
    const rp = await this.ds.getRepository('RoomPlayer').findOne({ where: { roomId, userId } });
    if (!rp) throw forbidden('Not in this room', 'NOT_PARTICIPANT');
    return this.ds.getRepository('ChatMessage').find({ where: { roomId }, order: { createdAt: 'ASC' }, take: 100 });
  }
}

@ApiTags('chat')
@ApiBearerAuth()
@Controller('chat')
@Secured({ type: 'user' })
@Dependencies(ChatService)
class ChatController {
  constructor(svc) { this.svc = svc; }
  @Get('rooms/:id')
  @Bind(Req(), Param('id'))
  history(req, id) { return this.svc.history(req.auth.sub, id); }
}

@Module({ controllers: [ChatController], providers: [ChatService], exports: [ChatService] })
class ChatModule {}

module.exports = { ChatModule, ChatService };
