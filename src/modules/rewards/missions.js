'use strict';
/**
 * Daily missions (3 per user per day, server tracked, claimable once) and the Lucky Spin (one free spin per day).
 * Both pay through the shared coin ledger (types MISSION / SPIN), unique per (userId, type, refId), and reset at
 * midnight in the rewards timezone (default Asia/Kolkata). Built from the wallet/progression classes in index.js.
 */
const crypto = require('crypto');
const { Injectable, Dependencies, Controller, Get, Put, Post, Delete, Bind, Req, Param, Body, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured, AuditService } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { badRequest, notFound } = require('../../common/errors');
const { dayKey, nextMidnightMs } = require('./days');

const MISSIONS_PER_DAY = 3;
/** Metrics the game server really records (GameRewardsService feeds them). Templates can only use these. */
const MISSION_METRICS = ['GAMES_PLAYED', 'GAMES_WON', 'ROUNDS_WON', 'JACK_TRICKS', 'BID_20'];
const DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const MISSION_TEMPLATES = [
  { key: 'play_2_games', title: 'Play 2 games', description: 'Finish two matches today.', icon: 'cards', metric: 'GAMES_PLAYED', target: 2, rewardCoins: 60, sortOrder: 1 },
  { key: 'jack_3_tricks', title: 'Jack of all trades', description: 'Win 3 tricks with a Jack.', icon: 'jack', metric: 'JACK_TRICKS', target: 3, rewardCoins: 80, sortOrder: 2 },
  { key: 'bid_20', title: 'Bold bidder', description: 'Win the auction with a bid of 20 or more.', icon: 'bid', metric: 'BID_20', target: 1, rewardCoins: 70, sortOrder: 3 },
  { key: 'win_1_game', title: 'Winner winner', description: 'Win a match.', icon: 'trophy', metric: 'GAMES_WON', target: 1, rewardCoins: 100, sortOrder: 4 },
  { key: 'win_3_rounds', title: 'Round master', description: 'Win 3 rounds.', icon: 'round', metric: 'ROUNDS_WON', target: 3, rewardCoins: 60, sortOrder: 5 },
  { key: 'play_1_game', title: 'Warm-up', description: 'Finish one match.', icon: 'cards', metric: 'GAMES_PLAYED', target: 1, rewardCoins: 30, sortOrder: 6 },
];

const SPIN_TABLE = [
  { key: 'coins_20', kind: 'COINS', amount: 20, weight: 30, sortOrder: 1 },
  { key: 'coins_50', kind: 'COINS', amount: 50, weight: 25, sortOrder: 2 },
  { key: 'xp_25', kind: 'XP', amount: 25, weight: 13, sortOrder: 3 },
  { key: 'coins_100', kind: 'COINS', amount: 100, weight: 20, sortOrder: 4 },
  { key: 'coins_200', kind: 'COINS', amount: 200, weight: 10, sortOrder: 5 },
  { key: 'coins_500', kind: 'COINS', amount: 500, weight: 2, sortOrder: 6 },
];

const missionJson = (m, t, today) => ({
  id: m.id, key: m.templateKey, title: t ? t.title : m.templateKey, description: t ? t.description : '', icon: t ? t.icon : 'target',
  metric: t ? t.metric : null, target: m.target, progress: Math.min(m.progress, m.target), rewardCoins: m.rewardCoins, xpReward: m.xpReward || 0, difficulty: t ? t.difficulty : 'EASY',
  status: m.claimedAt ? 'CLAIMED' : m.progress >= m.target ? 'COMPLETED' : 'IN_PROGRESS', claimedAt: m.claimedAt, expired: m.day !== today,
});
const spinJson = (r) => ({ key: r.key, kind: r.kind, amount: r.amount, weight: r.weight, active: r.active, sortOrder: r.sortOrder });

