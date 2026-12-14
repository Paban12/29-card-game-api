'use strict';

const { E, seededRng, PLAYERS, playRobotMatch, skipDoubling } = require('./helpers');

const noDouble = { enableDouble: false };
const mk = (profile, seed = 1, extra = {}) => {
  const rng = seededRng(seed);
  return { rng, s: E.createGame({ players: PLAYERS, profile: { ...noDouble, ...profile }, dealerSeat: 0, rng, ...extra }) };
};
// bid 16 with the opening seat, everyone else passes; returns state in TRUMP_SELECTION
function toTrump(profile, seed = 1) {
  const { rng, s: s0 } = mk(profile, seed);
  let s = s0;
  const opener = s.turnSeat;
  s = E.placeBid(s, opener, 16).state;
  while (s.phase === 'BIDDING') s = E.passBid(s, s.bidding.turnSeat).state;
  s = E.completeAuction(s, rng).state;
  return { s, rng, declarer: opener };
}
// Build a deterministic PLAYING state by hand
function playing(profile, hands, { trump = 'H', revealed = true, lead = 0, seventh = null } = {}) {
  const { s } = mk(profile);
  const st = JSON.parse(JSON.stringify(s));
  st.phase = 'GAME_PLAYING';
  st.hands = hands;
  st.trump = { ...st.trump, suit: trump, revealed, declarerSeat: 0 };
  st.declarerSeat = 0;
  st.currentTrick = { leadSeat: lead, plays: [], revealedBy: null };
  st.turnSeat = lead;
  st.seventhCard = seventh;
  return st;
}
const filler = (n) => ['8D', '7D', '8C', 'KD', '10C', 'QD', 'QC', 'KC'].slice(0, n);

describe('standard mode unchanged', () => {
  test('defaults: variants off, deck has 7C/7S and no jokers', () => {
    const p = E.resolveProfile({});
    expect(p.standardMode).toBe(true);
    expect(p.seventhCardMode).toBe(false);
    expect(p.jokerMode).toBe(false);
    const d = E.createDeck(p);
    expect(d).toHaveLength(32);
    expect(d).toContain('7C');
    expect(d.some(E.isJoker)).toBe(false);
  });
  test('standardMode:true forces variants off', () => {
    const p = E.resolveProfile({ standardMode: true, jokerMode: true, seventhCardMode: true, jokerPick: true });
    expect(p.jokerMode || p.seventhCardMode || p.jokerPick).toBe(false);
  });
  test('seventh card choice rejected when mode off; jokerPick needs jokerMode', () => {
    const { s, declarer } = toTrump({});
    expect(() => E.selectTrump(s, declarer, 'SEVENTH_CARD')).toThrow(/not enabled/);
    expect(E.resolveProfile({ jokerPick: true }).jokerPick).toBe(false);
  });
});

describe('trump selection', () => {
  test('declarer picks a suit; selectionMode persisted; hidden from others', () => {
    const { s, declarer } = toTrump({});
    const r = E.selectTrump(s, declarer, 'D');
    expect(r.state.trump.suit).toBe('D');
    expect(r.state.trump.selectionMode).toBe('SUIT');
    expect(E.getPlayerGameState(r.state, declarer).trump.suit).toBe('D');
    expect(E.getPlayerGameState(r.state, (declarer + 1) % 4).trump.suit).toBeUndefined();
    expect(E.getPublicGameState(r.state).trump.suit).toBeUndefined();
  });
  test('unauthorized, invalid and duplicate selections are rejected', () => {
    const { s, declarer } = toTrump({});
    expect(() => E.selectTrump(s, (declarer + 1) % 4, 'H')).toThrow(/Only the declarer/);
    expect(() => E.selectTrump(s, declarer, 'X')).toThrow(/Invalid suit/);
    const done = E.selectTrump(s, declarer, 'H').state;
    expect(() => E.selectTrump(done, declarer, 'S')).toThrow();
  });
});

