'use strict';
const { Module, Injectable, Dependencies } = require('@nestjs/common');
const { DataSource } = require('typeorm');

const AVATARS = ['avatar-1', 'avatar-2', 'avatar-3', 'avatar-4', 'avatar-5', 'avatar-6'];

/** User profile + aggregate stats (levels, wins). */
@Injectable()
@Dependencies(DataSource)
class ProfilesService {
  constructor(ds) { this.ds = ds; }
  get repo() { return this.ds.getRepository('UserProfile'); }

  async ensure(userId, defaults = {}) {
    let p = await this.repo.findOne({ where: { userId } });
    if (!p) {
      p = await this.repo.save({
        userId,
        displayName: defaults.displayName || null,
        avatar: defaults.avatar || AVATARS[Math.floor(Math.random() * AVATARS.length)],
      });
    }
    return p;
  }

  async update(userId, patch) {
    const p = await this.ensure(userId);
    const next = {};
    if (patch.displayName !== undefined) next.displayName = patch.displayName;
    if (patch.avatar !== undefined) next.avatar = patch.avatar;
    if (patch.country !== undefined) next.country = patch.country;
    await this.repo.update({ id: p.id }, next);
    return this.repo.findOne({ where: { id: p.id } });
  }

  /** Apply a finished match to the stats of each human participant. */
  async recordMatch(userId, { won, points }) {
    const p = await this.ensure(userId);
    const winStreak = won ? p.winStreak + 1 : 0;
    await this.repo.update({ id: p.id }, {
      gamesPlayed: p.gamesPlayed + 1,
      gamesWon: p.gamesWon + (won ? 1 : 0),
      gamesLost: p.gamesLost + (won ? 0 : 1),
      totalPoints: p.totalPoints + (points || 0),
      winStreak,
      bestStreak: Math.max(p.bestStreak, winStreak),
    });
  }

  async stats(userId) {
    const p = await this.ensure(userId);
    const winRate = p.gamesPlayed ? Math.round((p.gamesWon / p.gamesPlayed) * 100) : 0;
    return { gamesPlayed: p.gamesPlayed, gamesWon: p.gamesWon, gamesLost: p.gamesLost, winRate, totalPoints: p.totalPoints, winStreak: p.winStreak, bestStreak: p.bestStreak, level: p.level, xp: p.xp };
  }
}

@Module({ providers: [ProfilesService], exports: [ProfilesService] })
class ProfilesModule {}

module.exports = { ProfilesModule, ProfilesService };
