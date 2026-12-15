'use strict';
/**
 * Coins (server-authoritative ledger), daily rewards, XP / levels, achievements and table themes.
 * Every balance change runs inside one DB transaction (row lock on Postgres, in-process mutex everywhere)
 * and is recorded in the append-only coin_transactions ledger, unique per (userId, type, refId).
 */
const { Module, Injectable, Dependencies, Controller, Get, Post, Put, Bind, Req, Param, Body, Query, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured, EventBus, AuditService } = require('../../core/core.module');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { badRequest, notFound, forbidden } = require('../../common/errors');
const { SettingsService } = require('../settings');
const { ProfilesModule } = require('../profiles');
const { REWARD_DEFAULTS, xpForLevel, levelFromXp, levelInfo, THEMES, ACHIEVEMENTS } = require('./catalog');
const { dayKey, prevDay, nextMidnightMs } = require('./days');
const { buildMissions, seedMissions } = require('./missions');

const isPgDs = (ds) => ds.options.type === 'postgres';

/** Reward configuration = defaults + AppSettings `rewards.settings`. */
async function loadConfig(settings) {
  const row = await settings.get('rewards.settings');
  const dailyRewards = Array.isArray(row.dailyRewards) && row.dailyRewards.length === 7 ? row.dailyRewards.map((n) => Math.max(0, Number(n) || 0)) : REWARD_DEFAULTS.dailyRewards;
  return { ...REWARD_DEFAULTS, ...row, dailyRewards, xp: { ...REWARD_DEFAULTS.xp, ...(row.xp || {}) } };
}

// ------------------------------------------------------------------ wallet
@Injectable()
@Dependencies(DataSource, EventBus, SettingsService)
class WalletService {
  constructor(ds, bus, settings) {
    Object.assign(this, { ds, bus, settings });
    this.chains = new Map();
  }
  get pg() { return isPgDs(this.ds); }
  lockOpt() { return this.pg ? { mode: 'pessimistic_write' } : undefined; }

  /** Serialise work per user (Postgres, plus the row lock) or globally (SQLite has one connection). */
  mutex(userId, fn) {
    const key = this.pg ? userId : 'global';
    const prev = this.chains.get(key) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    this.chains.set(key, tail);
    tail.then(() => { if (this.chains.get(key) === tail) this.chains.delete(key); });
    return next;
  }

  /** Run fn(em, ctx) in a transaction; ctx.emits are published to the user's sockets after commit. */
  run(userId, fn) {
    return this.mutex(userId, async () => {
      const ctx = { emits: [] };
      const out = await this.ds.transaction((em) => fn(em, ctx));
      this.flush(ctx);
      return out;
    });
  }
  flush(ctx) {
    for (const e of ctx.emits) this.bus.publish('user.emit', e);
    ctx.emits = [];
  }

  async walletTx(em, ctx, userId) {
    const repo = em.getRepository('UserWallet');
    const found = await repo.findOne({ where: { userId }, lock: this.lockOpt() });
    if (found) return found;
    const cfg = await loadConfig(this.settings);
    const bonus = Math.max(0, Number(cfg.signupBonus) || 0);
    const wallet = await repo.save({ userId, balance: bonus, totalEarned: bonus, totalSpent: 0, claimStreak: 0 });
    if (bonus > 0) {
      await em.getRepository('CoinTransaction').save({ userId, amount: bonus, type: 'SIGNUP_BONUS', refId: 'signup', balanceAfter: bonus, note: 'Welcome bonus' });
      ctx.emits.push({ userId, event: 'walletUpdated', payload: { balance: bonus, delta: bonus, type: 'SIGNUP_BONUS' } });
    }
    return wallet;
  }

