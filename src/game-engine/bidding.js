'use strict';

const { GameError } = require('./errors');
const sm = require('./state-machine');

const { PHASES, moveTo, clone, teamOf } = sm;

const ok = () => ({ valid: true, reason: null, code: null });
const fail = (code, reason) => ({ valid: false, reason, code });

function activeSeats(b) {
  return [0, 1, 2, 3].filter((x) => !b.passed[x]);
}

function nextActiveSeat(b, from) {
  for (let i = 1; i <= 4; i++) {
    const s = (from + i) % 4;
    if (!b.passed[s]) return s;
  }
  return null;
}

function checkTurn(state, seat) {
  if (state.phase !== PHASES.BIDDING) return fail('INVALID_PHASE', 'Bidding is not in progress');
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) return fail('INVALID_SEAT', 'Invalid seat');
  if (state.bidding.turnSeat !== seat) return fail('NOT_YOUR_TURN', 'Not your turn to bid');
  return ok();
}

function canPass(state, seat) {
  if (!checkTurn(state, seat).valid) return false;
  const b = state.bidding;
  if (b.currentBid === null && state.profile.allPassPolicy === 'forceLastBidder' && activeSeats(b).length === 1) {
    return false;
  }
  return true;
}

function validateBid(state, seat, amount) {
  const t = checkTurn(state, seat);
  if (!t.valid) return t;
  const p = state.profile;
  const b = state.bidding;
  if (!Number.isInteger(amount)) return fail('INVALID_BID', 'Bid must be an integer');
  if (amount < p.minBid) return fail('BID_TOO_LOW', `Minimum bid is ${p.minBid}`);
  if (amount > p.maxBid) return fail('BID_TOO_HIGH', `Maximum bid is ${p.maxBid}`);
  if (amount < b.nextMinBid) return fail('BID_NOT_HIGHER', `Bid must be at least ${b.nextMinBid}`);
  return ok();
}

function throwIfInvalid(v) {
  if (!v.valid) throw new GameError(v.code, v.reason);
}

function finishAuction(s, events) {
  const b = s.bidding;
  b.ended = true;
  b.endReason = b.currentBid === null ? 'allPass' : 'completed';
  b.turnSeat = null;
  s.turnSeat = null;
  moveTo(s, PHASES.BIDDING_COMPLETED);
  events.push({
    type: 'biddingCompleted',
    allPass: b.currentBid === null,
    declarerSeat: b.highestBidderSeat,
    amount: b.currentBid,
    visibleTo: 'all',
  });
}

function afterAction(s, events) {
  const b = s.bidding;
  const active = activeSeats(b);
  const p = s.profile;
  if (b.currentBid !== null && (active.length === 1 || (p.endOnMaxBid && b.currentBid >= p.maxBid))) {
    finishAuction(s, events);
  } else if (b.currentBid === null && active.length === 0) {
    finishAuction(s, events);
  } else {
    b.turnSeat = nextActiveSeat(b, b.turnSeat);
    s.turnSeat = b.turnSeat;
    events.push({ type: 'turnChanged', seat: b.turnSeat, phase: s.phase, visibleTo: 'all' });
  }
}

function placeBid(state, seat, amount) {
  throwIfInvalid(validateBid(state, seat, amount));
  const s = clone(state);
  const b = s.bidding;
  b.currentBid = amount;
  b.highestBidderSeat = seat;
  b.nextMinBid = amount + s.profile.bidStep;
  b.history.push({ seat, action: 'bid', amount });
  const events = [{ type: 'bidUpdated', seat, action: 'bid', amount, visibleTo: 'all' }];
  afterAction(s, events);
  return { state: s, events };
}

function passBid(state, seat) {
  throwIfInvalid(checkTurn(state, seat));
  if (!canPass(state, seat)) throw new GameError('MUST_BID', 'You must bid: all other players passed');
  const s = clone(state);
  const b = s.bidding;
  b.passed[seat] = true;
  b.history.push({ seat, action: 'pass', amount: null });
  const events = [{ type: 'bidUpdated', seat, action: 'pass', amount: null, visibleTo: 'all' }];
  afterAction(s, events);
  return { state: s, events };
}

// Resolves the end of the auction. All-pass: redeal (rotating the dealer) or the forced bid already happened.
function completeAuction(state, rng) {
  if (state.phase !== PHASES.BIDDING_COMPLETED) {
    throw new GameError('INVALID_PHASE', 'Auction is not complete');
  }
  const s = clone(state);
  const b = s.bidding;
  const events = [];
  if (b.currentBid === null) {
    s.redealCount += 1;
    if (s.profile.rotateDealer) s.dealerSeat = sm.nextSeat(s.dealerSeat);
    events.push({ type: 'redeal', dealerSeat: s.dealerSeat, visibleTo: 'all' });
    events.push(...sm.startRound(s, rng));
    return { state: s, events };
  }
  s.declarerSeat = b.highestBidderSeat;
  s.contract = {
    amount: b.currentBid,
    originalBid: b.currentBid, // never changed; a declared trump pair only sets pairAdjustment / adjustedBid
    pairAdjustment: 0,
    adjustedBid: b.currentBid,
    teamId: teamOf(b.highestBidderSeat),
    declarerSeat: b.highestBidderSeat,
    multiplier: s.doubling.multiplier,
  };
  s.trump.declarerSeat = s.declarerSeat;
  moveTo(s, PHASES.TRUMP_SELECTION);
  s.turnSeat = s.declarerSeat;
  events.push({ type: 'contractSet', contract: { ...s.contract }, visibleTo: 'all' });
  events.push({ type: 'turnChanged', seat: s.turnSeat, phase: s.phase, visibleTo: 'all' });
  return { state: s, events };
}

module.exports = {
  validateBid,
  canPass,
  placeBid,
  passBid,
  completeAuction,
};
