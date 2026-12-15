'use strict';

const E = require('../../src/game-engine');

function seededRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { randomInt: (min, max) => min + Math.floor(next() * (max - min)) };
}

const PLAYERS = [0, 1, 2, 3].map((seat) => ({ seat, userId: 'u' + seat, isRobot: true }));

// Declines the doubling stage(s) so a test can reach GAME_PLAYING deterministically.
function skipDoubling(s) {
  let st = s;
  for (let g = 0; g < 3 && st.phase === E.PHASES.DOUBLING; g++) st = E.declineDouble(st, st.turnSeat).state;
  return st;
}

function apply(r, acc) {
  if (acc) acc.push(...r.events);
  return r.state;
}

// Drives an already created round to GAME_COMPLETED with robots (difficulties[seat]).
function runRound(start, rng, difficulties, onStep) {
  let s = start;
  const events = [];
  let guard = 0;
  while (s.phase !== E.PHASES.GAME_COMPLETED) {
    if (guard++ > 400) throw new Error('game did not finish; phase ' + s.phase);
    const auto = E.autoAdvance(s, rng);
    s = auto.state;
    events.push(...auto.events);
    if (s.phase === E.PHASES.GAME_COMPLETED) break;
    if (s.phase === E.PHASES.BIDDING_COMPLETED) {
      s = apply(E.completeAuction(s, rng), events);
      continue;
    }
    const seat = s.turnSeat;
    const view = E.getPlayerGameState(s, seat);
    const a = E.decideAction(view, difficulties[seat], s.profile);
    if (onStep) onStep(s, seat, view, a);
    if (a.type === 'bid') s = apply(E.placeBid(s, seat, a.amount), events);
    else if (a.type === 'pass') s = apply(E.passBid(s, seat), events);
    else if (a.type === 'trump') s = apply(E.selectTrump(s, seat, a.mode || a.suit), events);
    else if (a.type === 'seventhPick') s = apply(E.pickSeventhSlot(s, seat, a.slot), events);
    else if (a.type === 'jokerPick') s = apply(E.pickJoker(s, seat, a.slot, rng), events);
    else if (a.type === 'double') s = apply(E.double(s, seat), events);
    else if (a.type === 'redouble') s = apply(E.redouble(s, seat), events);
    else if (a.type === 'decline') s = apply(E.declineDouble(s, seat), events);
    else if (a.type === 'reveal') s = apply(E.revealTrump(s, seat), events);
    else if (a.type === 'play') s = apply(E.playCard(s, seat, a.card), events);
    else throw new Error('unknown action ' + JSON.stringify(a));
  }
  return { state: s, events };
}

// Runs one complete round with robots (difficulties[seat]); asserts via thrown errors.
function playRobotRound(seed, difficulties, profile, onStep) {
  const rng = seededRng(seed);
  const s = E.createGame({ players: PLAYERS, profile, dealerSeat: seed % 4, rng });
  return runRound(s, rng, difficulties, onStep);
}

// Runs a whole match (createMatch -> rounds -> calculateMatchScore) with robots until it completes.
function playRobotMatch(seed, difficulties, profile, onRound) {
  const rng = seededRng(seed);
  // these helpers exercise rule variants round by round, so they use the legacy fixed 6-round mode (the room default is first-to-+6)
  let m = E.createMatch({ players: PLAYERS, profile: { matchMode: 'rounds', ...(profile || {}) } });
  const rounds = [];
  for (let guard = 0; m.status === 'IN_PROGRESS' && guard < 20; guard++) {
    const g = E.startMatchRound(m, rng);
    const r = runRound(g, rng, difficulties);
    rounds.push(r.state);
    if (onRound) onRound(r.state, m);
    m = E.calculateMatchScore(m, r.state.result).state;
  }
  return { match: m, rounds };
}

module.exports = { E, seededRng, PLAYERS, playRobotRound, playRobotMatch, runRound, apply, skipDoubling };