  /** Apply a signed amount once per (userId, type, refId). Returns { applied, balance }. Throws INSUFFICIENT_COINS. */
  async applyTx(em, ctx, userId, amount, type, refId, note) {
    if (!Number.isInteger(amount) || amount === 0) throw badRequest('Amount must be a non-zero integer', 'INVALID_AMOUNT');
    const w = await this.walletTx(em, ctx, userId);
    const ref = String(refId);
    const existing = await em.getRepository('CoinTransaction').findOne({ where: { userId, type, refId: ref } });
    if (existing) return { applied: false, balance: w.balance, transaction: existing };
    const balance = w.balance + amount;
    if (balance < 0) throw badRequest('Not enough coins', 'INSUFFICIENT_COINS');
    await em.getRepository('UserWallet').update({ id: w.id }, {
      balance, totalEarned: w.totalEarned + Math.max(amount, 0), totalSpent: w.totalSpent + Math.max(-amount, 0),
    });
    w.balance = balance; w.totalEarned += Math.max(amount, 0); w.totalSpent += Math.max(-amount, 0);
    const transaction = await em.getRepository('CoinTransaction').save({ userId, amount, type, refId: ref, balanceAfter: balance, note: note || null });
    ctx.emits.push({ userId, event: 'walletUpdated', payload: { balance, delta: amount, type } });
    return { applied: true, balance, transaction };
  }

  async ensure(userId) { return this.run(userId, (em, ctx) => this.walletTx(em, ctx, userId)); }
  credit(userId, amount, type, refId, note) { return this.run(userId, (em, ctx) => this.applyTx(em, ctx, userId, amount, type, refId, note)); }

  async get(userId) {
    const w = await this.ensure(userId);
    return { balance: w.balance, totalEarned: w.totalEarned, totalSpent: w.totalSpent };
  }

  async transactions(userId, q) {
    await this.ensure(userId);
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('CoinTransaction').findAndCount({ where: { userId }, order: { createdAt: 'DESC', id: 'DESC' }, skip, take: limit });
    return paged(rows.map(txJson), page, limit, total);
  }
}
const txJson = (t) => ({ id: t.id, amount: t.amount, type: t.type, refId: t.refId, balanceAfter: t.balanceAfter, note: t.note, createdAt: t.createdAt });

// ------------------------------------------------------------------ XP, levels, achievements
@Injectable()
@Dependencies(DataSource, SettingsService, WalletService)
class ProgressionService {
  constructor(ds, settings, wallet) { Object.assign(this, { ds, settings, wallet }); }

  async profileTx(em, userId, lock = true) {
    const repo = em.getRepository('UserProfile');
    let p = await repo.findOne({ where: { userId }, lock: lock ? this.wallet.lockOpt() : undefined });
    if (!p) p = await repo.save({ userId, avatar: 'avatar-1' });
    return p;
  }

  async levelStatus(userId) {
    const p = await this.ds.getRepository('UserProfile').findOne({ where: { userId } });
    return levelInfo(p ? p.xp : 0, p ? p.level : 1);
  }

  /** Add XP, pay level-up coins, advance level achievements. */
  async addXpTx(em, ctx, userId, amount) {
    const p = await this.profileTx(em, userId);
    const xp = p.xp + Math.max(0, amount || 0);
    const level = Math.max(p.level, levelFromXp(xp));
    await em.getRepository('UserProfile').update({ id: p.id }, { xp, level });
    if (amount > 0) ctx.emits.push({ userId, event: 'xpUpdated', payload: { xp, level, delta: amount } });
    if (level > p.level) {
      const cfg = await loadConfig(this.settings);
      for (let lv = p.level + 1; lv <= level; lv++) {
        const reward = Math.max(0, Math.round((cfg.levelUpCoinsPerLevel || 0) * lv));
        if (reward > 0) await this.wallet.applyTx(em, ctx, userId, reward, 'LEVEL_UP', `level:${lv}`, `Reached level ${lv}`);
        ctx.emits.push({ userId, event: 'levelUp', payload: { level: lv, reward } });
      }
      await this.progressTx(em, ctx, userId, 'level_5', level, 'max');
      await this.progressTx(em, ctx, userId, 'level_10', level, 'max');
    }
    return { xp, level, leveledUp: level > p.level };
  }

  /** mode 'inc' adds value, 'max' keeps the highest value seen. Completes (never claims) at target. */
  async progressTx(em, ctx, userId, key, value, mode = 'inc') {
    const def = await em.getRepository('Achievement').findOne({ where: { key } });
    if (!def || !def.active) return null;
    const repo = em.getRepository('UserAchievement');
    let ua = await repo.findOne({ where: { userId, achievementKey: key }, lock: this.wallet.lockOpt() });
    if (!ua) ua = await repo.save({ userId, achievementKey: key, progress: 0 });
    if (ua.completedAt) return ua;
    const raw = mode === 'inc' ? ua.progress + value : Math.max(ua.progress, value);
    const progress = Math.min(def.target, raw);
    const patch = { progress };
    if (progress >= def.target) {
      patch.completedAt = new Date();
      ctx.emits.push({ userId, event: 'achievementUnlocked', payload: { key, title: def.title, rewardCoins: def.rewardCoins, rewardXp: def.rewardXp } });
    }
    if (progress !== ua.progress || patch.completedAt) await repo.update({ id: ua.id }, patch);
    return { ...ua, ...patch };
  }

