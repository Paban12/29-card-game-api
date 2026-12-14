'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Patch, Post, Body, Bind, Req, Query, Param } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured } = require('../../core/core.module');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { notFound, badRequest } = require('../../common/errors');
const { ProfilesModule, ProfilesService } = require('../profiles');
const { levelInfo } = require('../rewards/catalog');

const publicUser = (u, profile) => ({
  id: u.id, username: u.username, email: u.email, mobile: u.mobile, status: u.status,
  createdAt: u.createdAt, lastLoginAt: u.lastLoginAt,
  profile: profile ? {
    displayName: profile.displayName || u.username, avatar: profile.avatar, country: profile.country,
    level: profile.level, xp: profile.xp, xpFloor: levelInfo(profile.xp, profile.level).xpFloor, xpNext: levelInfo(profile.xp, profile.level).xpNext, selectedTheme: profile.selectedTheme || 'classic-green',
  } : undefined,
});

@Injectable()
@Dependencies(DataSource, ProfilesService)
class UsersService {
  constructor(ds, profiles) { this.ds = ds; this.profiles = profiles; }
  get repo() { return this.ds.getRepository('User'); }

  async me(userId) {
    const u = await this.repo.findOne({ where: { id: userId } });
    if (!u) throw notFound('User not found');
    const p = await this.profiles.ensure(userId);
    return publicUser(u, p);
  }
  async update(userId, body) {
    await this.profiles.update(userId, body);
    return this.me(userId);
  }
  async history(userId, q) {
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('GamePlayer').findAndCount({
      where: { userId }, order: { createdAt: 'DESC' }, skip, take: limit, relations: ['game'],
    });
    const items = [];
    for (const r of rows) {
      const result = await this.ds.getRepository('GameResult').findOne({ where: { gameId: r.gameId } });
      items.push({
        gameId: r.gameId, seat: r.seat, team: r.team, status: r.game.status, startedAt: r.game.startedAt, endedAt: r.game.endedAt,
        result: result ? { winnerTeam: result.winnerTeam, scoreA: result.scoreA, scoreB: result.scoreB, won: result.winnerTeam === r.team } : null,
      });
    }
    return paged(items, page, limit, total);
  }
  async listFriends(userId) {
    const rows = await this.ds.getRepository('Friendship').find({ where: { userId }, relations: ['friend'] });
    const out = [];
    for (const r of rows) {
      const p = await this.profiles.ensure(r.friendId);
      out.push({ id: r.friend.id, username: r.friend.username, displayName: p.displayName || r.friend.username, avatar: p.avatar, online: r.friend.onlineStatus === 'ONLINE' });
    }
    return out;
  }
  async addFriend(userId, friendId) {
    if (userId === friendId) throw badRequest('Cannot add yourself', 'INVALID_FRIEND');
    const f = await this.repo.findOne({ where: { id: friendId } });
    if (!f) throw notFound('User not found');
    const fr = this.ds.getRepository('Friendship');
    for (const [a, b] of [[userId, friendId], [friendId, userId]]) {
      if (!(await fr.findOne({ where: { userId: a, friendId: b } }))) await fr.save({ userId: a, friendId: b });
    }
    return this.listFriends(userId);
  }
}

@ApiTags('users')
@ApiBearerAuth()
@Controller()
@Secured({ type: 'user' })
@Dependencies(UsersService, ProfilesService)
class UsersController {
  constructor(users, profiles) { this.users = users; this.profiles = profiles; }

  @Get('users/me')
  @Bind(Req())
  me(req) { return this.users.me(req.auth.sub); }

  @Patch('users/me')
  @Bind(Req(), Body(v({
    displayName: { type: 'string', min: 1, max: 60, required: false },
    avatar: { type: 'string', max: 255, required: false },
    country: { type: 'string', max: 60, required: false },
  })))
  update(req, body) { return this.users.update(req.auth.sub, body); }

  @Get('users/me/stats')
  @Bind(Req())
  stats(req) { return this.profiles.stats(req.auth.sub); }

  @Get('users/me/history')
  @Bind(Req(), Query())
  history(req, q) { return this.users.history(req.auth.sub, q); }

  @Get('friends')
  @Bind(Req())
  friends(req) { return this.users.listFriends(req.auth.sub); }

  @Post('friends/:userId')
  @Bind(Req(), Param('userId'))
  addFriend(req, id) { return this.users.addFriend(req.auth.sub, id); }
}

@Module({ imports: [ProfilesModule], controllers: [UsersController], providers: [UsersService], exports: [UsersService] })
class UsersModule {}

module.exports = { UsersModule, UsersService, publicUser };
