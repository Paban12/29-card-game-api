'use strict';

const { GameError } = require('./errors');
const sm = require('./state-machine');

const { PHASES, clone, teamOf, partnerOf } = sm;

/**
 * Double / redouble stage (phase DOUBLING), between SECOND_CARD_DISTRIBUTION and GAME_PLAYING.
 *   OPEN      only the opponents of the declarer may `double` (x1 -> x2) or decline
 *   DOUBLED   only the declarer team may `redouble` (x2 -> x4) or decline
 *   REDOUBLED / DECLINED  then LOCKED: the multiplier never changes again and play begins
 * One decision per team per round. Either seat of the acting team may act; a decline by either seat
 * closes that stage. s.turnSeat is the seat the scheduler waits on (a human is preferred over a robot).
 */

function actingSeats(s) {
  const d = s.declarerSeat;
  if (s.phase !== PHASES.DOUBLING) return { who: null, seats: [] };
  if (s.doubling.state === 'OPEN') return { who: 'OPPONENTS', seats: [(d + 1) % 4, (d + 3) % 4] };
  if (s.doubling.state === 'DOUBLED') return { who: 'DECLARER_TEAM', seats: [d, partnerOf(d)] };
  return { who: null, seats: [] };
}

function pickPointer(s) {
  const { seats } = actingSeats(s);
  if (!seats.length) return null;
  const human = seats.find((x) => !s.players[x].isRobot);
  return human !== undefined ? human : seats[0];
}

function ev(s, state, by) {
  return { type: 'doubleUpdated', round: s.roundNumber, multiplier: s.doubling.multiplier, state, by: by === undefined ? null : by, visibleTo: 'all' };
}

function syncContract(s) {
  if (s.contract) s.contract.multiplier = s.doubling.multiplier;
}

// Draft-state helper used by selectTrump: enter the DOUBLING phase.
function openDoubling(s, events) {
  sm.moveTo(s, PHASES.DOUBLING);
  s.doubling.state = 'OPEN';
  s.turnSeat = pickPointer(s);
  events.push(ev(s, 'OPEN', null));
  events.push({ type: 'turnChanged', seat: s.turnSeat, phase: s.phase, visibleTo: 'all' });
}

// Draft-state helper: freeze the multiplier and start card play.
function lockDoubling(s, events) {
  s.doubling.state = 'LOCKED';
  events.push(ev(s, 'LOCKED', null));
  require('./trump').beginPlay(s, events);
}

function check(state, seat, kind) {
  if (state.phase !== PHASES.DOUBLING) throw new GameError('DOUBLING_CLOSED', 'Doubling is not open');
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new GameError('INVALID_SEAT', 'Invalid seat');
  const { seats, who } = actingSeats(state);
  if (kind === 'double') {
    if (state.doubling.state !== 'OPEN') throw new GameError('ALREADY_DOUBLED', 'The round was already doubled');
    if (!seats.includes(seat)) throw new GameError('NOT_ALLOWED', 'Only the opponents of the declarer may double');
  } else if (kind === 'redouble') {
    if (state.doubling.state === 'OPEN') throw new GameError('NOT_DOUBLED', 'Nothing to redouble');
    if (state.doubling.state !== 'DOUBLED') throw new GameError('ALREADY_REDOUBLED', 'Already redoubled');
    if (!seats.includes(seat)) throw new GameError('NOT_ALLOWED', 'Only the declarer team may redouble');
  } else if (!seats.includes(seat)) {
    throw new GameError('NOT_ALLOWED', `Only ${who === 'OPPONENTS' ? 'the opponents' : 'the declarer team'} may act now`);
  }
}

function double(state, seat) {
  check(state, seat, 'double');
  const s = clone(state);
  const events = [];
  s.doubling.state = 'DOUBLED';
  s.doubling.doubledBy = seat;
  s.doubling.multiplier = 2;
  s.doubling.outcome = 'DOUBLED';
  syncContract(s);
  events.push(ev(s, 'DOUBLED', seat));
  if (s.profile.enableRedouble === false) {
    lockDoubling(s, events);
    return { state: s, events };
  }
  s.turnSeat = pickPointer(s);
  events.push({ type: 'turnChanged', seat: s.turnSeat, phase: s.phase, visibleTo: 'all' });
  return { state: s, events };
}

function redouble(state, seat) {
  check(state, seat, 'redouble');
  const s = clone(state);
  const events = [];
  s.doubling.state = 'REDOUBLED';
  s.doubling.redoubledBy = seat;
  s.doubling.multiplier = 4;
  s.doubling.outcome = 'REDOUBLED';
  syncContract(s);
  events.push(ev(s, 'REDOUBLED', seat));
  lockDoubling(s, events);
  return { state: s, events };
}

// Declines the open stage: opponents decline the double, or the declarer team declines the redouble.
function declineDouble(state, seat) {
  check(state, seat, 'decline');
  const s = clone(state);
  const events = [];
  s.doubling.outcome = s.doubling.state === 'DOUBLED' ? 'DOUBLED' : 'NONE';
  s.doubling.declinedBy = seat;
  events.push(ev(s, 'DECLINED', seat));
  s.doubling.state = 'DECLINED';
  lockDoubling(s, events);
  return { state: s, events };
}

module.exports = { actingSeats, pickPointer, openDoubling, lockDoubling, double, redouble, declineDouble, teamOf };
