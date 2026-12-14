'use strict';
const { Module, Injectable, Dependencies, Controller, Get, Bind, Query } = require('@nestjs/common');
const { ApiTags } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured, PresenceService } = require('../../core/core.module');
const { paging } = require('../../common/validate');
const { paged } = require('../../common/http');

@Injectable()
@Dependencies(DataSource)
class LeaderboardService {
  constructor(ds) { this.ds = ds; }
  async top(q) {
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('UserProfile').findAndCount({
      where: {}, relations: ['user'], order: { gamesWon: 'DESC', totalPoints: 'DESC', xp: 'DESC' }, skip, take: limit,
    });
    const items = rows
      .filter((r) => r.user && r.user.status === 'ACTIVE')
      .map((r, i) => ({
        rank: skip + i + 1, userId: r.userId, username: r.user.username, displayName: r.displayName || r.user.username, avatar: r.avatar,
        level: r.level, gamesPlayed: r.gamesPlayed, gamesWon: r.gamesWon,
        winRate: r.gamesPlayed ? Math.round((r.gamesWon / r.gamesPlayed) * 100) : 0, totalPoints: r.totalPoints,
      }));
    return paged(items, page, limit, total);
  }
}

@ApiTags('leaderboard')
@Controller()
@Dependencies(LeaderboardService, PresenceService)
class LeaderboardController {
  constructor(svc, presence) { this.svc = svc; this.presence = presence; }
  @Get('leaderboard')
  @Secured({ type: 'user' })
  @Bind(Query())
  top(q) { return this.svc.top(q); }
  @Get('online-count')
  online() { return { online: this.presence.count() }; }
}

@Module({ controllers: [LeaderboardController], providers: [LeaderboardService] })
class LeaderboardModule {}

module.exports = { LeaderboardModule };
