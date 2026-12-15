'use strict';
const { boot, registerUser, api, adminLogin, connect, emit, waitFor, sleep, uid } = require('./helpers');
const { SettingsService } = require('../../src/modules/settings');

let ctx;
beforeAll(async () => { ctx = await boot({ ROUND_DELAY_MS: '50' }); });
afterAll(async () => { if (ctx) await ctx.close(); });

async function fourHumans(roomBody) {
  const users = [];
  for (let i = 0; i < 4; i++) users.push(await registerUser(ctx, 'var'));
  const socks = await Promise.all(users.map((u) => connect(ctx, u.token)));
  await ctx.app.get(SettingsService).set('game.settings', { turnTimeoutSeconds: 600, doubleTimeoutSeconds: 600 });
  const room = (await api(ctx, users[0]).post('/rooms', { name: 'variant', robotsAllowed: false, ...roomBody })).body.data;
  for (let i = 1; i < 4; i++) await api(ctx, users[i]).post(`/rooms/${room.id}/join`);
  for (const u of users) await api(ctx, u).post(`/rooms/${room.id}/ready`, { ready: true });
  const gameId = (await api(ctx, users[0]).get(`/rooms/${room.id}`)).body.data.gameId;
  const state = async (u) => (await api(ctx, u).get(`/games/${gameId}/state`)).body.data;
  const bySeat = {};
  for (const u of users) bySeat[(await state(u)).mySeat] = u;
  return { users, socks, gameId, state, bySeat, room };
}
// seat 1 opens (dealer 0): bid 16, everyone else passes => seat 1 is declarer
async function auction(g) {
  await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/bid`, { amount: 16, actionId: uid() });
  for (const seat of [2, 3, 0]) await api(ctx, g.bySeat[seat]).post(`/games/${g.gameId}/pass`, { actionId: uid() });
}
const seatSock = (g, seat) => g.socks[g.users.indexOf(g.bySeat[seat])];

test('room variant presets need the admin switch; GET /rules works for participants only', async () => {
  const u = await registerUser(ctx, 'pre');
  await ctx.app.get(SettingsService).set('game.settings', { allowRoomVariants: false });
  let r = await api(ctx, u).post('/rooms', { name: 'xx', variant: 'JOKER' });
  expect(r.status).toBe(403);
  expect(r.body.code).toBe('VARIANT_NOT_ALLOWED');
  r = await api(ctx, u).post('/rooms', { name: 'xx', variant: 'BOGUS' });
  expect(r.status).toBe(400);
  await ctx.app.get(SettingsService).set('game.settings', { allowRoomVariants: true });
  r = await api(ctx, u).post('/rooms', { name: 'okay', variant: 'JOKER' });
  expect(r.status).toBe(201);
  expect(r.body.data.variant).toBe('JOKER');
});

test('7th card: trump from the declarer 7th card, private to the declarer, four-socket sync, reconnection', async () => {
  await ctx.app.get(SettingsService).set('game.settings', { allowRoomVariants: true });
  const g = await fourHumans({ variant: 'SEVENTH_CARD' });
  const rules = (await api(ctx, g.users[0]).get(`/games/${g.gameId}/rules`)).body.data;
  expect(rules).toMatchObject({ variant: 'SEVENTH_CARD', seventhCardMode: true, jokerMode: false, standardMode: false });
  const outsider = await registerUser(ctx, 'out');
  expect((await api(ctx, outsider).get(`/games/${g.gameId}/rules`)).status).toBe(403);
  await auction(g);
  let st = await g.state(g.bySeat[1]);
  expect(st.phase).toBe('TRUMP_SELECTION');
  // unauthorized: a non-declarer cannot choose a suit or the 7th card
  let r = await api(ctx, g.bySeat[2]).post(`/games/${g.gameId}/seventh-card`, { actionId: uid() });
  expect(r.status).toBe(400); expect(r.body.code).toBe('NOT_DECLARER');
  r = await api(ctx, g.bySeat[3]).post(`/games/${g.gameId}/trump`, { suit: 'H', actionId: uid() });
  expect(r.body.code).toBe('NOT_DECLARER');
  const bad = await emit(seatSock(g, 2), 'trump:select', { gameId: g.gameId, mode: 'SEVENTH_CARD', actionId: uid() });
  expect(bad).toMatchObject({ success: false, code: 'NOT_DECLARER' });
  expect(await emit(seatSock(g, 1), 'trump:select', { actionId: uid(), mode: 'SEVENTH_CARD' })).toMatchObject({ success: false, code: 'INVALID_GAME_ID' });
  // declarer chooses the 7th card option: the pick phase opens, slots go only to the declarer
  const ack = await emit(seatSock(g, 1), 'seventh-card:select', { gameId: g.gameId, actionId: uid() });
  expect(ack.success).toBe(true);
  const slots = await waitFor(seatSock(g, 1), 'seventh-card:slots');
  expect(slots).toMatchObject({ gameId: g.gameId, slots: 4 });
  for (const seat of [0, 2, 3]) expect(seatSock(g, seat).log.some((l) => l.event === 'seventh-card:slots')).toBe(false);
  st = await g.state(g.bySeat[1]);
  expect(st.phase).toBe('SEVENTH_CARD_PICK');
  expect(st.seventhCard).toMatchObject({ phase: 'PICK', slots: 4, canPick: true });
  const v0 = await g.state(g.bySeat[2]);
  expect(v0.seventhCard.slots).toBeUndefined();
  // reconnect during the pick restores the pick popup state
  const reP = await connect(ctx, g.bySeat[1].token);
  const rsP = await waitFor(reP, 'reconnectState');
  expect(rsP.phase).toBe('SEVENTH_CARD_PICK');
  expect(rsP.seventhCard).toMatchObject({ phase: 'PICK', slots: 4, canPick: true });
  reP.close();
  // invalid picks
  r = await api(ctx, g.bySeat[2]).post(`/games/${g.gameId}/seventh-card`, { slot: 0, actionId: uid() });
  expect(r.body.code).toBe('NOT_DECLARER');
  expect(await emit(seatSock(g, 1), 'seventh-card:select', { gameId: g.gameId, slot: 4, actionId: uid() })).toMatchObject({ success: false, code: 'INVALID_SLOT' });
  const pickId = uid();
  const picked = await emit(seatSock(g, 1), 'seventh-card:select', { gameId: g.gameId, slot: 2, actionId: pickId });
  expect(picked.success).toBe(true);
  for (const s of g.socks) await waitFor(s, 'trump:selected');
  for (const s of g.socks) await waitFor(s, 'seventh-card:selected', (p) => p.picked === true);
  expect((await emit(seatSock(g, 1), 'seventh-card:select', { gameId: g.gameId, slot: 2, actionId: pickId })).code).toBe('DUPLICATE_ACTION');
  expect((await emit(seatSock(g, 1), 'seventh-card:select', { gameId: g.gameId, slot: 1, actionId: uid() })).success).toBe(false);
  const dec = await g.state(g.bySeat[1]);
  const card = dec.seventhCard.card;
  expect(card).toMatch(/^(7|8|9|10|J|Q|K|A)[HDCS]$/);
  expect(dec.seventhCard).toMatchObject({ phase: 'DONE', pickedSlot: 2 });
  expect(dec.trump).toMatchObject({ selected: true, selectionMode: 'SEVENTH_CARD', suit: card.slice(-1) });
  expect(dec.myCards).toContain(card);
  for (const seat of [0, 2, 3]) {
    const v = await g.state(g.bySeat[seat]);
    expect(v.seventhCard).toMatchObject({ enabled: true, selected: true, status: 'HIDDEN', pickedSlot: 2 });
    expect(v.seventhCard.card).toBeUndefined();
    expect(v.trump.suit).toBeUndefined();
    const evs = seatSock(g, seat).log.filter((l) => /^(trump:selected|trumpSelected|seventh-card:selected)$/.test(l.event));
    expect(evs.length).toBeGreaterThan(0);
    evs.forEach((e) => { expect(e.payload.card).toBeUndefined(); expect(e.payload.suit).toBeUndefined(); });
  }
  const priv = seatSock(g, 1).log.filter((l) => l.event === 'seventh-card:selected' && l.payload.card);
  expect(priv).toHaveLength(1);
  expect(priv[0].payload).toMatchObject({ card, suit: card.slice(-1) });
  // reconnection restores the selection state (declarer sees the card, others do not)
  const re = await connect(ctx, g.bySeat[1].token);
  const rs = await waitFor(re, 'reconnectState');
  expect(rs.seventhCard).toMatchObject({ selected: true, status: 'HIDDEN', card });
  expect(rs.phase).toBe('DOUBLING');
  const re2 = await connect(ctx, g.bySeat[3].token);
  const rs2 = await waitFor(re2, 'reconnectState');
  expect(rs2.seventhCard.card).toBeUndefined();
  r = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/seventh-card`, { slot: 0, actionId: uid() });
  expect(r.status).toBe(400);
  const round = await ctx.ds.getRepository('GameRound').findOne({ where: { gameId: g.gameId, roundNumber: 1 } });
  expect(round).toMatchObject({ trumpSelectionMode: 'SEVENTH_CARD', seventhCardEnabled: true, trumpSuit: card.slice(-1) });
  expect(round.selectedSeventhCard).toMatchObject({ card, status: 'HIDDEN', pickedSlot: 2 });
  // the slot -> card mapping is never exposed in any socket payload
  for (const s of g.socks) expect(JSON.stringify(s.log)).not.toContain('slotMap');  // admin sees status, never the card while the game is live
  const admin = await adminLogin(ctx);
  const detail = (await ctx.http.get(`/api/admin/games/${g.gameId}`).set(admin.auth)).body.data;
  expect(detail.variant).toBe('SEVENTH_CARD');
  expect(detail.rounds[0].seventhCard).toEqual({ status: 'HIDDEN', pickedSlot: 2 });
  expect(JSON.stringify(detail)).not.toContain(`"card":"${card}"`);
  for (const s of [re, re2]) s.close();
}, 60000);

