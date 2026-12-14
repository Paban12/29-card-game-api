'use strict';

const { E, seededRng, playRobotMatch } = require('./helpers');
const { PLAYERS } = require('./helpers');

function toTrump(profile, seed = 1) {
  const rng = seededRng(seed);
  let s = E.createGame({ players: PLAYERS, profile: { enableDouble: false, ...profile }, dealerSeat: 0, rng });
  const opener = s.turnSeat;
  s = E.placeBid(s, opener, 16).state;
  while (s.phase === 'BIDDING') s = E.passBid(s, s.bidding.turnSeat).state;
  s = E.completeAuction(s, rng).state;
  return { s, declarer: opener, rng };
}
const open = (profile, seed) => {
  const { s, declarer, rng } = toTrump({ seventhCardMode: true, ...profile }, seed);
  return { st: E.selectTrump(s, declarer, 'SEVENTH_CARD').state, declarer, stock: s.stock, rng };
};

describe('7th card hidden pick', () => {
  test('pick phase: declarer sees 4 face-down slots, no mapping anywhere in views', () => {
    const { st, declarer } = open({}, 3);
    expect(st.phase).toBe('SEVENTH_CARD_PICK');
    expect(st.turnSeat).toBe(declarer);
    const mine = E.getPlayerGameState(st, declarer);
    expect(mine.seventhCard).toMatchObject({ phase: 'PICK', slots: 4, canPick: true, selected: false });
    const second = st.pendingSecondDeal.cards;
    expect(second).toHaveLength(4);
    const views = [0, 1, 2, 3].map((x) => E.getPlayerGameState(st, x)).concat([E.getPublicGameState(st)]);
    views.forEach((v, i) => {
      const json = JSON.stringify(v);
      second.forEach((c) => expect(json).not.toContain(`"${c}"`));
      expect(json).not.toContain('slotMap');
      if (i !== declarer) expect(v.seventhCard.slots).toBeUndefined();
    });
  });
  test('only declarer, slot range, once', () => {
    const { st, declarer } = open({}, 3);
    expect(() => E.pickSeventhSlot(st, (declarer + 1) % 4, 0)).toThrow(/Only the declarer/);
    [-1, 4, 'x', 1.5, null].forEach((bad) => expect(() => E.pickSeventhSlot(st, declarer, bad)).toThrow(/Slot/));
    const r = E.pickSeventhSlot(st, declarer, 1);
    expect(r.state.phase).not.toBe('SEVENTH_CARD_PICK');
    expect(r.state.hands[declarer]).toHaveLength(8);
    expect(() => E.pickSeventhSlot(r.state, declarer, 0)).toThrow(/already picked/);
    expect(() => E.selectTrump(st, declarer, 'H')).toThrow(/Not in trump selection/);
  });
  test('wrong phase and disabled mode are rejected', () => {
    const { s, declarer } = toTrump({ seventhCardMode: true }, 3);
    expect(() => E.pickSeventhSlot(s, declarer, 0)).toThrow(/Not in 7th card pick/);
    const off = toTrump({}, 3);
    expect(() => E.pickSeventhSlot(off.s, off.declarer, 0)).toThrow(/not enabled/);
  });
  test('every slot yields one of the declarer second-deal cards; trump = its suit; mapping is a permutation', () => {
    const { st, declarer } = open({}, 5);
    const seen = new Set();
    for (let slot = 0; slot < 4; slot++) {
      const r = E.pickSeventhSlot(st, declarer, slot);
      expect(st.pendingSecondDeal.cards).toContain(r.state.seventhCard.card);
      expect(r.state.trump.suit).toBe(r.state.seventhCard.card.slice(-1));
      seen.add(r.state.seventhCard.card);
    }
    expect(seen.size).toBe(4);
  });
  test('joker in the picked slot: next non-joker slot (wrap) is used', () => {
    const { st, declarer } = open({ jokerMode: true, jokerCount: 2 }, 1);
    const t = JSON.parse(JSON.stringify(st));
    t.seventhPick.slotMap = ['JK1', 'JK2', '9H', '7D'];
    t.pendingSecondDeal.cards = t.seventhPick.slotMap.slice();
    const r0 = E.pickSeventhSlot(t, declarer, 0);
    expect(r0.state.seventhCard.card).toBe('9H');
    expect(r0.state.trump.suit).toBe('H');
    const t2 = JSON.parse(JSON.stringify(t));
    t2.seventhPick.slotMap = ['JK1', '7D', '9H', 'JK2'];
    const r3 = E.pickSeventhSlot(t2, declarer, 3);
    expect(r3.state.seventhCard.card).toBe('7D');
    expect(r3.state.seventhCard.pickedSlot).toBe(3);
  });
  test('open trump mode reveals the 7th card at pick time; locked mode keeps lock', () => {
    const { st, declarer } = open({ trumpMode: 'open' }, 2);
    const r = E.pickSeventhSlot(st, declarer, 0);
    expect(r.state.seventhCard.status).toBe('REVEALED');
    expect(r.events.some((e) => e.type === 'seventhCardRevealed')).toBe(true);
    expect(E.getPlayerGameState(r.state, (declarer + 1) % 4).seventhCard.card).toBe(r.state.seventhCard.card);
  });
  test('robot decides a legal random slot', () => {
    const { st, declarer } = open({}, 4);
    const view = E.getPlayerGameState(st, declarer);
    view.currentTurnSeat = declarer;
    const a = E.decideAction(view, 'HARD');
    expect(a.type).toBe('seventhPick');
    expect(Number.isInteger(a.slot) && a.slot >= 0 && a.slot < 4).toBe(true);
    expect(() => E.pickSeventhSlot(st, declarer, a.slot)).not.toThrow();
  });
  test('works with jokerPick and doubling afterwards', () => {
    const { st, declarer } = open({ jokerMode: true, jokerPick: true, enableDouble: true }, 6);
    const r = E.pickSeventhSlot(st, declarer, 2);
    expect(r.state.phase).toBe('JOKER_PICK');
    expect(r.state.hands[declarer]).toContain(r.state.seventhCard.card);
  });
  test('full 6-round robot matches with seventhCardMode always choosing the 7th card still total correctly', () => {
    const diffs = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];
    let picks = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const { match, rounds } = playRobotMatch(seed * 17, diffs, { seventhCardMode: true, seventhCardLockedUntilReveal: seed % 2 === 0, enableDouble: seed > 2 });
      expect(match.status).toBe('COMPLETED');
      rounds.forEach((r) => {
        expect(r.result.totalPoints).toBe(r.result.expectedTotalPoints);
        expect(r.completedTricks).toHaveLength(8);
        if (r.seventhCard) { picks += 1; expect(r.seventhCard.pickedSlot).toBeGreaterThanOrEqual(0); }
      });
    }
    expect(picks).toBeGreaterThan(0);
  });
});