describe('7th card mode', () => {
  const profile = { seventhCardMode: true };
  test('choosing 7th card opens SEVENTH_CARD_PICK; picking a slot sets the trump suit; hidden from others', () => {
    const { s, declarer } = toTrump(profile, 7);
    const second = s.stock.slice(declarer * 4, declarer * 4 + 4);
    const r0 = E.selectTrump(s, declarer, { mode: 'SEVENTH_CARD' });
    expect(r0.state.phase).toBe('SEVENTH_CARD_PICK');
    expect(r0.state.trump.suit).toBeNull();
    const r = E.pickSeventhSlot(r0.state, declarer, 2);
    const st = r.state;
    const expected = st.seventhCard.card;
    expect(second).toContain(expected);
    expect(st.trump.selectionMode).toBe('SEVENTH_CARD');
    expect(st.trump.suit).toBe(expected.slice(-1));
    expect(st.seventhCard.status).toBe('HIDDEN');
    expect(st.seventhCard.pickedSlot).toBe(2);
    expect(st.hands[declarer]).toContain(expected);
    const mine = E.getPlayerGameState(st, declarer);
    expect(mine.seventhCard.card).toBe(expected);
    for (let k = 1; k < 4; k++) {
      const v = E.getPlayerGameState(st, (declarer + k) % 4);
      expect(v.seventhCard.card).toBeUndefined();
      expect(v.seventhCard.selected).toBe(true);
      expect(v.trump.suit).toBeUndefined();
      expect(JSON.stringify(v)).not.toContain(`"card":"${expected}"`);
    }
    const pub = r.events.find((e) => e.type === 'seventhCardSelected');
    expect(pub.card).toBeUndefined();
    expect(pub.visibleTo).toBe('all');
    expect(r.events.find((e) => e.type === 'seventhCardPrivate').visibleTo).toBe(declarer);
  });  test('revealed by the normal reveal rules, then visible to everybody', () => {
    const st = playing(profile, [['AS', '9S', ...filler(6)], ['7H', '8H', ...filler(6)], ['KD', ...filler(7)], ['KS', ...filler(7)]], {
      trump: 'H', revealed: false, lead: 0, seventh: { seat: 0, card: '10H', suit: 'H', status: 'HIDDEN' },
    });
    st.hands[0].push('10H');
    let s = E.playCard(st, 0, 'AS').state;
    // seat 1 has no spade -> may reveal
    const r = E.revealTrump(s, 1);
    expect(r.state.seventhCard.status).toBe('REVEALED');
    expect(r.events.some((e) => e.type === 'seventhCardRevealed')).toBe(true);
    expect(E.getPlayerGameState(r.state, 2).seventhCard.card).toBe('10H');
  });
  test('playing a trump card reveals the 7th card', () => {
    const st = playing(profile, [['AS', ...filler(7)], ['7H', ...filler(7)], ['KD', ...filler(7)], ['KS', ...filler(7)]], {
      trump: 'H', revealed: false, lead: 0, seventh: { seat: 0, card: '10H', suit: 'H', status: 'HIDDEN' },
    });
    st.hands[0][1] = '10H';
    st.currentTrick.plays = [];
    const r = E.playCard(st, 0, '10H');
    expect(r.state.seventhCard.status).toBe('REVEALED');
  });
  test('lock rule: declarer cannot play the face-down card before reveal unless it is the last legal card', () => {
    const lockProfile = { seventhCardMode: true, seventhCardLockedUntilReveal: true };
    const st = playing(lockProfile, [['10H', 'AS', ...filler(6)], filler(8), filler(8), filler(8)], {
      trump: 'H', revealed: false, seventh: { seat: 0, card: '10H', suit: 'H', status: 'HIDDEN' },
    });
    expect(E.getLegalCards(st, 0)).not.toContain('10H');
    expect(() => E.playCard(st, 0, '10H')).toThrow(/7th card/);
    const only = playing(lockProfile, [['10H'], filler(1), filler(1), filler(1)], {
      trump: 'H', revealed: false, seventh: { seat: 0, card: '10H', suit: 'H', status: 'HIDDEN' },
    });
    expect(E.getLegalCards(only, 0)).toEqual(['10H']);
    const free = playing({ seventhCardMode: true }, [['10H', 'AS', ...filler(6)], filler(8), filler(8), filler(8)], {
      trump: 'H', revealed: false, seventh: { seat: 0, card: '10H', suit: 'H', status: 'HIDDEN' },
    });
    expect(E.getLegalCards(free, 0)).toContain('10H');
  });
});