test('standard room: the 7th card option is rejected', async () => {
  await ctx.app.get(SettingsService).set('game.settings', { allowRoomVariants: false });
  const g = await fourHumans({});
  await auction(g);
  const r = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/seventh-card`, { actionId: uid() });
  expect(r.status).toBe(400);
  expect(r.body.code).toBe('SEVENTH_CARD_DISABLED');
  expect((await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/joker-pick`, { slot: 0, actionId: uid() })).body.code).toBe('JOKER_PICK_DISABLED');
  const ok = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/trump`, { suit: 'S', actionId: uid() });
  expect(ok.status).toBe(200);
  const st = await g.state(g.bySeat[1]);
  expect(st.rules.variant).toBe('STANDARD');
  expect(st.trump.selectionMode).toBe('SUIT');
  expect((await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/trump`, { suit: 'H', actionId: uid() })).status).toBe(400); // duplicate
}, 60000);

test('joker pick: JOKER_PICK phase, declarer-only, public hit/miss, snapshot survives admin edits, reconnection', async () => {
  const admin = await adminLogin(ctx);
  const profs = (await ctx.http.get('/api/admin/settings/rule-profiles').set(admin.auth)).body.data;
  const std = profs.find((p) => p.isDefault);
  const putCfg = (config) => ctx.http.put('/api/admin/settings/rule-profiles').set(admin.auth).send({ id: std.id, name: std.name, isDefault: true, config });
  expect((await putCfg({ ...std.config, jokerMode: true, jokerPick: true, jokerCount: 2, jokerPoints: 1, standardMode: false })).status).toBe(200);
  const bogus = await putCfg({ ...std.config, jokerCount: 5 });
  expect(bogus.status).toBe(400);
  await ctx.app.get(SettingsService).set('game.settings', { allowRoomVariants: false });
  const g = await fourHumans({});
  await auction(g);
  expect((await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/trump`, { suit: 'D', actionId: uid() })).status).toBe(200);
  // admin changes the profile back while the match is running: the active match keeps its snapshot
  expect((await putCfg(std.config)).status).toBe(200);
  const st = await g.state(g.bySeat[1]);
  expect(st.phase).toBe('JOKER_PICK');
  expect(st.currentTurnSeat).toBe(1);
  expect(st.jokerPick).toMatchObject({ enabled: true, status: 'OPEN', canPick: true, pickedSlot: null, slots: 4 });
  expect((await g.state(g.bySeat[2])).jokerPick.canPick).toBe(false);
  // reconnection restores the popup state
  const re = await connect(ctx, g.bySeat[1].token);
  const rs = await waitFor(re, 'reconnectState');
  expect(rs).toMatchObject({ phase: 'JOKER_PICK' });
  expect(rs.jokerPick.canPick).toBe(true);
  // validation
  let r = await api(ctx, g.bySeat[2]).post(`/games/${g.gameId}/joker-pick`, { slot: 1, actionId: uid() });
  expect(r.status).toBe(400); expect(r.body.code).toBe('NOT_DECLARER');
  r = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/joker-pick`, { slot: 4, actionId: uid() });
  expect(r.status).toBe(400);
  r = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/play-card`, { card: st.myCards[0], actionId: uid() });
  expect(r.body.code).toBe('INVALID_PHASE');
  const before = st.myCards.slice();
  const ack = await emit(seatSock(g, 1), 'joker:pick', { gameId: g.gameId, slot: 2, actionId: uid() });
  expect(ack.success).toBe(true);
  for (const s of g.socks) await waitFor(s, 'joker:selected');
  for (const s of g.socks) await waitFor(s, 'joker:status');
  for (const seat of [0, 2, 3]) {
    seatSock(g, seat).log.filter((l) => l.event === 'joker:selected').forEach((l) => {
      expect(l.payload).toMatchObject({ slot: 2 });
      expect(l.payload.joker).toBeUndefined();
      expect(l.payload.swappedCard).toBeUndefined();
    });
    expect(JSON.stringify(seatSock(g, seat).log.filter((l) => l.event === 'joker:status'))).not.toMatch(/swappedCard/);
  }
  const after = await g.state(g.bySeat[1]);
  expect(after.jokerPick.pickedSlot).toBe(2);
  if (after.jokerPick.hit) {
    expect(after.myCards.some((c) => c.startsWith('JK'))).toBe(true);
    expect(before).toContain(after.jokerPick.swappedCard);
    expect(after.myCards).toHaveLength(8);
    expect(seatSock(g, 1).log.some((l) => l.event === 'joker:selected' && l.payload.joker)).toBe(true);
  } else {
    expect(after.myCards.sort()).toEqual(before.sort());
  }
  // duplicate pick rejected, DOUBLING follows
  r = await api(ctx, g.bySeat[1]).post(`/games/${g.gameId}/joker-pick`, { slot: 0, actionId: uid() });
  expect(r.status).toBe(400);
  expect(after.phase).toBe('DOUBLING');
  // snapshot: the match still plays with the joker rules although the default profile is standard again
  const rules = (await api(ctx, g.bySeat[0]).get(`/games/${g.gameId}/rules`)).body.data;
  expect(rules).toMatchObject({ jokerMode: true, jokerPick: true, jokerCount: 2, jokerPoints: 1 });
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: g.gameId } });
  expect(game).toMatchObject({ variant: 'JOKER', jokerEnabled: true, jokerCount: 2, jokerPoints: 1 });
  expect(game.gameRulesConfig.jokerPick).toBe(true);
  const round = await ctx.ds.getRepository('GameRound').findOne({ where: { gameId: g.gameId, roundNumber: 1 } });
  expect(round.selectedJoker).toMatchObject({ slot: 2, hit: after.jokerPick.hit });
  const detail = (await ctx.http.get(`/api/admin/games/${g.gameId}`).set(admin.auth)).body.data;
  expect(detail.rounds[0].jokerPick).toEqual({ slot: 2, hit: after.jokerPick.hit });
  expect(JSON.stringify(detail)).not.toMatch(/swappedCard/);
  re.close();
}, 60000);

test('a joker-pick turn that times out is auto-picked; robots play full variant matches over the server path', async () => {
  const admin = await adminLogin(ctx);
  const profs = (await ctx.http.get('/api/admin/settings/rule-profiles').set(admin.auth)).body.data;
  const std = profs.find((p) => p.isDefault);
  const putCfg = (config) => ctx.http.put('/api/admin/settings/rule-profiles').set(admin.auth).send({ id: std.id, name: std.name, isDefault: true, config });
  await putCfg({ ...std.config, jokerMode: true, jokerPick: true, seventhCardMode: true, standardMode: false });
  await ctx.app.get(SettingsService).set('game.settings', { turnTimeoutSeconds: 1, doubleTimeoutSeconds: 1, roundDelayMs: 50, allowRoomVariants: false });
  const u = await registerUser(ctx, 'tmo');
  const s = await connect(ctx, u.token);
  const done = waitFor(s, 'gameCompleted', () => true, 170000);
  const res = await api(ctx, u).post('/rooms', { name: 'auto', mode: 'QUICK', robotsAllowed: true });
  const gameId = res.body.data.gameId;
  const completed = await done;
  await putCfg(std.config);
  expect(completed.rounds.length).toBeGreaterThanOrEqual(3);
  expect(s.log.some((l) => l.event === 'joker:selected')).toBe(true);
  const rounds = s.log.filter((l) => l.event === 'round:completed').map((l) => l.payload);
  expect(rounds.length).toBe(completed.rounds.length);
  expect(s.log.filter((l) => l.event === 'trick:winner').length).toBeGreaterThanOrEqual(48);
  const rows = await ctx.ds.getRepository('GameRound').find({ where: { gameId }, order: { roundNumber: 'ASC' } });
  rows.forEach((r) => expect(r.selectedJoker).toBeTruthy());
  const game = await ctx.ds.getRepository('Game').findOne({ where: { id: gameId } });
  expect(game.status).toBe('COMPLETED');
  await sleep(10);
}, 200000);