  async list(userId) {
    const defs = await this.ds.getRepository('Achievement').find({ where: { active: true }, order: { sortOrder: 'ASC' } });
    const mine = await this.ds.getRepository('UserAchievement').find({ where: { userId } });
    return defs.map((d) => {
      const ua = mine.find((m) => m.achievementKey === d.key);
      const progress = ua ? ua.progress : 0;
      const status = ua && ua.claimedAt ? 'CLAIMED' : ua && ua.completedAt ? 'COMPLETED' : progress > 0 ? 'IN_PROGRESS' : 'LOCKED';
      return {
        key: d.key, title: d.title, description: d.description, icon: d.icon, category: d.category, target: d.target,
        rewardCoins: d.rewardCoins, rewardXp: d.rewardXp, progress, percent: Math.round((progress / d.target) * 100), status,
        completedAt: ua ? ua.completedAt : null, claimedAt: ua ? ua.claimedAt : null,
      };
    });
  }

  async claim(userId, key) {
    const def = await this.ds.getRepository('Achievement').findOne({ where: { key } });
    if (!def) throw notFound('Achievement not found', 'ACHIEVEMENT_NOT_FOUND');
    return this.wallet.run(userId, async (em, ctx) => {
      const repo = em.getRepository('UserAchievement');
      const ua = await repo.findOne({ where: { userId, achievementKey: key }, lock: this.wallet.lockOpt() });
      if (!ua || !ua.completedAt) throw badRequest('Achievement is not completed yet', 'ACHIEVEMENT_NOT_COMPLETED');
      if (ua.claimedAt) return { key, claimed: false, alreadyClaimed: true, rewardCoins: def.rewardCoins, rewardXp: def.rewardXp };
      await repo.update({ id: ua.id }, { claimedAt: new Date() });
      let balance = null;
      if (def.rewardCoins > 0) balance = (await this.wallet.applyTx(em, ctx, userId, def.rewardCoins, 'ACHIEVEMENT', key, `Achievement: ${def.title}`)).balance;
      const lvl = await this.addXpTx(em, ctx, userId, def.rewardXp);
      return { key, claimed: true, alreadyClaimed: false, rewardCoins: def.rewardCoins, rewardXp: def.rewardXp, balance, level: lvl.level, xp: lvl.xp };
    });
  }

  async adminList() { return this.ds.getRepository('Achievement').find({ order: { sortOrder: 'ASC' } }); }
  async adminUpdate(key, patch) {
    const repo = this.ds.getRepository('Achievement');
    const row = await repo.findOne({ where: { key } });
    if (!row) throw notFound('Achievement not found', 'ACHIEVEMENT_NOT_FOUND');
    await repo.update({ id: row.id }, patch);
    return { before: row, after: await repo.findOne({ where: { key } }) };
  }
}

const { MissionsService, SpinService, MissionsController, MissionsAdminController } = buildMissions({ WalletService, ProgressionService, loadConfig, SettingsService });

// ------------------------------------------------------------------ daily reward
@Injectable()
@Dependencies(DataSource, SettingsService, WalletService, ProgressionService)
class DailyRewardService {
  constructor(ds, settings, wallet, progression) {
    Object.assign(this, { ds, settings, wallet, progression });
    this.clock = () => Date.now(); // tests can replace
  }

  /** Pure status computation from a wallet row. */
  compute(w, cfg, now) {
    const today = dayKey(now, cfg.timezone);
    const claimedToday = w.lastClaimDay === today;
    const continuing = w.lastClaimDay === prevDay(today) && w.claimStreak > 0;
    const streakDay = claimedToday ? w.claimStreak : continuing ? (w.claimStreak >= 7 ? 1 : w.claimStreak + 1) : 1;
    const week = cfg.dailyRewards.map((reward, i) => ({
      day: i + 1, reward, state: claimedToday ? (i + 1 <= streakDay ? 'claimed' : 'upcoming') : i + 1 < streakDay ? 'claimed' : i + 1 === streakDay ? 'today' : 'upcoming',
    }));
    return {
      canClaim: !claimedToday, streakDay, todayReward: cfg.dailyRewards[streakDay - 1], week,
      nextClaimAt: claimedToday ? new Date(nextMidnightMs(now, cfg.timezone)).toISOString() : null,
      timezone: cfg.timezone, today, lastClaimDay: w.lastClaimDay || null,
    };
  }

