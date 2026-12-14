'use strict';

const { E, seededRng, PLAYERS, playRobotRound, skipDoubling } = require('./helpers');

const DIFFS = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];
const GAMES_PER_DIFFICULTY = 60;

describe('robots play complete legal games', () => {
  DIFFS.forEach((d, di) => {
    test(`${GAMES_PER_DIFFICULTY} full ${d} games: always legal, 29 total points, 8 tricks`, () => {
      for (let i = 0; i < GAMES_PER_DIFFICULTY; i++) {
        const { state } = playRobotRound(1000 * (di + 1) + i, [d, d, d, d]);
        expect(state.phase).toBe('GAME_COMPLETED');
        expect(state.result.totalPoints).toBe(29);
        expect(state.scores.A.points + state.scores.B.points).toBe(29);
        expect(state.scores.A.tricks + state.scores.B.tricks).toBe(8);
        expect(state.completedTricks).toHaveLength(8);
        expect(state.hands.every((h) => h.length === 0)).toBe(true);
      }
    });
  });

  test('mixed difficulty tables and hand-by-hand legality', () => {
    for (let i = 0; i < 120; i++) {
      const diffs = [0, 1, 2, 3].map((k) => DIFFS[(i + k) % 4]);
      let plays = 0;
      const { state } = playRobotRound(5000 + i, diffs, undefined, (s, seat, view, a) => {
        if (a.type === 'play') {
          plays++;
          expect(view.legalCards).toContain(a.card);
          expect(E.validateCardPlay(s, seat, a.card).valid).toBe(true);
        }
        if (a.type === 'bid') expect(E.validateBid(s, seat, a.amount).valid).toBe(true);
        if (a.type === 'trump') expect(E.validateTrumpSelection(s, seat, a.suit).valid).toBe(true);
      });
      expect(plays).toBe(32);
      expect(state.result.totalPoints).toBe(29);
    }
  });

  test('robots work with open trump, forced bidding, doubling and custom bids', () => {
    const profiles = [
      { trumpMode: 'open' },
      { allPassPolicy: 'forceLastBidder', minBid: 18, maxBid: 24 },
      { enableDouble: true, mustTrumpWhenCannotFollow: true },
      { revealConditions: { declarerAnytime: true }, lastTrickBonus: 2, firstLeader: 'declarer' },
    ];
    profiles.forEach((p, pi) => {
      for (let i = 0; i < 25; i++) {
        const d = DIFFS[(i + pi) % 4];
        const { state } = playRobotRound(9000 + pi * 100 + i, [d, d, d, d], p);
        expect(state.phase).toBe('GAME_COMPLETED');
        expect(state.result.totalPoints).toBe(28 + state.profile.lastTrickBonus);
      }
    });
  });

  test('robots never use information beyond their own view', () => {
    // Decision must be identical when other hands / stock / hidden trump are altered in server state.
    for (let i = 0; i < 40; i++) {
      const diffs = ['MEDIUM', 'HARD', 'EXPERT', 'MEDIUM'];
      playRobotRound(7000 + i, diffs, undefined, (s, seat, view, a) => {
        if (a.type === 'play' || a.type === 'pass' || a.type === 'bid') {
          const tampered = JSON.parse(JSON.stringify(s));
          const others = [0, 1, 2, 3].filter((x) => x !== seat);
          // scramble the other hands (keeping sizes) and hidden trump if the seat does not know it
          const pool = others.flatMap((o) => tampered.hands[o]).reverse();
          others.forEach((o) => {
            tampered.hands[o] = pool.splice(0, tampered.hands[o].length);
          });
          if (tampered.stock.length) tampered.stock = tampered.stock.slice().reverse();
          const v2 = E.getPlayerGameState(tampered, seat);
          expect(v2).toEqual(view);
        }
      });
    }
  });

  test('decideAction validates difficulty and turn', () => {
    const s = E.createGame({ players: PLAYERS, rng: seededRng(4) });
    const seat = s.bidding.turnSeat;
    const v = E.getPlayerGameState(s, seat);
    expect(() => E.decideAction(v, 'GODLIKE')).toThrow(E.GameError);
    const other = E.getPlayerGameState(s, (seat + 1) % 4);
    expect(() => E.decideAction(other, 'EASY')).toThrow(E.GameError);
    expect(['bid', 'pass']).toContain(E.decideAction(v, 'hard').type);
  });

  test('robots pass weak hands and bid on strong hands', () => {
    const mk = (hand) => ({
      phase: 'BIDDING',
      mySeat: 1,
      currentTurnSeat: 1,
      myCards: hand,
      bidding: { currentBid: null, highestBidderSeat: null, nextMinBid: 16, canPass: true },
    });
    expect(E.decideAction(mk(['7H', '8D', 'QC', '7S']), 'MEDIUM').type).toBe('pass');
    const strong = E.decideAction(mk(['JH', '9H', 'AH', '10D']), 'MEDIUM');
    expect(strong.type).toBe('bid');
    expect(strong.amount).toBeGreaterThanOrEqual(16);
  });

  test('robot picks its longest strong suit as trump', () => {
    const v = {
      phase: 'TRUMP_SELECTION',
      mySeat: 1,
      currentTurnSeat: 1,
      myCards: ['JS', '9S', '7S', 'AH'],
    };
    ['EASY', 'MEDIUM', 'HARD', 'EXPERT'].forEach((d) => expect(E.decideAction(v, d)).toEqual({ type: 'trump', suit: 'S' }));
  });

  test('strong robots win a clear majority against EASY robots', () => {
    let strongWins = 0;
    let n = 0;
    for (let i = 0; i < 150; i++) {
      const { state } = playRobotRound(20000 + i, ['EXPERT', 'EASY', 'EXPERT', 'EASY']);
      n++;
      if (state.scores.A.points > state.scores.B.points) strongWins++;
    }
    expect(strongWins / n).toBeGreaterThan(0.5);
  });
});