describe('joker mode', () => {
  test('deck: 1 joker replaces 7C, 2 jokers also replace 7S, still 32 cards', () => {
    const d1 = E.createDeck(E.resolveProfile({ jokerMode: true }));
    expect(d1).toHaveLength(32);
    expect(d1).toContain('JK1');
    expect(d1).not.toContain('7C');
    expect(d1).toContain('7S');
    const d2 = E.createDeck(E.resolveProfile({ jokerMode: true, jokerCount: 2 }));
    expect(d2).toHaveLength(32);
    expect(d2).toContain('JK2');
    expect(d2).not.toContain('7S');
    expect(new Set(d2).size).toBe(32);
  });
  test('dealing keeps 8 cards per player and total points = 28 + jokers*points + last trick', () => {
    const { rng, s } = mk({ jokerMode: true, jokerCount: 2, jokerPoints: 2 }, 3);
    expect(E.totalPointsInPlay(s)).toBe(28 + 2 * 2 + 1);
    s.hands.forEach((h) => expect(h).toHaveLength(4));
    expect(rng).toBeTruthy();
  });
  const J = (extra) => ({ jokerMode: true, ...extra });
  const trick = (cards, lead = 0) => ({ plays: cards.map((card, i) => ({ seat: (lead + i) % 4, card })) });
  test('joker beats normal cards and trump when jokerHighest', () => {
    const p = E.resolveProfile(J());
    expect(E.determineTrickWinner(trick(['AS', 'JK1', 'JH', '9S']), 'H', p)).toBe(1);
    expect(E.determineTrickWinner(trick(['JS', '9S', 'AS', 'JK1']), 'H', p)).toBe(3);
  });
  test('joker below the highest trump when jokerHighest=false', () => {
    const p = E.resolveProfile(J({ jokerHighest: false }));
    expect(p.jokerTrumpInteraction).toBe('BELOW_TRUMP');
    expect(E.determineTrickWinner(trick(['AS', 'JK1', 'JH', '9S']), 'H', p)).toBe(2); // trump J beats joker
    expect(E.determineTrickWinner(trick(['AS', 'JK1', '9H', '9S']), 'H', p)).toBe(1); // joker beats lower trump
    expect(E.determineTrickWinner(trick(['AS', 'JK1', '8D', 'JS']), 'H', p)).toBe(1); // and non-trump
  });
  test('two jokers: FIRST_PLAYED vs LAST_PLAYED', () => {
    const first = E.resolveProfile(J({ jokerCount: 2 }));
    const last = E.resolveProfile(J({ jokerCount: 2, jokerPriority: 'LAST_PLAYED' }));
    const t = trick(['AS', 'JK2', '9S', 'JK1']);
    expect(E.determineTrickWinner(t, 'H', first)).toBe(1);
    expect(E.determineTrickWinner(t, 'H', last)).toBe(3);
  });
  test('joker lead: next players may play any card, suit is the first non-joker card', () => {
    const profile = J();
    const st = playing(profile, [['JK1', ...filler(7)], ['AS', '9S', ...filler(6)], ['KS', ...filler(7)], ['8H', ...filler(7)]], { trump: 'H' });
    let s = E.playCard(st, 0, 'JK1').state;
    expect(E.getLegalCards(s, 1)).toHaveLength(8); // any card
    s = E.playCard(s, 1, '8D').state; // 1 holds spades but may play anything
    expect(E.leadSuitOf(s.currentTrick.plays)).toBe('D');
    // seat 2 must now follow diamonds if it can
    s.hands[2] = ['QD', 'AS'];
    expect(E.getLegalCards(s, 2)).toEqual(['QD']);
  });
  test('joker never satisfies follow-suit; ANYTIME vs ONLY_WHEN_CANNOT_FOLLOW', () => {
    const hands = [['AS', ...filler(7)], ['JK1', '9S', ...filler(6)], filler(8), filler(8)];
    const any = playing(J(), hands, { trump: 'H' });
    let s = E.playCard(any, 0, 'AS').state;
    expect(E.getLegalCards(s, 1).sort()).toEqual(['9S', 'JK1']);
    const restricted = playing(J({ jokerPlayRestriction: 'ONLY_WHEN_CANNOT_FOLLOW' }), hands, { trump: 'H' });
    s = E.playCard(restricted, 0, 'AS').state;
    expect(E.getLegalCards(s, 1)).toEqual(['9S']);
    expect(() => E.playCard(s, 1, 'JK1')).toThrow(/joker/i);
    // a joker alone does not allow skipping the follow rule for other suits
    expect(() => E.playCard(any.hands[1] && E.playCard(any, 0, 'AS').state, 1, '8D')).toThrow(/follow/i);
    // when the player cannot follow, the joker is fine in restricted mode
    const cant = playing(J({ jokerPlayRestriction: 'ONLY_WHEN_CANNOT_FOLLOW' }), [['AS', ...filler(7)], ['JK1', '8D', ...filler(6)], filler(8), filler(8)], { trump: 'H' });
    s = E.playCard(cant, 0, 'AS').state;
    expect(E.getLegalCards(s, 1)).toContain('JK1');
  });
  test('joker points are counted in trick points', () => {
    const p = E.resolveProfile(J({ jokerPoints: 3 }));
    expect(E.calculateCardPoints('JK1', p)).toBe(3);
    expect(E.calculateCardPoints('JK1', E.resolveProfile({}))).toBe(0);
  });
});