  async status(userId) {
    const cfg = await loadConfig(this.settings);
    const w = await this.wallet.ensure(userId);
    return this.compute(w, cfg, this.clock());
  }

  async claim(userId) {
    const cfg = await loadConfig(this.settings);
    const out = await this.wallet.run(userId, async (em, ctx) => {
      const w = await this.wallet.walletTx(em, ctx, userId);
      const now = this.clock();
      const st = this.compute(w, cfg, now);
      if (!st.canClaim) return { claimed: false, alreadyClaimed: true, balance: w.balance, reward: 0 };
      const applied = await this.wallet.applyTx(em, ctx, userId, st.todayReward, 'DAILY_CLAIM', st.today, `Daily reward day ${st.streakDay}`);
      await em.getRepository('UserWallet').update({ id: w.id }, { lastClaimDay: st.today, claimStreak: st.streakDay });
      await this.progression.progressTx(em, ctx, userId, 'daily_7', st.streakDay, 'max');
      return { claimed: applied.applied, alreadyClaimed: !applied.applied, reward: st.todayReward, streakDay: st.streakDay, balance: applied.balance };
    });
    return { ...out, status: await this.status(userId) };
  }
}

// ------------------------------------------------------------------ themes
@Injectable()
@Dependencies(DataSource, WalletService, ProgressionService)
class ThemesService {
  constructor(ds, wallet, progression) { Object.assign(this, { ds, wallet, progression }); }

  /** Built-in themes plus the admin-editable TABLE_THEME rows of store_items (price, level, rarity, on/off). */
  async all() {
    const rows = await this.ds.getRepository('StoreItem').find({ where: { type: 'TABLE_THEME' }, order: { sortOrder: 'ASC' } });
    const extra = rows.map((r) => ({
      key: r.key, name: r.name, description: r.description || '', access: 'COIN', price: r.price, minLevel: r.minLevel, rarity: r.rarity, active: !!r.active,
      ...(r.config || {}),
    }));
    return [...THEMES.map((t) => ({ active: true, ...t })), ...extra];
  }
  async find(key) {
    const t = (await this.all()).find((x) => x.key === key);
    if (!t) throw notFound('Theme not found', 'THEME_NOT_FOUND');
    return t;
  }
  isOwned(theme, level, ownedKeys) {
    if (theme.access === 'FREE') return true;
    if (theme.access === 'LEVEL') return level >= theme.minLevel;
    return ownedKeys.has(theme.key);
  }

  async list(userId) {
    const w = await this.wallet.get(userId);
    const p = await this.progression.profileTx(this.ds.manager, userId, false);
    const rows = await this.ds.getRepository('UserTheme').find({ where: { userId } });
    const ownedKeys = new Set(rows.map((r) => r.themeKey));
    const all = await this.all();
    const cur = all.find((x) => x.key === (p.selectedTheme || 'classic-green'));
    const selected = cur && this.isOwned(cur, p.level, ownedKeys) ? cur.key : 'classic-green';
    return {
      selected, balance: w.balance, level: p.level,
      themes: all.filter((t) => t.active || ownedKeys.has(t.key)).map((t) => {
        const owned = this.isOwned(t, p.level, ownedKeys);
        return { ...t, owned, selected: t.key === selected, levelOk: p.level >= t.minLevel, canBuy: !owned && t.access === 'COIN' && p.level >= t.minLevel && w.balance >= t.price };
      }),
    };
  }

