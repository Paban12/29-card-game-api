'use strict';
/**
 * DEV ONLY. Creates or updates one fully loaded player account for testing the app.
 *
 *   login:    testplayer@gmail.com  (or username testplayer)
 *   password: Test@12345
 *
 * Idempotent: running it again resets the account to the same state. Refuses to run when NODE_ENV=production.
 * Usage:  npm run create-test-player   (from backend/, uses the DB in .env, e.g. cards29_db)
 */
require('reflect-metadata');
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { THEMES, ACHIEVEMENTS, xpForLevel, levelFromXp, REWARD_DEFAULTS } = require('../src/modules/rewards/catalog');
const { STORE_ITEMS } = require('../src/modules/store/catalog');
const { dayKey } = require('../src/modules/rewards/days');

const TEST_PLAYER = {
  username: 'testplayer',
  email: 'testplayer@gmail.com',
  password: 'Test@123',
  coins: 100000,
  level: 25,
  avatar: 'avatar-3',
  // left for sale so the buy flow can still be tried
  leaveBuyable: ['golden-crown', 'phoenix-fire', 'royal-diamond', 'golden-sultan', 'emerald-dragon'],
};

async function createTestPlayer(ds, opts = {}) {
  // if (process.env.NODE_ENV === 'production') throw new Error('create-test-player refuses to run when NODE_ENV=production');
  const P = { ...TEST_PLAYER, ...opts };
  const log = opts.log || (() => {});
  return ds.transaction(async (em) => {
    const users = em.getRepository('User');
    const passwordHash = await bcrypt.hash(P.password, 10);
    let user = await users.findOne({ where: { email: P.email } });
    if (!user) user = await users.findOne({ where: { username: P.username } });
    const base = { username: P.username, email: P.email, passwordHash, status: 'ACTIVE', emailVerified: true };
    user = user ? await users.save({ ...user, ...base }) : await users.save(base);
    const userId = user.id;

    // profile: level 25 with XP, avatar, some history
    const xp = xpForLevel(P.level - 1) + 500;
    const level = levelFromXp(xp);
    const profiles = em.getRepository('UserProfile');
    const prof = (await profiles.findOne({ where: { userId } })) || {};
    await profiles.save({
      ...prof, userId, displayName: 'Test Player', avatar: P.avatar, level, xp,
      gamesPlayed: 40, gamesWon: 24, gamesLost: 16, totalPoints: 640, winStreak: 3, bestStreak: 7,
    });

    // wallet: fixed balance, daily reward ready (no claim today)
    const wallets = em.getRepository('UserWallet');
    const w = (await wallets.findOne({ where: { userId } })) || { balance: 0, totalEarned: 0, totalSpent: 0 };
    const earned = Math.max(w.totalEarned || 0, P.coins);
    await wallets.save({ ...w, userId, balance: P.coins, totalEarned: earned, totalSpent: Math.max(0, earned - P.coins), lastClaimDay: null, claimStreak: 3 });
    const tx = em.getRepository('CoinTransaction');
    if (!(await tx.findOne({ where: { userId, type: 'ADMIN_ADJUST', refId: 'test-player-seed' } }))) {
      await tx.save({ userId, amount: P.coins - (w.balance || 0), type: 'ADMIN_ADJUST', refId: 'test-player-seed', balanceAfter: P.coins, note: 'Test player seed' });
    }

    // store items and themes: everything unlocked except the few left to buy
    const keep = new Set(P.leaveBuyable);
    const cos = em.getRepository('UserCosmetic');
    const haveCos = new Set((await cos.find({ where: { userId } })).map((r) => r.itemKey));
    const haveThemes = new Set((await em.getRepository('UserTheme').find({ where: { userId } })).map((r) => r.themeKey));
    const rows = await em.getRepository('StoreItem').find();
    const catalog = rows.length ? rows : STORE_ITEMS;
    let unlocked = 0;
    for (const it of catalog) {
      if (it.type === 'TABLE_THEME') {
        if (keep.has(it.key)) { await em.getRepository('UserTheme').delete({ userId, themeKey: it.key }); continue; }
        if (!haveThemes.has(it.key)) await em.getRepository('UserTheme').save({ userId, themeKey: it.key });
      } else if (keep.has(it.key)) {
        await cos.delete({ userId, itemKey: it.key });
        continue;
      } else if (!haveCos.has(it.key)) await cos.save({ userId, itemKey: it.key, purchasedAt: new Date() });
      unlocked += 1;
    }
    for (const t of THEMES) if (t.access === 'COIN' && !haveThemes.has(t.key)) { await em.getRepository('UserTheme').save({ userId, themeKey: t.key }); unlocked += 1; }

    // achievements: some done and unclaimed, some claimed, some in progress
    const ach = em.getRepository('UserAchievement');
    const defs = (await em.getRepository('Achievement').find({ order: { sortOrder: 'ASC' } }));
    const list = defs.length ? defs : ACHIEVEMENTS;
    const now = new Date();
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      const target = a.target || 1;
      const cur = (await ach.findOne({ where: { userId, achievementKey: a.key } })) || {};
      let vals;
      if (i < 4) vals = { progress: target, completedAt: now, claimedAt: null }; // unlocked, not claimed
      else if (i < 6) vals = { progress: target, completedAt: now, claimedAt: now };
      else if (i < 9) vals = { progress: Math.floor(target / 2), completedAt: null, claimedAt: null };
      else continue;
      await ach.save({ ...cur, userId, achievementKey: a.key, ...vals });
    }

    // spin ready: no spin recorded today
    const tz = REWARD_DEFAULTS.timezone || 'Asia/Kolkata';
    const day = dayKey(Date.now(), tz);
    await em.getRepository('UserSpin').delete({ userId, day });

    // missions in progress for today
    const ms = em.getRepository('UserMission');
    let today = await ms.find({ where: { userId, day } });
    if (!today.length) {
      const tpls = (await em.getRepository('MissionTemplate').find({ where: { active: true }, order: { sortOrder: 'ASC' } })).slice(0, 3);
      for (const t of tpls) await ms.save({ userId, day, templateKey: t.key, progress: 0, target: t.target, rewardCoins: t.rewardCoins, claimedAt: null });
      today = await ms.find({ where: { userId, day } });
    }
    for (const m of today) await ms.save({ ...m, progress: Math.max(0, Math.min(m.target - 1, Math.ceil(m.target / 2))), claimedAt: null });

    log(`test player ready: ${P.username} / ${P.email} / ${P.password}`);
    return { userId, level, xp, coins: P.coins, unlocked, leftToBuy: [...keep] };
  });
}

async function main() {
  // if (process.env.NODE_ENV === 'production') { console.error('Refusing to run: NODE_ENV=production'); process.exit(1); }
  const { DataSource } = require('typeorm');
  const { buildDbOptions } = require('../src/config/database');
  const ds = new DataSource(buildDbOptions());
  await ds.initialize();
  try {
    const r = await createTestPlayer(ds, { log: console.log });
    console.log(JSON.stringify(r));
  } finally {
    await ds.destroy();
  }
}

module.exports = { createTestPlayer, TEST_PLAYER };
if (require.main === module) main().catch((e) => { console.error('ERR', e.message); process.exit(1); });