describe('private view never leaks hidden information', () => {
  function toTrumpPhase(seed) {
    const rng = seededRng(seed);
    let s = E.createGame({ players: PLAYERS, dealerSeat: 0, rng });
    s = E.placeBid(s, 1, 17).state;
    s = E.passBid(s, 2).state;
    s = E.passBid(s, 3).state;
    s = E.passBid(s, 0).state;
    return E.completeAuction(s).state;
  }

  test('each seat sees only its own hand', () => {
    const s = toTrumpPhase(8);
    for (let seat = 0; seat < 4; seat++) {
      const v = E.getPlayerGameState(s, seat);
      expect(v.mySeat).toBe(seat);
      expect(v.myCards).toEqual(s.hands[seat]);
      const json = JSON.stringify(v);
      [0, 1, 2, 3]
        .filter((o) => o !== seat)
        .forEach((o) => s.hands[o].forEach((c) => expect(json).not.toContain('"' + c + '"')));
      expect(json).not.toContain('"hands"');
      expect(json).not.toContain('"stock"');
      v.players.forEach((p) => expect(p.cardCount).toBe(s.hands[p.seat].length));
    }
  });

  test('hidden trump suit is visible only to the declarer until revealed', () => {
    let s = toTrumpPhase(8);
    s = E.selectTrump(s, 1, 'D').state;
    expect(E.getPlayerGameState(s, 1).trump).toMatchObject({ selected: true, suit: 'D', revealed: false, declarerSeat: 1 });
    [0, 2, 3].forEach((seat) => {
      const t = E.getPlayerGameState(s, seat).trump;
      expect(t.selected).toBe(true);
      expect(t.revealed).toBe(false);
      expect(t).not.toHaveProperty('suit');
    });
    const pub = E.getPublicGameState(s);
    expect(pub.trump).not.toHaveProperty('suit');
    expect(JSON.stringify(pub)).not.toContain('"hands"');
    s.trump.revealed = true;
    expect(E.getPlayerGameState(s, 0).trump.suit).toBe('D');
    expect(E.getPublicGameState(s).trump.suit).toBe('D');
  });

  test('public state exposes no cards in hand, only counts', () => {
    const s = skipDoubling(E.selectTrump(toTrumpPhase(12), 1, 'H').state);
    const pub = JSON.stringify(E.getPublicGameState(s));
    s.hands.flat().forEach((c) => expect(pub).not.toContain('"' + c + '"'));
    expect(pub).not.toContain('myCards');
  });

  test('legalCards only on own turn; player view has contract shape', () => {
    const s = skipDoubling(E.selectTrump(toTrumpPhase(12), 1, 'H').state);
    const turn = s.turnSeat;
    expect(E.getPlayerGameState(s, turn).legalCards.length).toBeGreaterThan(0);
    expect(E.getPlayerGameState(s, (turn + 1) % 4).legalCards).toEqual([]);
    const v = E.getPlayerGameState(s, turn);
    ['gameId', 'roomId', 'phase', 'mySeat', 'myTeam', 'myCards', 'players', 'dealerSeat', 'currentTurnSeat', 'turnDeadline',
      'bidding', 'trump', 'currentTrick', 'lastTrick', 'trickNumber', 'scores', 'contract', 'legalCards', 'matchScore', 'result', 'round', 'totalRounds', 'multiplier', 'doubling', 'roundResults', 'playDirection'].forEach(
      (k) => expect(v).toHaveProperty(k),
    );
    expect(v.contract).toMatchObject({ amount: 17, teamId: 'B' });
    expect(v.bidding.minBid).toBe(16);
    expect(v.bidding.maxBid).toBe(28);
  });

  test('during a robot game no view ever contains another seat hand or an unrevealed foreign trump', () => {
    playRobotRound(333, ['HARD', 'HARD', 'HARD', 'HARD'], undefined, (s, seat, view) => {
      const json = JSON.stringify(view);
      [0, 1, 2, 3]
        .filter((o) => o !== seat)
        .forEach((o) =>
          s.hands[o].forEach((c) => {
            const visible = (view.playedCards || []).includes(c) || (view.myCards || []).includes(c);
            if (!visible) expect(json).not.toContain('"' + c + '"');
          }),
        );
      if (s.trump.suit && !s.trump.revealed && seat !== s.declarerSeat) expect(view.trump).not.toHaveProperty('suit');
    });
  });
});