  async buy(userId, key) {
    const theme = await this.find(key);
    if (theme.active === false) throw badRequest('This theme is not for sale', 'ITEM_INACTIVE');
    if (theme.access !== 'COIN') throw badRequest('This theme cannot be bought', 'THEME_NOT_PURCHASABLE');
    return this.wallet.run(userId, async (em, ctx) => {
      const p = await this.progression.profileTx(em, userId);
      const themes = em.getRepository('UserTheme');
      if (await themes.findOne({ where: { userId, themeKey: key } })) return { purchased: false, alreadyOwned: true, key };
      if (p.level < theme.minLevel) throw forbidden(`Requires level ${theme.minLevel}`, 'LEVEL_TOO_LOW');
      const r = await this.wallet.applyTx(em, ctx, userId, -theme.price, 'THEME_PURCHASE', key, `Theme: ${theme.name}`);
      await themes.save({ userId, themeKey: key });
      return { purchased: r.applied, alreadyOwned: !r.applied, key, balance: r.balance };
    });
  }

  async select(userId, key) {
    const theme = await this.find(key);
    return this.wallet.run(userId, async (em) => {
      const p = await this.progression.profileTx(em, userId);
      const owned = !!(await em.getRepository('UserTheme').findOne({ where: { userId, themeKey: key } }));
      if (!this.isOwned(theme, p.level, new Set(owned ? [key] : []))) throw forbidden('Theme is locked', 'THEME_LOCKED');
      await em.getRepository('UserProfile').update({ id: p.id }, { selectedTheme: key });
      return { selected: key };
    });
  }
}

// ------------------------------------------------------------------ game hooks
@Injectable()
@Dependencies(DataSource, SettingsService, WalletService, ProgressionService, MissionsService)
class GameRewardsService {
  constructor(ds, settings, wallet, progression, missions) { Object.assign(this, { ds, settings, wallet, progression, missions }); }

  /** Called once per finished round with the roundCompleted event (carries _tricks). */
  async onRound(players, ev) {
    const tricks = ev._tricks || [];
    const winnerTeam = (ev.result || {}).winnerTeam;
    const declarerSeat = (ev.result || {}).declarerSeat;
    for (const p of players) {
      if (!p.userId || p.isRobot) continue;
      const team = p.seat % 2 === 0 ? 'A' : 'B';
      // daily missions: tricks won with a Jack, and winning the auction with a 20+ bid
      const jackTricks = tricks.filter((t) => t.winnerSeat === p.seat && (t.plays || []).some((pl) => pl.seat === p.seat && String(pl.card).startsWith('J'))).length;
      await this.wallet.run(p.userId, async (em, ctx) => {
        await this.missions.recordTx(em, ctx, p.userId, 'JACK_TRICKS', jackTricks);
        if (declarerSeat === p.seat && ev.bid >= 20) await this.missions.recordTx(em, ctx, p.userId, 'BID_20', 1);
      }).catch(() => {});
      if (winnerTeam !== team) continue;
      const jacks = tricks.reduce((n, t) => n + (t.plays || []).filter((pl) => pl.seat === p.seat && String(pl.card).startsWith('J')).length, 0);
      if (jacks >= 4) await this.wallet.run(p.userId, (em, ctx) => this.progression.progressTx(em, ctx, p.userId, 'four_jacks', 1, 'max'));
    }
  }

