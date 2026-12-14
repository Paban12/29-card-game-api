'use strict';
const { boot, registerUser, api, adminLogin, connect, waitFor } = require('./helpers');
const { WalletService, DailyRewardService, ProgressionService, GameRewardsService, xpForLevel, levelFromXp } = require('../../src/modules/rewards');

let ctx; let wallet; let daily; let prog; let gameRewards;
beforeAll(async () => {
  ctx = await boot();
  const get = (c) => ctx.app.get(c, { strict: false });
  wallet = get(WalletService); daily = get(DailyRewardService); prog = get(ProgressionService); gameRewards = get(GameRewardsService);
});
afterAll(async () => { if (ctx) await ctx.close(); });

const DAY = 86400000;
const balanceOf = async (u) => (await api(ctx, u).get('/wallet')).body.data.balance;

describe('wallet ledger', () => {
  test('signup bonus is credited once and wallet endpoints respond', async () => {
    const u = await registerUser(ctx, 'wal');
    const w = await api(ctx, u).get('/wallet');
    expect(w.status).toBe(200);
    expect(w.body.data.balance).toBe(500);
    const t = await api(ctx, u).get('/wallet/transactions?page=1');
    expect(t.body.meta.total).toBe(1);
    expect(t.body.data[0]).toMatchObject({ type: 'SIGNUP_BONUS', amount: 500, balanceAfter: 500 });
    await wallet.ensure(u.id);
    expect(await balanceOf(u)).toBe(500);
  });

  test('credit is idempotent per (user,type,refId) and balance never goes negative', async () => {
    const u = await registerUser(ctx, 'led');
    const a = await wallet.credit(u.id, 40, 'GAME_WIN', 'g-1');
    const b = await wallet.credit(u.id, 40, 'GAME_WIN', 'g-1');
    expect(a.applied).toBe(true);
    expect(b.applied).toBe(false);
    expect(await balanceOf(u)).toBe(540);
    await expect(wallet.credit(u.id, -9999, 'GAME_ENTRY', 'x')).rejects.toMatchObject({ code: 'INSUFFICIENT_COINS' });
    expect(await balanceOf(u)).toBe(540);
    const rows = await ctx.ds.getRepository('CoinTransaction').find({ where: { userId: u.id, type: 'GAME_WIN' } });
    expect(rows).toHaveLength(1);
  });

  test('concurrent credits with the same ref apply once; socket gets walletUpdated', async () => {
    const u = await registerUser(ctx, 'con');
    const s = await connect(ctx, u.token);
    const rs = await Promise.all(Array.from({ length: 6 }, () => wallet.credit(u.id, 25, 'GAME_WIN', 'same')));
    expect(rs.filter((r) => r.applied)).toHaveLength(1);
    expect(await balanceOf(u)).toBe(525);
    const ev = await waitFor(s, 'walletUpdated', (p) => p.type === 'GAME_WIN', 5000);
    expect(ev).toMatchObject({ balance: 525, delta: 25 });
  });

  test('admin adjust requires permission, validates, audits and updates the ledger', async () => {
    const u = await registerUser(ctx, 'adj');
    const adm = await adminLogin(ctx);
    expect((await ctx.http.post(`/api/admin/users/${u.id}/wallet/adjust`).send({ amount: 10, reason: 'x yz' })).status).toBe(401);
    const bad = await ctx.http.post(`/api/admin/users/${u.id}/wallet/adjust`).set(adm.auth).send({ amount: 0, reason: 'nothing' });
    expect(bad.status).toBe(400);
    const ok = await ctx.http.post(`/api/admin/users/${u.id}/wallet/adjust`).set(adm.auth).send({ amount: 250, reason: 'Goodwill gift' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.balance).toBe(750);
    const neg = await ctx.http.post(`/api/admin/users/${u.id}/wallet/adjust`).set(adm.auth).send({ amount: -5000, reason: 'too much' });
    expect(neg.status).toBe(400);
    expect(neg.body.code).toBe('INSUFFICIENT_COINS');
    const view = await ctx.http.get(`/api/admin/users/${u.id}/wallet`).set(adm.auth);
    expect(view.body.data.balance).toBe(750);
    expect(view.body.data.transactions.map((t) => t.type)).toContain('ADMIN_ADJUST');
    const logs = await ctx.ds.getRepository('AdminActivityLog').find({ where: { action: 'wallet.adjust', entityId: u.id } });
    expect(logs).toHaveLength(1);
  });
});

describe('daily reward', () => {
  test('one claim per calendar day, 7-day streak ladder, reset after a missed day', async () => {
    const u = await registerUser(ctx, 'day');
    const start = Date.parse('2030-03-01T08:00:00Z');
    let now = start;
    daily.clock = () => now;
    try {
      const st = await api(ctx, u).get('/rewards/daily');
      expect(st.body.data).toMatchObject({ canClaim: true, streakDay: 1, todayReward: 50 });
      expect(st.body.data.week).toHaveLength(7);
      const results = await Promise.all([1, 2, 3].map(() => api(ctx, u).post('/rewards/daily/claim')));
      expect(results.filter((r) => r.body.data.claimed)).toHaveLength(1);
      expect(await balanceOf(u)).toBe(550);
      const again = await api(ctx, u).post('/rewards/daily/claim');
      expect(again.body.data).toMatchObject({ claimed: false, alreadyClaimed: true });
      expect((await api(ctx, u).get('/rewards/daily')).body.data.canClaim).toBe(false);
      const expected = [75, 100, 125, 150, 200, 300];
      let total = 550;
      for (let i = 0; i < 6; i++) {
        now += DAY;
        const r = await api(ctx, u).post('/rewards/daily/claim');
        expect(r.body.data).toMatchObject({ claimed: true, streakDay: i + 2, reward: expected[i] });
        total += expected[i];
      }
      expect(await balanceOf(u)).toBe(total);
      const ach = (await api(ctx, u).get('/achievements')).body.data.find((a) => a.key === 'daily_7');
      expect(ach.status).toBe('COMPLETED');
      now += DAY; // day 8 wraps to day 1
      expect((await api(ctx, u).post('/rewards/daily/claim')).body.data).toMatchObject({ streakDay: 1, reward: 50 });
      now += 3 * DAY; // missed days reset the streak
      expect((await api(ctx, u).get('/rewards/daily')).body.data).toMatchObject({ canClaim: true, streakDay: 1 });
    } finally { daily.clock = () => Date.now(); }
  });
});

describe('level / xp', () => {
  test('curve and level-up pay coins and emit levelUp', async () => {
    expect(xpForLevel(1)).toBe(100);
    expect(xpForLevel(2)).toBe(300);
    expect(levelFromXp(99)).toBe(1);
    expect(levelFromXp(100)).toBe(2);
    expect(levelFromXp(300)).toBe(3);
    const u = await registerUser(ctx, 'lvl');
    const s = await connect(ctx, u.token);
    const out = await wallet.run(u.id, (em, c) => prog.addXpTx(em, c, u.id, 320));
    expect(out).toMatchObject({ level: 3, leveledUp: true });
    expect(await balanceOf(u)).toBe(500 + 100 + 150); // 50*2 + 50*3
    const lv = await waitFor(s, 'levelUp', (p) => p.level === 3, 5000);
    expect(lv.reward).toBe(150);
    const me = await api(ctx, u).get('/users/me');
    expect(me.body.data.profile).toMatchObject({ level: 3, xp: 320 });
    await wallet.run(u.id, (em, c) => prog.addXpTx(em, c, u.id, 10));
    expect(await balanceOf(u)).toBe(750);
  });
});

describe('achievements', () => {
  test('progress completes at target, claim pays once and is idempotent', async () => {
    const u = await registerUser(ctx, 'ach');
    const s = await connect(ctx, u.token);
    let list = (await api(ctx, u).get('/achievements')).body.data;
    expect(list.length).toBeGreaterThanOrEqual(16);
    expect((await api(ctx, u).post('/achievements/first_win/claim')).body.code).toBe('ACHIEVEMENT_NOT_COMPLETED');
    await wallet.run(u.id, (em, c) => prog.progressTx(em, c, u.id, 'win_10', 4, 'inc'));
    expect(list.find((a) => a.key === 'win_10').status).toBe('LOCKED');
    list = (await api(ctx, u).get('/achievements')).body.data;
    expect(list.find((a) => a.key === 'win_10')).toMatchObject({ progress: 4, status: 'IN_PROGRESS' });
    await wallet.run(u.id, (em, c) => prog.progressTx(em, c, u.id, 'first_win', 1, 'inc'));
    const ev = await waitFor(s, 'achievementUnlocked', (p) => p.key === 'first_win', 5000);
    expect(ev).toMatchObject({ title: 'First Win', rewardCoins: 100 });
    const [c1, c2] = [await api(ctx, u).post('/achievements/first_win/claim'), await api(ctx, u).post('/achievements/first_win/claim')];
    expect(c1.body.data).toMatchObject({ claimed: true, rewardCoins: 100 });
    expect(c2.body.data).toMatchObject({ claimed: false, alreadyClaimed: true });
    expect(await balanceOf(u)).toBe(600);
    const prof = (await api(ctx, u).get('/users/me')).body.data.profile;
    expect(prof.xp).toBe(40);
    expect((await api(ctx, u).post('/achievements/nope/claim')).status).toBe(404);
  });

  test('admin can list and edit achievements (settings.edit)', async () => {
    const adm = await adminLogin(ctx);
    const list = await ctx.http.get('/api/admin/achievements').set(adm.auth);
    expect(list.body.data.length).toBeGreaterThanOrEqual(16);
    const up = await ctx.http.put('/api/admin/achievements/first_game').set(adm.auth).send({ rewardCoins: 75, title: 'First Match' });
    expect(up.status).toBe(200);
    expect(up.body.data).toMatchObject({ rewardCoins: 75, title: 'First Match' });
    const u = await registerUser(ctx, 'ach2');
    expect((await ctx.http.put('/api/admin/achievements/first_game').set(u.auth).send({ rewardCoins: 1 })).status).toBe(403);
    await ctx.http.put('/api/admin/achievements/first_game').set(adm.auth).send({ rewardCoins: 50, title: 'First Game' });
  });
});

describe('themes', () => {
  test('catalog, insufficient coins rejected, buy once, select persists, level-locked themes', async () => {
    const u = await registerUser(ctx, 'thm');
    const l = (await api(ctx, u).get('/themes')).body.data;
    expect(l.themes.length).toBeGreaterThanOrEqual(6);
    expect(l.selected).toBe('classic-green');
    expect(l.themes.find((t) => t.key === 'classic-green').owned).toBe(true);
    const poor = await api(ctx, u).post('/themes/golden-palace/buy');
    expect(poor.status).toBe(403); // level 5 required
    await wallet.credit(u.id, -400, 'ADMIN_ADJUST', 'spend');
    const broke = await api(ctx, u).post('/themes/crimson-velvet/buy');
    expect(broke.status).toBe(400);
    expect(broke.body.code).toBe('INSUFFICIENT_COINS');
    expect(await balanceOf(u)).toBe(100);
    expect((await api(ctx, u).post('/themes/royal-blue/select')).status).toBe(403);
    await wallet.credit(u.id, 1000, 'ADMIN_ADJUST', 'topup');
    const buy = await api(ctx, u).post('/themes/royal-blue/buy');
    expect(buy.body.data).toMatchObject({ purchased: true, balance: 800 });
    const again = await api(ctx, u).post('/themes/royal-blue/buy');
    expect(again.body.data).toMatchObject({ purchased: false, alreadyOwned: true });
    expect(await balanceOf(u)).toBe(800);
    expect((await api(ctx, u).post('/themes/royal-blue/select')).body.data.selected).toBe('royal-blue');
    expect((await api(ctx, u).get('/themes')).body.data.selected).toBe('royal-blue');
    expect((await api(ctx, u).get('/users/me')).body.data.profile.selectedTheme).toBe('royal-blue');
    expect((await api(ctx, u).post('/themes/midnight-black/select')).status).toBe(403);
    expect((await api(ctx, u).post('/themes/midnight-black/buy')).body.code).toBe('THEME_NOT_PURCHASABLE');
    await wallet.run(u.id, (em, c) => prog.addXpTx(em, c, u.id, 300));
    expect((await api(ctx, u).post('/themes/midnight-black/select')).status).toBe(200);
    expect((await api(ctx, u).post('/themes/unknown/select')).status).toBe(404);
  });
});

describe('match win coins', () => {
  test('GAME_WIN is credited once per game, with xp and achievements', async () => {
    const u = await registerUser(ctx, 'win');
    const other = await registerUser(ctx, 'los');
    const players = [{ seat: 0, userId: u.id, isRobot: false }, { seat: 1, userId: other.id, isRobot: false }, { seat: 2, userId: null, isRobot: true }, { seat: 3, userId: null, isRobot: true }];
    const rounds = Array.from({ length: 6 }, (_, i) => ({ round: i + 1, declarerTeam: 'A', success: true, multiplier: i === 0 ? 2 : 1, bid: i === 1 ? 28 : 17 }));
    const result = { winnerTeam: 'A', draw: false, scoreA: 6, scoreB: -6, rounds };
    const game = { id: 'game-win-1', roomId: null };
    await gameRewards.onMatchFinished(game, players, result);
    await gameRewards.onMatchFinished(game, players, result);
    expect(await balanceOf(u)).toBe(500 + 110 + 100); // + level-up to level 2 (xp 20+30+30+60=140)
    expect(await balanceOf(other)).toBe(500);
    const rows = await ctx.ds.getRepository('CoinTransaction').find({ where: { userId: u.id, type: 'GAME_WIN' } });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(110);
    const list = (await api(ctx, u).get('/achievements')).body.data;
    const status = (k) => list.find((a) => a.key === k).status;
    expect(status('first_game')).toBe('COMPLETED');
    expect(status('first_win')).toBe('COMPLETED');
    expect(status('doubled_win')).toBe('COMPLETED');
    expect(status('bid_28')).toBe('COMPLETED');
    expect(status('shutout')).toBe('COMPLETED');
    expect(status('redoubled_win')).toBe('LOCKED');
    const lv = (await api(ctx, u).get('/users/me')).body.data.profile;
    expect(lv.xp).toBe(20 + 30 + 6 * 5 + 6 * 10);
  });
});