describe('joker pick', () => {
  const profile = { jokerMode: true, jokerPick: true };
  const forced = (values) => { let i = 0; return { randomInt: (min, max) => Math.min(max - 1, Math.max(min, values[i++ % values.length])) }; };
  function toPick(extra = {}) {
    const { s, rng, declarer } = toTrump({ ...profile, ...extra }, 5);
    const st = E.selectTrump(s, declarer, 'H').state;
    return { st, declarer, rng };
  }
  test('phase JOKER_PICK sits between trump/second deal and DOUBLING', () => {
    const { st, declarer } = toPick();
    expect(st.phase).toBe('JOKER_PICK');
    expect(st.turnSeat).toBe(declarer);
    expect(E.createDeck(st.profile)).not.toContain('JK1'); // jokers are not in the deck
    st.hands.forEach((h) => expect(h.some(E.isJoker)).toBe(false));
    const { s, declarer: d2 } = toTrump({ ...profile, enableDouble: true }, 5);
    const st2 = E.selectTrump(s, d2, 'H').state;
    const after = E.pickJoker(st2, d2, 0, forced([0, 1, 2, 3])).state;
    expect(after.phase).toBe('DOUBLING');
  });
  test('hit: declarer swaps lowest non-point card for the joker; swapped card out of play', () => {
    const { st, declarer } = toPick();
    const before = st.hands[declarer].slice();
    // shuffle order [0,1,2,3] -> with randomInt returning 0 the order reverses/rotates; find the hit slot by trying
    let hit = null;
    for (let slot = 0; slot < 4 && !hit; slot++) {
      const r = E.pickJoker(st, declarer, slot, forced([0, 0, 0]));
      if (r.state.jokerPick.hit) hit = { slot, r };
    }
    expect(hit).not.toBeNull();
    const out = hit.r.state.jokerPick.swappedCard;
    const h = hit.r.state.hands[declarer];
    expect(h).toHaveLength(8);
    expect(h).toContain('JK1');
    expect(h).not.toContain(out);
    expect(before).toContain(out);
    expect(E.calculateCardPoints(out, st.profile)).toBe(0);
    expect(hit.r.state.removedCards).toEqual([out]);
    // public event has no card info, private one is for the declarer only
    const pub = hit.r.events.find((e) => e.type === 'jokerSelected');
    expect(pub).toEqual({ type: 'jokerSelected', seat: declarer, slot: hit.slot, hit: true, visibleTo: 'all' });
    expect(hit.r.events.find((e) => e.type === 'jokerPrivate').visibleTo).toBe(declarer);
    // other seats never see the joker or swapped card
    const v = E.getPlayerGameState(hit.r.state, (declarer + 1) % 4);
    expect(v.jokerPick.swappedCard).toBeUndefined();
    expect(v.jokerPick.joker).toBeUndefined();
    expect(v.jokerPick.hit).toBe(true);
    const mine = E.getPlayerGameState(hit.r.state, declarer);
    expect(mine.jokerPick.joker).toBe('JK1');
    expect(mine.jokerPick.swappedCard).toBe(out);
    expect(E.totalPointsInPlay(hit.r.state)).toBe(28 + 1);
  });
  test('miss: nothing changes; invalid/duplicate/unauthorized picks rejected', () => {
    const { st, declarer } = toPick();
    let miss = null;
    for (let slot = 0; slot < 4 && !miss; slot++) {
      const r = E.pickJoker(st, declarer, slot, forced([0, 0, 0]));
      if (!r.state.jokerPick.hit) miss = r;
    }
    expect(miss.state.hands[declarer].some(E.isJoker)).toBe(false);
    expect(miss.state.removedCards).toEqual([]);
    expect(() => E.pickJoker(st, (declarer + 1) % 4, 0)).toThrow(/Only the declarer/);
    expect(() => E.pickJoker(st, declarer, 4)).toThrow(/Slot/);
    expect(() => E.pickJoker(st, declarer, -1)).toThrow(/Slot/);
    expect(() => E.pickJoker(st, declarer, 'x')).toThrow(/Slot/);
    expect(() => E.pickJoker(miss.state, declarer, 1)).toThrow(); // already past JOKER_PICK
    const std = toTrump({}).s;
    expect(() => E.pickJoker(std, std.declarerSeat, 0)).toThrow(/not enabled/);
  });
});

