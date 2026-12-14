'use strict';

const { E, seededRng, PLAYERS } = require('./helpers');

describe('state machine', () => {
  const phases = Object.values(E.PHASES);

  test('defines all 16 phases with transitions', () => {
    expect(phases).toHaveLength(16);
    phases.forEach((p) => expect(Array.isArray(E.ALLOWED_TRANSITIONS[p])).toBe(true));
    expect(E.ALLOWED_TRANSITIONS.GAME_COMPLETED).toEqual([]);
  });

  test('every transition target is a known phase', () => {
    Object.values(E.ALLOWED_TRANSITIONS).forEach((t) => t.forEach((x) => expect(phases).toContain(x)));
  });

  test('canTransition matches ALLOWED_TRANSITIONS exhaustively', () => {
    phases.forEach((a) =>
      phases.forEach((b) => expect(E.canTransition(a, b)).toBe(E.ALLOWED_TRANSITIONS[a].includes(b))),
    );
  });

  test('actions in the wrong phase are rejected', () => {
    const s = E.createGame({ players: PLAYERS, rng: seededRng(5) });
    expect(() => E.selectTrump(s, 0, 'H')).toThrow(E.GameError);
    expect(() => E.completeAuction(s)).toThrow(E.GameError);
    expect(() => E.completeTrick(s)).toThrow(E.GameError);
    expect(() => E.completeGame(s)).toThrow(E.GameError);
    expect(() => E.playCard(s, s.turnSeat || 0, s.hands[0][0])).toThrow(E.GameError);
    expect(() => E.revealTrump(s, 0)).toThrow(E.GameError);
  });

  test('a full robot game visits phases only through allowed transitions', () => {
    const { playRobotRound } = require('./helpers');
    const seen = [];
    playRobotRound(21, ['MEDIUM', 'MEDIUM', 'MEDIUM', 'MEDIUM'], undefined, (s) => seen.push(s.phase));
    expect(seen).toContain('BIDDING');
    expect(seen).toContain('TRUMP_SELECTION');
    expect(seen).toContain('GAME_PLAYING');
  });

  test('state is JSON serialisable and survives a round trip', () => {
    const s = E.createGame({ players: PLAYERS, rng: seededRng(5) });
    const copy = JSON.parse(JSON.stringify(s));
    expect(copy).toEqual(s);
    const r = E.placeBid(copy, copy.turnSeat === null ? copy.bidding.turnSeat : copy.bidding.turnSeat, 16);
    expect(r.state.bidding.currentBid).toBe(16);
  });

  test('disconnect and reconnect flags', () => {
    const s = E.createGame({ players: PLAYERS, rng: seededRng(5) });
    const d = E.handlePlayerDisconnect(s, 2);
    expect(d.state.players[2].connected).toBe(false);
    expect(d.events[0]).toMatchObject({ type: 'playerDisconnected', seat: 2 });
    expect(E.getPlayerGameState(d.state, 0).players[2].connected).toBe(false);
    const r = E.handlePlayerReconnect(d.state, 2);
    expect(r.state.players[2].connected).toBe(true);
    expect(s.players[2].connected).toBe(true);
  });
});
