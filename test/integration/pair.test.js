'use strict';
const { boot, registerUser, connect, emit, waitFor, sleep, decideHuman, uid } = require('./helpers');

let ctx;
beforeAll(async () => { ctx = await boot(); });
afterAll(async () => { if (ctx) await ctx.close(); });

const EVENT = { decline: 'declineDouble', bid: 'placeBid', pass: 'passBid', trump: 'selectTrump' };

// Plays bidding / trump / doubling for a human, but never plays a card (the test stops at GAME_PLAYING).
function playUntilCards(s) {
  const seen = new Set();
  s.on('gameState', async (view) => {
    if (view.status !== 'PLAYING' || view.phase === 'GAME_PLAYING' || view.currentTurnSeat !== view.mySeat) return;
    const key = [view.roundNumber, view.phase, view.bidding.history.length, view.doubling ? view.doubling.state : ''].join(':');
    if (seen.has(key)) return;
    seen.add(key);
    const a = decideHuman(view);
    const payload = { gameId: view.gameId, actionId: uid() };
    if (a.type === 'bid') payload.amount = a.amount;
    if (a.type === 'trump') payload.suit = a.suit;
    await emit(s, EVENT[a.type], payload).catch(() => {});
  });
}

test('10 pair:declare reaches all 4 clients, duplicate rejected, state restored on reconnect, persisted', async () => {
  const users = []; const socks = [];
  for (let i = 0; i < 4; i++) {
    const u = await registerUser(ctx, 'pr');
    const s = await connect(ctx, u.token);
    playUntilCards(s);
    users.push(u); socks.push(s);
  }
  const created = await emit(socks[0], 'createRoom', { name: 'Pair', mode: 'NORMAL', robotsAllowed: false, actionId: uid() });
  const roomId = created.data.id;
  for (let i = 1; i < 4; i++) await emit(socks[i], 'joinRoom', { roomId, actionId: uid() });
  const playing = waitFor(socks[0], 'gameState', (v) => v.phase === 'GAME_PLAYING');
  for (let i = 0; i < 4; i++) await emit(socks[i], 'playerReady', { roomId, ready: true });
  const view0 = await playing;
  const gameId = view0.gameId;
  const declarerSeat = view0.trump.declarerSeat;
  const seatOf = (i) => (i === 0 ? view0.mySeat : null);
  void seatOf;
  // which socket is which seat
  const games = ctx.app.get(require('../../src/modules/game').GameService);
  const game = await games.load(gameId);
  const snap = game.snapshot;
  const sockOfSeat = (seat) => socks[users.findIndex((u) => u.id === snap.match.players[seat].userId)];
  const declarerSock = sockOfSeat(declarerSeat);
  const suit = snap.engine.trump.suit;

  // nobody holds a pair yet unless dealt: rejected with a clear error for a seat that does not hold it
  const nonHolder = [0, 1, 2, 3].find((s) => !(snap.engine.dealtHands[s].includes('K' + suit) && snap.engine.dealtHands[s].includes('Q' + suit)) && s !== declarerSeat);
  const rej = await emit(sockOfSeat(nonHolder), 'pair:declare', { gameId, actionId: uid() });
  expect(rej.success).toBe(false);
  expect(rej.code).toBe('NO_TRUMP_PAIR');

  // give the declarer the pair (fixture), then declare
  snap.engine.dealtHands = snap.engine.dealtHands.map((h) => h.filter((c) => c !== 'K' + suit && c !== 'Q' + suit));
  snap.engine.dealtHands[declarerSeat][0] = 'K' + suit;
  snap.engine.dealtHands[declarerSeat][1] = 'Q' + suit;
  await ctx.ds.getRepository('Game').update({ id: gameId }, { snapshot: snap });
  const view = await emit(declarerSock, 'requestState', { gameId });
  expect(view.data.canDeclarePair).toBe(true);

  const ack = await emit(declarerSock, 'pair:declare', { gameId, actionId: uid() });
  expect(ack.success).toBe(true);
  const bid = snap.engine.contract.amount;
  const adjusted = Math.max(16, bid - 4);
  for (const s of socks) {
    const ev = await waitFor(s, 'pair:declared', () => true, 10000);
    expect(ev).toMatchObject({ hasTrumpPair: true, pairOwnerTeam: snap.engine.contract.teamId, originalBid: bid, adjustedBid: adjusted, pairAdjustment: adjusted - bid, declaredBySeat: declarerSeat });
    expect(ev).not.toHaveProperty('dealtHands');
  }
  // duplicate: rejected, no double adjustment
  const dup = await emit(declarerSock, 'pair:declare', { gameId, actionId: uid() });
  expect(dup.success).toBe(false);
  expect(dup.code).toBe('PAIR_ALREADY_DECLARED');
  await sleep(50);
  const after = (await games.load(gameId)).snapshot.engine.contract;
  expect(after).toMatchObject({ originalBid: bid, amount: bid, adjustedBid: adjusted });
  const row = await ctx.ds.getRepository('GameRound').findOne({ where: { gameId, roundNumber: 1 } });
  expect(row.pairInfo).toMatchObject({ hasTrumpPair: true, originalBid: bid, adjustedBid: adjusted, declaredBySeat: declarerSeat });

  // reconnect restores the pair state
  const idx = socks.indexOf(declarerSock);
  declarerSock.close();
  const again = await connect(ctx, users[idx].token);
  const rs = await waitFor(again, 'reconnectState', (v) => !!v.gameId, 10000);
  expect(rs.pair).toMatchObject({ hasTrumpPair: true, originalBid: bid, adjustedBid: adjusted, pairOwnerTeam: snap.engine.contract.teamId });
  expect(rs.canDeclarePair).toBe(false);
  expect(rs.contract).toMatchObject({ originalBid: bid, adjustedBid: adjusted, pairAdjustment: adjusted - bid });
}, 120000);