describe('robots across variants: full 6-round matches', () => {
  const variants = {
    standard: {},
    seventh: { seventhCardMode: true, seventhCardLockedUntilReveal: true },
    joker1: { jokerMode: true, jokerPoints: 1 },
    joker2: { jokerMode: true, jokerCount: 2, jokerPoints: 0, jokerHighest: false, jokerPriority: 'LAST_PLAYED', jokerPlayRestriction: 'ONLY_WHEN_CANNOT_FOLLOW' },
    jokerPick: { jokerMode: true, jokerPick: true, jokerCount: 2, jokerPoints: 1 },
    all: { seventhCardMode: true, jokerMode: true, jokerPick: true, enableRedouble: false },
  };
  Object.entries(variants).forEach(([name, profile]) => {
    test(`${name}: matches finish without errors and points match the profile`, () => {
      const diffs = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];
      for (let seed = 1; seed <= 4; seed++) {
        const { match, rounds } = playRobotMatch(seed * 31, diffs, profile);
        expect(match.status).toBe('COMPLETED');
        expect(rounds.length).toBeGreaterThanOrEqual(6);
        rounds.forEach((r) => {
          const res = r.result;
          expect(res.totalPoints).toBe(E.totalPointsInPlay(r));
          expect(res.expectedTotalPoints).toBe(res.totalPoints);
          expect(r.completedTricks).toHaveLength(8);
          if (profile.jokerMode && !profile.jokerPick) {
            const pp = E.resolveProfile(profile);
            expect(res.totalPoints).toBe(28 + pp.jokerCount * pp.jokerPoints + 1);
          }
          if (!profile.jokerMode && !profile.seventhCardMode) expect(res.totalPoints).toBe(29);
        });
      }
    });
  });
  test('double/redouble multipliers still apply with variants', () => {
    const { match } = playRobotMatch(11, ['HARD', 'HARD', 'HARD', 'HARD'], { jokerMode: true, seventhCardMode: true, enableDouble: true });
    match.history.forEach((h) => {
      const m = h.result.multiplier;
      expect([1, 2, 4]).toContain(m);
      const d = h.result.gamePointsDelta;
      const dt = h.result.declarerTeam;
      expect(Math.abs(d[dt])).toBe(m);
      expect(d[dt === 'A' ? 'B' : 'A']).toBe(0);
    });
  });
  test('redouble disabled: a double locks the multiplier at x2', () => {
    const { s, declarer, rng } = toTrump({ enableDouble: true, enableRedouble: false });
    let st = E.selectTrump(s, declarer, 'H').state;
    expect(st.phase).toBe('DOUBLING');
    const opp = (declarer + 1) % 4;
    st = E.double(st, opp).state;
    expect(st.phase).toBe('GAME_PLAYING');
    expect(st.doubling.multiplier).toBe(2);
    expect(rng).toBeTruthy();
    expect(skipDoubling(st).phase).toBe('GAME_PLAYING');
  });
});