function buildMissions({ WalletService, ProgressionService, loadConfig, SettingsService }) {
  class MissionsService {
    constructor(ds, settings, wallet, progression) { Object.assign(this, { ds, settings, wallet, progression }); this.clock = () => Date.now(); }

    async today() { const cfg = await loadConfig(this.settings); return { cfg, day: dayKey(this.clock(), cfg.timezone) }; }

    /** Deterministic pick of today's missions for a user (stable all day, varies per user and per day). */
    pick(templates, userId, day) {
      const score = (t) => crypto.createHash('sha1').update(`${userId}:${day}:${t.key}`).digest('hex');
      return templates.slice().sort((a, b) => (score(a) < score(b) ? -1 : 1)).slice(0, MISSIONS_PER_DAY);
    }

    async ensureTx(em, userId, day) {
      const repo = em.getRepository('UserMission');
      let rows = await repo.find({ where: { userId, day } });
      if (rows.length) return rows;
      const all = await em.getRepository('MissionTemplate').find({ where: { active: true }, order: { sortOrder: 'ASC' } });
      const templates = all.filter((t) => (!t.startDate || t.startDate <= day) && (!t.endDate || t.endDate >= day));
      for (const t of this.pick(templates, userId, day)) {
        await repo.save({ userId, day, templateKey: t.key, progress: 0, target: t.target, rewardCoins: t.rewardCoins, xpReward: t.xpReward || 0 });
      }
      rows = await repo.find({ where: { userId, day } });
      return rows;
    }

    /** Add `amount` to every open mission of today with this metric. Call inside wallet.run(). */
    async recordTx(em, ctx, userId, metric, amount = 1) {
      if (!(amount > 0)) return;
      const { day } = await this.today();
      const rows = await this.ensureTx(em, userId, day);
      const templates = await em.getRepository('MissionTemplate').find();
      for (const m of rows) {
        const t = templates.find((x) => x.key === m.templateKey);
        if (!t || t.metric !== metric || m.claimedAt || m.progress >= m.target) continue;
        const progress = Math.min(m.target, m.progress + amount);
        await em.getRepository('UserMission').update({ id: m.id }, { progress });
        ctx.emits.push({ userId, event: 'missionProgress', payload: { id: m.id, key: m.templateKey, progress, target: m.target, completed: progress >= m.target } });
      }
    }
    record(userId, metric, amount) { return this.wallet.run(userId, (em, ctx) => this.recordTx(em, ctx, userId, metric, amount)); }

    async daily(userId) {
      const { day, cfg } = await this.today();
      const rows = await this.wallet.run(userId, (em) => this.ensureTx(em, userId, day));
      const templates = await this.ds.getRepository('MissionTemplate').find();
      rows.sort((a, b) => (a.templateKey < b.templateKey ? -1 : 1));
      return {
        day, timezone: cfg.timezone, resetsAt: new Date(nextMidnightMs(this.clock(), cfg.timezone)).toISOString(),
        missions: rows.map((m) => missionJson(m, templates.find((t) => t.key === m.templateKey), day)),
      };
    }

    async claim(userId, id) {
      const { day } = await this.today();
      return this.wallet.run(userId, async (em, ctx) => {
        const repo = em.getRepository('UserMission');
        const m = await repo.findOne({ where: { id, userId }, lock: this.wallet.lockOpt() });
        if (!m) throw notFound('Mission not found', 'MISSION_NOT_FOUND');
        if (m.claimedAt) return { id, claimed: false, alreadyClaimed: true, rewardCoins: m.rewardCoins };
        if (m.progress < m.target) throw badRequest('Mission is not completed yet', 'MISSION_NOT_COMPLETED');
        if (m.day !== day) throw badRequest('This mission expired at midnight', 'MISSION_EXPIRED');
        await repo.update({ id: m.id }, { claimedAt: new Date() });
        const r = await this.wallet.applyTx(em, ctx, userId, m.rewardCoins, 'MISSION', m.id, `Mission: ${m.templateKey}`);
        if (r.applied && m.xpReward > 0) await this.progression.addXpTx(em, ctx, userId, m.xpReward);
        return { id, claimed: r.applied, alreadyClaimed: !r.applied, rewardCoins: m.rewardCoins, xpReward: m.xpReward || 0, balance: r.balance };
      });
    }

    /** Admin list: every template with how many players were assigned / completed / claimed it (all days). */
    async templates() {
      const rows = await this.ds.getRepository('MissionTemplate').find({ order: { sortOrder: 'ASC', createdAt: 'ASC' } });
      const stats = await this.ds.getRepository('UserMission').createQueryBuilder('m')
        .select('m.templateKey', 'key').addSelect('COUNT(*)', 'assigned')
        .addSelect('SUM(CASE WHEN m.progress >= m.target THEN 1 ELSE 0 END)', 'completed')
        .addSelect('SUM(CASE WHEN m.claimedAt IS NOT NULL THEN 1 ELSE 0 END)', 'claimed')
        .groupBy('m.templateKey').getRawMany();
      const by = new Map(stats.map((s) => [s.key, s]));
      return rows.map((t) => {
        const s = by.get(t.key) || {};
        return { ...t, assigned: Number(s.assigned || 0), completed: Number(s.completed || 0), claimed: Number(s.claimed || 0) };
      });
    }
    static checkDates(d) {
      for (const f of ['startDate', 'endDate']) {
        if (d[f] && (!DAY_RE.test(d[f]) || Number.isNaN(Date.parse(d[f])))) throw badRequest(`${f} must be a date like 2026-12-31`, 'VALIDATION_ERROR', [{ field: f, message: `${f} must be a date like 2026-12-31` }]);
      }
      if (d.startDate && d.endDate && d.endDate < d.startDate) throw badRequest('End date must not be before the start date', 'VALIDATION_ERROR', [{ field: 'endDate', message: 'End date must not be before the start date' }]);
    }
    async createTemplate(d) {
      MissionsService.checkDates(d);
      const repo = this.ds.getRepository('MissionTemplate');
      const key = `${d.metric.toLowerCase()}_${crypto.randomBytes(3).toString('hex')}`;
      const max = await repo.createQueryBuilder('t').select('MAX(t.sortOrder)', 'm').getRawOne();
      return repo.save({ icon: 'target', ...d, key, startDate: d.startDate || null, endDate: d.endDate || null, sortOrder: Number((max && max.m) || 0) + 1 });
    }
    async updateTemplate(key, patch) {
      const repo = this.ds.getRepository('MissionTemplate');
      const row = await repo.findOne({ where: { key } });
      if (!row) throw notFound('Mission template not found', 'MISSION_TEMPLATE_NOT_FOUND');
      const clean = { ...patch };
      if ('startDate' in clean && !clean.startDate) clean.startDate = null;
      if ('endDate' in clean && !clean.endDate) clean.endDate = null;
      MissionsService.checkDates({ startDate: 'startDate' in clean ? clean.startDate : row.startDate, endDate: 'endDate' in clean ? clean.endDate : row.endDate });
      if (Object.keys(clean).length) await repo.update({ id: row.id }, clean);
      return { before: row, after: await repo.findOne({ where: { key } }) };
    }
    async deleteTemplate(key) {
      const repo = this.ds.getRepository('MissionTemplate');
      const row = await repo.findOne({ where: { key } });
      if (!row) throw notFound('Mission template not found', 'MISSION_TEMPLATE_NOT_FOUND');
      await repo.delete({ id: row.id });
      return row;
    }
    /** keys = full ordered list of template keys; sortOrder becomes the index. */
    async reorder(keys) {
      const repo = this.ds.getRepository('MissionTemplate');
      const rows = await repo.find();
      if (new Set(keys).size !== keys.length || keys.length !== rows.length || !keys.every((k) => rows.some((r) => r.key === k))) throw badRequest('keys must list every template exactly once', 'INVALID_ORDER');
      for (const [idx, k] of keys.entries()) await repo.update({ key: k }, { sortOrder: idx + 1 });
      return this.templates();
    }
  }
  Injectable()(MissionsService);
  Dependencies(DataSource, SettingsService, WalletService, ProgressionService)(MissionsService);

  class SpinService {
    constructor(ds, settings, wallet, progression) {
      Object.assign(this, { ds, settings, wallet, progression });
      this.clock = () => Date.now();
      this.rng = (total) => crypto.randomInt(total); // tests can replace
    }

    async table() { return this.ds.getRepository('SpinReward').find({ where: { active: true }, order: { sortOrder: 'ASC' } }); }

    /** Weighted pick from the active table. */
    choose(rows) {
      const total = rows.reduce((n, r) => n + Math.max(0, r.weight), 0);
      if (!rows.length || total <= 0) throw badRequest('Spin table is empty', 'SPIN_UNAVAILABLE');
      let roll = this.rng(total);
      for (const r of rows) { roll -= Math.max(0, r.weight); if (roll < 0) return r; }
      return rows[rows.length - 1];
    }

    async status(userId) {
      const cfg = await loadConfig(this.settings);
      const day = dayKey(this.clock(), cfg.timezone);
      const last = await this.ds.getRepository('UserSpin').findOne({ where: { userId, day } });
      const rows = await this.table();
      return {
        canSpin: !last, day, nextSpinAt: last ? new Date(nextMidnightMs(this.clock(), cfg.timezone)).toISOString() : null,
        lastReward: last ? { key: last.rewardKey, kind: last.kind, amount: last.amount } : null,
        table: rows.map((r) => ({ key: r.key, kind: r.kind, amount: r.amount })), // weights stay server side
      };
    }

    async spin(userId) {
      const cfg = await loadConfig(this.settings);
      const day = dayKey(this.clock(), cfg.timezone);
      const out = await this.wallet.run(userId, async (em, ctx) => {
        const spins = em.getRepository('UserSpin');
        const prior = await spins.findOne({ where: { userId, day } });
        if (prior) return { spun: false, alreadySpun: true, reward: { key: prior.rewardKey, kind: prior.kind, amount: prior.amount } };
        const rows = await em.getRepository('SpinReward').find({ where: { active: true }, order: { sortOrder: 'ASC' } });
        const r = this.choose(rows);
        await spins.save({ userId, day, rewardKey: r.key, kind: r.kind, amount: r.amount });
        let balance = null;
        if (r.kind === 'COINS') balance = (await this.wallet.applyTx(em, ctx, userId, r.amount, 'SPIN', day, `Lucky spin: ${r.amount} coins`)).balance;
        else await this.progression.addXpTx(em, ctx, userId, r.amount);
        return { spun: true, alreadySpun: false, reward: { key: r.key, kind: r.kind, amount: r.amount }, balance };
      });
      return { ...out, status: await this.status(userId) };
    }

    async adminTable() { return (await this.ds.getRepository('SpinReward').find({ order: { sortOrder: 'ASC' } })).map(spinJson); }
    async adminUpdate(key, patch) {
      const repo = this.ds.getRepository('SpinReward');
      const row = await repo.findOne({ where: { key } });
      if (!row) throw notFound('Spin reward not found', 'SPIN_REWARD_NOT_FOUND');
      await repo.update({ id: row.id }, patch);
      return { before: spinJson(row), after: spinJson(await repo.findOne({ where: { key } })) };
    }
  }
  Injectable()(SpinService);
  Dependencies(DataSource, SettingsService, WalletService, ProgressionService)(SpinService);

  class MissionsController {
    constructor(missions, spin) { Object.assign(this, { missions, spin }); }
    daily(req) { return this.missions.daily(req.auth.sub); }
    claim(req, id) { return this.missions.claim(req.auth.sub, id); }
    spinStatus(req) { return this.spin.status(req.auth.sub); }
    doSpin(req) { return this.spin.spin(req.auth.sub); }
  }
  Dependencies(MissionsService, SpinService)(MissionsController);
  Controller()(MissionsController);
  ApiTags('missions')(MissionsController); ApiBearerAuth()(MissionsController);
  const route = (name, verb, path, args, status) => {
    const d = Object.getOwnPropertyDescriptor(MissionsController.prototype, name);
    verb(path)(MissionsController.prototype, name, d);
    if (status) HttpCode(status)(MissionsController.prototype, name, d);
    Secured({ type: 'user' })(MissionsController.prototype, name, d);
    Bind(...args)(MissionsController.prototype, name, d);
  };
  route('daily', Get, 'missions/daily', [Req()]);
  route('claim', Post, 'missions/:id/claim', [Req(), Param('id')], 200);
  route('spinStatus', Get, 'rewards/spin', [Req()]);
  route('doSpin', Post, 'rewards/spin', [Req()], 200);

  const perm = (...perms) => Secured({ type: 'admin', perms });
  class MissionsAdminController {
    constructor(missions, spin, audit) { Object.assign(this, { missions, spin, audit }); }
    templates() { return this.missions.templates(); }
    async createTemplate(req, body) {
      const row = await this.missions.createTemplate(body);
      await this.audit.admin(req, 'mission.create', 'mission_template', row.key, null, row);
      return row;
    }
    async updateTemplate(req, key, body) {
      const { before, after } = await this.missions.updateTemplate(key, body);
      await this.audit.admin(req, 'mission.update', 'mission_template', key, before, after);
      return after;
    }
    async deleteTemplate(req, key) {
      const row = await this.missions.deleteTemplate(key);
      await this.audit.admin(req, 'mission.delete', 'mission_template', key, row, null);
      return { deleted: true, key };
    }
    async reorderTemplates(req, body) {
      const before = (await this.missions.templates()).map((t) => t.key);
      const out = await this.missions.reorder(body.keys);
      await this.audit.admin(req, 'mission.reorder', 'mission_template', null, before, body.keys);
      return out;
    }
    spinTable() { return this.spin.adminTable(); }
    async updateSpin(req, key, body) {
      const { before, after } = await this.spin.adminUpdate(key, body);
      await this.audit.admin(req, 'spin.update', 'spin_reward', key, before, after);
      return after;
    }
  }
  Dependencies(MissionsService, SpinService, AuditService)(MissionsAdminController);
  Controller('admin')(MissionsAdminController);
  ApiTags('admin')(MissionsAdminController); ApiBearerAuth()(MissionsAdminController);
  const aroute = (name, verb, path, p, args) => {
    const d = Object.getOwnPropertyDescriptor(MissionsAdminController.prototype, name);
    verb(path)(MissionsAdminController.prototype, name, d);
    perm(p)(MissionsAdminController.prototype, name, d);
    if (args) Bind(...args)(MissionsAdminController.prototype, name, d);
  };
  aroute('templates', Get, 'missions/templates', 'settings.view');
  const tplRules = (create) => ({
    title: { type: 'string', min: 2, max: 80, required: create }, description: { type: 'string', min: 2, max: 255, required: create },
    metric: { type: 'string', enum: MISSION_METRICS, required: create },
    target: { type: 'int', min: 1, max: 1000, required: create }, rewardCoins: { type: 'int', min: 0, max: 100000, required: create },
    xpReward: { type: 'int', min: 0, max: 10000, required: false }, difficulty: { type: 'string', enum: DIFFICULTIES, required: false },
    startDate: { type: 'string', max: 10, required: false }, endDate: { type: 'string', max: 10, required: false },
    active: { type: 'boolean', required: false }, icon: { type: 'string', max: 20, required: false },
  });
  const { metric: _metric, ...updateRules } = tplRules(false); // the metric of an existing template is fixed
  aroute('createTemplate', Post, 'missions/templates', 'settings.edit', [Req(), Body(v(tplRules(true)))]);
  aroute('reorderTemplates', Put, 'missions/templates-order', 'settings.edit', [Req(), Body(v({ keys: { type: 'array' } }))]);
  aroute('updateTemplate', Put, 'missions/templates/:key', 'settings.edit', [Req(), Param('key'), Body(v(updateRules))]);
  aroute('deleteTemplate', Delete, 'missions/templates/:key', 'settings.edit', [Req(), Param('key')]);
  aroute('spinTable', Get, 'spin-table', 'settings.view');
  aroute('updateSpin', Put, 'spin-table/:key', 'settings.edit', [Req(), Param('key'), Body(v({
    amount: { type: 'int', min: 1, max: 100000, required: false }, weight: { type: 'int', min: 0, max: 100000, required: false },
    active: { type: 'boolean', required: false },
  }))]);

  return { MissionsService, SpinService, MissionsController, MissionsAdminController };
}

/** Insert missing templates / spin rewards (never overwrites admin edits). */
async function seedMissions(ds) {
  const tpl = ds.getRepository('MissionTemplate');
  for (const t of MISSION_TEMPLATES) if (!(await tpl.findOne({ where: { key: t.key } }))) await tpl.save(t);
  const sp = ds.getRepository('SpinReward');
  for (const r of SPIN_TABLE) if (!(await sp.findOne({ where: { key: r.key } }))) await sp.save(r);
  return { missionTemplates: MISSION_TEMPLATES.length, spinRewards: SPIN_TABLE.length };
}

module.exports = { buildMissions, seedMissions, MISSION_TEMPLATES, SPIN_TABLE, MISSIONS_PER_DAY, MISSION_METRICS };
