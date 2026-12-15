'use strict';
const { Module, Injectable, Dependencies, Global } = require('@nestjs/common');
const { DataSource } = require('typeorm');
const { env } = require('../../config/env');
const { resolveProfile } = require('../../game-engine');
const { badRequest } = require('../../common/errors');

const defaults = () => {
  const c = env();
  return {
    'robots.config': {
      enabled: true,
      waitSeconds: c.robotWaitSeconds,
      thinkMinMs: c.robotThinkMinMs,
      thinkMaxMs: c.robotThinkMaxMs,
      defaultDifficulty: 'MEDIUM',
      difficulties: ['EASY', 'MEDIUM', 'HARD', 'EXPERT'],
      names: ['Bot Arjun', 'Bot Meera', 'Bot Ravi', 'Bot Sana', 'Bot Dev', 'Bot Isha', 'Bot Kabir', 'Bot Anya'],
    },
    'game.settings': {
      turnTimeoutSeconds: c.turnTimeoutSeconds,
      doubleTimeoutSeconds: c.doubleTimeoutSeconds,
      roundDelayMs: c.roundDelayMs,
      trickPauseMs: c.trickPauseMs, // trick-win message stays centre-table this long before play continues
      eventDelayMs: c.eventDelayMs, // pause after round/match result, trump reveal, pair, double and bid-won announcements (0..15000)
      winTarget: c.winTarget, // a team wins at net +winTarget or when the other team reaches -winTarget (3..12); read when a match starts
      maxRounds: c.maxRounds, // safety cap, after this many rounds the higher score wins (6..200); read when a match starts
      reconnectWindowSeconds: c.reconnectWindowSeconds,
      chatEnabled: true,
      allowRoomVariants: false, // when true, players may pick a variant preset (STANDARD | SEVENTH_CARD | JOKER) per room
    },
    'rewards.settings': {
      signupBonus: 500, winCoins: 50, roundWinCoins: 10, timezone: 'Asia/Kolkata',
      dailyRewards: [50, 75, 100, 125, 150, 200, 300], levelUpCoinsPerLevel: 50,
      xp: { gamePlayed: 20, gameWon: 30, roundWon: 5, contractMade: 10 },
    },
    'general.settings': {
      maintenanceMode: false, maintenanceMessage: '', maintenanceEndsAt: null, maintenanceAllowList: [], // enforced by modules/maintenance
      registrationOpen: true, appName: '29 Card Game',
    },
  };
};

/** Key/value application settings persisted in app_settings, with a short in-memory cache. */
@Global()
@Injectable()
@Dependencies(DataSource)
class SettingsService {
  constructor(ds) { this.ds = ds; this.cache = new Map(); }
  get repo() { return this.ds.getRepository('AppSettings'); }

  async get(key) {
    const hit = this.cache.get(key);
    if (hit && hit.exp > Date.now()) return hit.value;
    const row = await this.repo.findOne({ where: { key } });
    const value = { ...(defaults()[key] || {}), ...((row && row.value) || {}) };
    this.cache.set(key, { value, exp: Date.now() + 2000 });
    return value;
  }
  async set(key, patch) {
    const current = await this.get(key);
    const next = { ...current, ...patch };
    const row = await this.repo.findOne({ where: { key } });
    if (row) await this.repo.update({ id: row.id }, { value: next });
    else await this.repo.save({ key, value: next });
    this.cache.delete(key);
    return next;
  }
  async all() {
    const out = {};
    for (const k of Object.keys(defaults())) out[k] = await this.get(k);
    return out;
  }
  async defaultProfile() {
    const row = await this.ds.getRepository('GameRuleProfile').findOne({ where: { isDefault: true } });
    return row || null;
  }
  async ruleProfiles() { return this.ds.getRepository('GameRuleProfile').find({ order: { createdAt: 'ASC' } }); }
  async saveRuleProfile(dto) {
    try { resolveProfile(dto.config || {}); }
    catch (e) { throw badRequest(e.message, 'INVALID_RULE_PROFILE'); }
    const repo = this.ds.getRepository('GameRuleProfile');
    let row = dto.id ? await repo.findOne({ where: { id: dto.id } }) : await repo.findOne({ where: { name: dto.name } });
    if (dto.isDefault) await repo.createQueryBuilder().update().set({ isDefault: false }).execute();
    if (row) { await repo.update({ id: row.id }, { name: dto.name || row.name, config: dto.config, isDefault: !!dto.isDefault }); row = await repo.findOne({ where: { id: row.id } }); }
    else row = await repo.save({ name: dto.name, config: dto.config, isDefault: !!dto.isDefault });
    return row;
  }
}

@Global()
@Module({ providers: [SettingsService], exports: [SettingsService] })
class SettingsModule {}

module.exports = { SettingsModule, SettingsService, defaultSettings: defaults };