  /** Called once when a match completes: coins (GAME_WIN), XP, achievements for each human. */
  async onMatchFinished(game, players, result) {
    const cfg = await loadConfig(this.settings);
    const rounds = result.rounds || [];
    const room = game.roomId ? await this.ds.getRepository('GameRoom').findOne({ where: { id: game.roomId } }) : null;
    const humans = players.filter((p) => p.userId && !p.isRobot);
    for (const p of humans) {
      const team = p.seat % 2 === 0 ? 'A' : 'B';
      const roundWinner = (r) => (r.success ? r.declarerTeam : r.declarerTeam === 'A' ? 'B' : 'A');
      const roundsWon = rounds.filter((r) => roundWinner(r) === team).length;
      const contracts = rounds.filter((r) => r.declarerTeam === team && r.success).length;
      const won = !result.draw && result.winnerTeam === team;
      const coins = (won ? cfg.winCoins : 0) + roundsWon * cfg.roundWinCoins;
      await this.wallet.run(p.userId, async (em, ctx) => {
        if (coins > 0) {
          const r = await this.wallet.applyTx(em, ctx, p.userId, coins, 'GAME_WIN', game.id, won ? 'Match won' : 'Rounds won');
          if (!r.applied) return;
        }
        const prof = await this.progression.profileTx(em, p.userId);
        const today = dayKey(Date.now(), cfg.timezone);
        let playStreakDays = prof.playStreakDays || 0;
        if (prof.lastPlayDay !== today) playStreakDays = prof.lastPlayDay === prevDay(today) ? playStreakDays + 1 : 1;
        await em.getRepository('UserProfile').update({ id: prof.id }, { lastPlayDay: today, playStreakDays });
        const A = (key, val, mode) => this.progression.progressTx(em, ctx, p.userId, key, val, mode);
        await A('first_game', 1);
        if (won) {
          await A('first_win', 1);
          await A('win_10', 1); await A('win_50', 1); await A('win_100', 1);
          await A('win_streak_5', prof.winStreak || 0, 'max');
          if (rounds.length >= 6 && roundsWon === rounds.length) await A('shutout', 1, 'max');
        }
        if (rounds.some((r) => roundWinner(r) === team && r.multiplier >= 2)) await A('doubled_win', 1, 'max');
        if (rounds.some((r) => roundWinner(r) === team && r.multiplier >= 4)) await A('redoubled_win', 1, 'max');
        if (rounds.some((r) => r.declarerTeam === team && r.success && r.bid >= 28)) await A('bid_28', 1, 'max');
        if (playStreakDays > 0) await A('play_7_days', playStreakDays, 'max');
        if (room && room.isPrivate && humans.length >= 2) await A('private_room', 1, 'max');
        await this.missions.recordTx(em, ctx, p.userId, 'GAMES_PLAYED', 1);
        if (won) await this.missions.recordTx(em, ctx, p.userId, 'GAMES_WON', 1);
        await this.missions.recordTx(em, ctx, p.userId, 'ROUNDS_WON', roundsWon);
        const x = cfg.xp;
        await this.progression.addXpTx(em, ctx, p.userId, x.gamePlayed + (won ? x.gameWon : 0) + roundsWon * x.roundWon + contracts * x.contractMade);
      });
    }
  }
}

// ------------------------------------------------------------------ seed / backfill
async function seedRewards(ds) {
  const repo = ds.getRepository('Achievement');
  for (const a of ACHIEVEMENTS) {
    if (!(await repo.findOne({ where: { key: a.key } }))) await repo.save(a);
  }
  // wallets + signup bonus for users that have none yet (idempotent)
  const cfg = await loadConfig({ get: async (k) => { const r = await ds.getRepository('AppSettings').findOne({ where: { key: k } }); return (r && r.value) || {}; } });
  const bonus = Math.max(0, Number(cfg.signupBonus) || 0);
  const users = await ds.getRepository('User').find({ select: ['id'] });
  const wallets = new Set((await ds.getRepository('UserWallet').find({ select: ['userId'] })).map((w) => w.userId));
  let created = 0;
  for (const u of users) {
    if (wallets.has(u.id)) continue;
    await ds.transaction(async (em) => {
      await em.getRepository('UserWallet').save({ userId: u.id, balance: bonus, totalEarned: bonus, totalSpent: 0, claimStreak: 0 });
      if (bonus > 0) await em.getRepository('CoinTransaction').save({ userId: u.id, amount: bonus, type: 'SIGNUP_BONUS', refId: 'signup', balanceAfter: bonus, note: 'Welcome bonus' });
    });
    created += 1;
  }
  const mi = await seedMissions(ds);
  return { achievements: ACHIEVEMENTS.length, walletsCreated: created, ...mi };
}

// ------------------------------------------------------------------ controllers
@ApiTags('wallet')
@ApiBearerAuth()
@Controller()
@Dependencies(WalletService, DailyRewardService, ProgressionService, ThemesService)
class RewardsController {
  constructor(wallet, daily, progression, themes) { Object.assign(this, { wallet, daily, progression, themes }); }

  @Get('wallet') @Secured({ type: 'user' }) @Bind(Req())
  async getWallet(req) {
    const w = await this.wallet.get(req.auth.sub);
    return { ...w, level: await this.progression.levelStatus(req.auth.sub) };
  }
  @Get('wallet/transactions') @Secured({ type: 'user' }) @Bind(Req(), Query())
  transactions(req, q) { return this.wallet.transactions(req.auth.sub, q); }

