'use strict';

const { E, seededRng, PLAYERS } = require('./helpers');

// First team to net +winTarget wins (or the other team reaching -winTarget). No fixed round count.
const res = (declarer, made, mult = 1) => {
  const pts = (made ? 1 : -1) * mult;
  const delta = { A: 0, B: 0 };
  delta[declarer] = pts;
  return { declarerTeam: declarer, made, success: made, multiplier: mult, winnerTeam: made ? declarer : declarer === 'A' ? 'B' : 'A', gamePointsDelta: delta, teamPoints: { A: 14, B: 15 }, contractAmount: 16 };
};
const play = (m, ...rs) => rs.reduce((acc, r) => E.calculateMatchScore(acc, r).state, m);
const newMatch = (profile) => E.createMatch({ players: PLAYERS, profile });

describe('match ending: first to +winTarget', () => {
  test('defaults: multi mode, target 6, safety cap 50, no fixed total rounds', () => {
    const m = newMatch();
    expect(m).toMatchObject({ status: 'IN_PROGRESS', target: 6, totalRounds: null, counts: { A: { red: 0, black: 0 }, B: { red: 0, black: 0 } } });
    expect(m.profile).toMatchObject({ matchMode: 'multi', targetScore: 6, maxRounds: 50 });
  });

  test('declarer team wins at +6 and the match stops at once (no round 7)', () => {
    let m = newMatch();
    for (let i = 0; i < 5; i++) m = play(m, res('A', true));
    expect(m.status).toBe('IN_PROGRESS');
    const last = E.calculateMatchScore(m, res('A', true));
    expect(last.state).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A', scores: { A: 6, B: 0 }, roundNumber: 6 });
    expect(last.state.history).toHaveLength(6);
    expect(last.events.filter((e) => e.type === 'matchCompleted')).toHaveLength(1);
    expect(() => E.startMatchRound(last.state, seededRng(1))).toThrow(E.GameError);
    expect(() => E.calculateMatchScore(last.state, res('A', true))).toThrow(E.GameError);
  });

  test('a team wins when the other team drops to -6', () => {
    let m = newMatch();
    for (let i = 0; i < 5; i++) m = play(m, res('A', false));
    expect(m.status).toBe('IN_PROGRESS');
    m = play(m, res('A', false));
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'B', scores: { A: -6, B: 0 } });
  });

  test('a long match runs past 6 rounds while nobody reaches the target', () => {
    let m = newMatch();
    for (let i = 0; i < 5; i++) m = play(m, res('A', true), res('A', false)); // net stays at 0
    m = play(m, res('A', true));
    expect(m.status).toBe('IN_PROGRESS');
    expect(m.history).toHaveLength(11);
    expect(m.roundNumber).toBe(12);
    for (let i = 0; i < 4; i++) m = play(m, res('B', true));
    expect(m.status).toBe('IN_PROGRESS');
    m = play(m, res('B', true), res('B', true));
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'B' });
    expect(m.history).toHaveLength(17);
  });

  test('double / redouble multipliers move the score by x2 / x4 and can finish the match', () => {
    let m = newMatch();
    m = play(m, res('A', true, 4)); // +4
    expect(m.status).toBe('IN_PROGRESS');
    m = play(m, res('A', true, 2)); // +6
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A', scores: { A: 6, B: 0 } });
    let n = newMatch();
    n = play(n, res('B', false, 4));
    n = play(n, res('B', false, 2));
    expect(n).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A', scores: { A: 0, B: -6 } });
  });

  test('red / black counts: points won go to red, points lost to black, per team and per round', () => {
    let m = newMatch();
    m = play(m, res('A', true, 2), res('B', false), res('A', false, 4));
    expect(m.counts).toEqual({ A: { red: 2, black: 4 }, B: { red: 0, black: 1 } });
    expect(m.scores).toEqual({ A: -2, B: -1 });
    const h = m.history.map((x) => x.summary);
    expect(h[0].redBlack).toEqual({ A: { red: 2, black: 0 }, B: { red: 0, black: 0 } });
    expect(h[2].redBlack).toEqual({ A: { red: 2, black: 4 }, B: { red: 0, black: 1 } });
    expect(h[2].matchScore).toEqual({ A: -2, B: -1 });
  });

  test('matchCompleted event carries counts, rounds played and the winner', () => {
    let m = newMatch({ targetScore: 3 });
    m = play(m, res('A', true), res('A', true));
    const r = E.calculateMatchScore(m, res('A', true));
    expect(r.events.find((e) => e.type === 'matchCompleted')).toMatchObject({ winnerTeam: 'A', roundsPlayed: 3, redBlack: { A: { red: 3, black: 0 }, B: { red: 0, black: 0 } } });
  });

  test('safety cap: after maxRounds the higher score wins', () => {
    let m = newMatch({ maxRounds: 6 });
    m = play(m, res('A', true), res('A', false), res('B', true), res('B', false), res('A', true));
    expect(m.status).toBe('IN_PROGRESS');
    m = play(m, res('A', true));
    expect(m).toMatchObject({ status: 'COMPLETED', winnerTeam: 'A', scores: { A: 2, B: 0 } });
    expect(m.history).toHaveLength(6);
  });

  test('winTarget is read when the match is created and never changes mid-match', () => {
    const profile = { targetScore: 3 };
    let m = newMatch(profile);
    profile.targetScore = 9; // later admin edits must not matter
    m = play(m, res('A', true), res('A', true), res('A', true));
    expect(m).toMatchObject({ status: 'COMPLETED', target: 3 });
    expect(E.resolveProfile({}).targetScore).toBe(6);
  });

  test('views expose winTarget and maxRounds for the clients', () => {
    const g = E.startMatchRound(newMatch({ targetScore: 4, maxRounds: 20 }), seededRng(3));
    const v = E.getPlayerGameState(g, 0);
    expect(v).toMatchObject({ winTarget: 4, maxRounds: 20, totalRounds: null, matchScore: { A: 0, B: 0, target: 4 } });
    expect(v.rules).toMatchObject({ winTarget: 4, maxRounds: 20 });
  });
});