  @Get('rewards/daily') @Secured({ type: 'user' }) @Bind(Req())
  dailyStatus(req) { return this.daily.status(req.auth.sub); }
  @Post('rewards/daily/claim') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req())
  dailyClaim(req) { return this.daily.claim(req.auth.sub); }

  @Get('level') @Secured({ type: 'user' }) @Bind(Req())
  level(req) { return this.progression.levelStatus(req.auth.sub); }

  @Get('achievements') @Secured({ type: 'user' }) @Bind(Req())
  achievements(req) { return this.progression.list(req.auth.sub); }
  @Post('achievements/:key/claim') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req(), Param('key'))
  claim(req, key) { return this.progression.claim(req.auth.sub, key); }

  @Get('themes') @Secured({ type: 'user' }) @Bind(Req())
  listThemes(req) { return this.themes.list(req.auth.sub); }
  @Post('themes/:key/buy') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req(), Param('key'))
  buy(req, key) { return this.themes.buy(req.auth.sub, key); }
  @Post('themes/:key/select') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req(), Param('key'))
  select(req, key) { return this.themes.select(req.auth.sub, key); }
}

const perm = (...perms) => Secured({ type: 'admin', perms });

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
@Dependencies(DataSource, WalletService, ProgressionService, AuditService)
class RewardsAdminController {
  constructor(ds, wallet, progression, audit) { Object.assign(this, { ds, wallet, progression, audit }); }

  async userOrFail(id) {
    const u = await this.ds.getRepository('User').findOne({ where: { id } });
    if (!u) throw notFound('User not found', 'USER_NOT_FOUND');
    return u;
  }

  @Get('users/:id/wallet') @perm('users.view') @Bind(Param('id'), Query())
  async getWallet(id, q) {
    await this.userOrFail(id);
    const w = await this.wallet.get(id);
    const { page, limit, skip } = paging(q);
    const [rows, total] = await this.ds.getRepository('CoinTransaction').findAndCount({ where: { userId: id }, order: { createdAt: 'DESC', id: 'DESC' }, skip, take: limit });
    return { __raw: { success: true, data: { ...w, level: await this.progression.levelStatus(id), transactions: rows.map(txJson) }, meta: { page, limit, total } } };
  }

  @Post('users/:id/wallet/adjust') @HttpCode(200) @perm('wallet.adjust')
  @Bind(Req(), Param('id'), Body(v({ amount: { type: 'int', min: -1000000, max: 1000000 }, reason: { type: 'string', min: 3, max: 200 } })))
  async adjust(req, id, body) {
    await this.userOrFail(id);
    if (body.amount === 0) throw badRequest('Amount must not be zero', 'INVALID_AMOUNT');
    const before = await this.wallet.get(id);
    const refId = `adj-${require('crypto').randomUUID()}`;
    const r = await this.wallet.credit(id, body.amount, 'ADMIN_ADJUST', refId, body.reason);
    await this.audit.admin(req, 'wallet.adjust', 'user', id, { balance: before.balance }, { balance: r.balance, amount: body.amount, reason: body.reason });
    return { balance: r.balance, delta: body.amount, transaction: txJson(r.transaction) };
  }

  @Get('achievements') @perm('settings.view')
  list() { return this.progression.adminList(); }

  @Put('achievements/:key') @perm('settings.edit')
  @Bind(Req(), Param('key'), Body(v({
    title: { type: 'string', min: 2, max: 80, required: false }, description: { type: 'string', min: 2, max: 255, required: false },
    rewardCoins: { type: 'int', min: 0, max: 1000000, required: false }, rewardXp: { type: 'int', min: 0, max: 1000000, required: false },
    active: { type: 'boolean', required: false },
  })))
  async update(req, key, body) {
    const { before, after } = await this.progression.adminUpdate(key, body);
    await this.audit.admin(req, 'achievement.update', 'achievement', key, before, after);
    return after;
  }

  @Get('themes') @perm('settings.view')
  themes() { return THEMES; }
}

@Module({
  imports: [ProfilesModule],
  controllers: [RewardsController, RewardsAdminController, MissionsController, MissionsAdminController],
  providers: [WalletService, ProgressionService, DailyRewardService, ThemesService, GameRewardsService, MissionsService, SpinService],
  exports: [WalletService, ProgressionService, DailyRewardService, ThemesService, GameRewardsService, MissionsService, SpinService],
})
class RewardsModule {}

module.exports = {
  RewardsModule, MissionsService, SpinService, WalletService, ProgressionService, DailyRewardService, ThemesService, GameRewardsService,
  seedRewards, loadConfig, xpForLevel, levelFromXp, levelInfo, THEMES, ACHIEVEMENTS,
};
