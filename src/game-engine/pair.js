'use strict';

/**
 * Trump King & Queen Pair ("marriage").
 *
 * A pair = the K and Q of the CURRENT trump suit in the same player's DEALT hand of this round (snapshot taken when card
 * play begins, so a card that was already played still counts). The pair belongs to that player's team.
 *
 * Declaring: only in GAME_PLAYING, once trump is selected, by the holder, once per round. Hidden trump: a seat may only
 * declare when it is allowed to know the trump suit (the declarer, or everybody once trump is revealed). Everybody else
 * gets the same generic rejection as "no pair" so the answer never leaks the hidden suit. The public event omits the suit
 * until trump is revealed.
 *
 * Bid adjustment (server-side, once per round, contract.amount / contract.originalBid never change):
 *   own team is the bidding team:  adjustedBid = max(16, originalBid - 4)   (16,18,20,22,24 -> 16,16,16,18,20)
 *   opponent team owns the pair:   adjustedBid = originalBid + 4            (no cap: 28 + 4 = 32 cannot be made, bid is lost)
 */

const { GameError } = require('./errors');
const sm = require('./state-machine');
const { isJoker } = require('./deck');

const { PHASES, clone, teamOf } = sm;

const PAIR_REDUCTION = 4;
const PAIR_INCREASE = 4;
const MIN_ADJUSTED_BID = 16;

function emptyPairInfo() {
  return { hasTrumpPair: false, pairOwnerTeam: null, trumpSuit: null, originalBid: null, pairAdjustment: 0, adjustedBid: null, declaredBySeat: null };
}

/** Pure bid math. */
function computeAdjustment(originalBid, biddingTeam, ownerTeam) {
  let adjustedBid;
  if (ownerTeam === biddingTeam) adjustedBid = Math.max(MIN_ADJUSTED_BID, originalBid - PAIR_REDUCTION);
  else adjustedBid = originalBid + PAIR_INCREASE;
  return { originalBid, adjustedBid, pairAdjustment: adjustedBid - originalBid };
}

function holdsTrumpPair(s, seat) {
  const suit = s.trump && s.trump.suit;
  const hand = s.dealtHands && s.dealtHands[seat];
  if (!suit || !Array.isArray(hand)) return false;
  return hand.some((c) => !isJoker(c) && c === 'K' + suit) && hand.some((c) => !isJoker(c) && c === 'Q' + suit);
}

function suitKnownTo(s, seat) {
  const t = s.trump;
  return !!t.suit && (t.revealed || seat === t.declarerSeat);
}

const no = (code, reason) => ({ valid: false, code, reason });

function validateDeclarePair(s, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) return no('INVALID_SEAT', 'Invalid seat');
  if (!s.trump || !s.trump.suit) return no('TRUMP_NOT_SELECTED', 'Trump has not been selected yet');
  if (s.phase !== PHASES.GAME_PLAYING) return no('INVALID_PHASE', 'A pair can only be declared while cards are being played');
  if (s.pair && s.pair.hasTrumpPair) return no('PAIR_ALREADY_DECLARED', 'A trump pair was already declared this round');
  if (!s.contract) return no('NO_CONTRACT', 'No contract');
  // same answer for "no pair" and "pair but trump still hidden from you": never leak the hidden suit
  if (!suitKnownTo(s, seat) || !holdsTrumpPair(s, seat)) return no('NO_TRUMP_PAIR', 'You do not hold the King and Queen of trump');
  return { valid: true, code: null, reason: null };
}

const canDeclarePair = (s, seat) => validateDeclarePair(s, seat).valid;

function declarePair(state, seat) {
  const v = validateDeclarePair(state, seat);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const s = clone(state);
  const c = s.contract;
  const ownerTeam = teamOf(seat);
  const adj = computeAdjustment(c.originalBid === undefined ? c.amount : c.originalBid, c.teamId, ownerTeam);
  c.originalBid = adj.originalBid;
  c.pairAdjustment = adj.pairAdjustment;
  c.adjustedBid = adj.adjustedBid;
  s.pair = {
    hasTrumpPair: true, pairOwnerTeam: ownerTeam, trumpSuit: s.trump.suit, originalBid: adj.originalBid,
    pairAdjustment: adj.pairAdjustment, adjustedBid: adj.adjustedBid, declaredBySeat: seat,
  };
  const events = [{ type: 'pairDeclared', ...publicPairInfo(s), visibleTo: 'all' }];
  return { state: s, events };
}

/** Pair info for broadcast: suit only when the trump is revealed. */
function publicPairInfo(s) {
  const p = s.pair || emptyPairInfo();
  return { ...p, trumpSuit: p.hasTrumpPair && s.trump.revealed ? p.trumpSuit : null };
}

/** Per-seat view (the suit is included only if that seat may know the trump suit; public view passes seat = null). */
function pairView(s, seat) {
  const p = s.pair || emptyPairInfo();
  const known = seat !== null && suitKnownTo(s, seat);
  return { ...p, trumpSuit: p.hasTrumpPair && (s.trump.revealed || known) ? p.trumpSuit : null };
}

/** Fields stored on the round result / summary. */
function resultFields(s) {
  const c = s.contract;
  const p = s.pair || emptyPairInfo();
  return {
    hasTrumpPair: !!p.hasTrumpPair,
    pairOwnerTeam: p.pairOwnerTeam,
    trumpSuit: p.hasTrumpPair ? p.trumpSuit : null,
    originalBid: c.originalBid === undefined ? c.amount : c.originalBid,
    pairAdjustment: c.pairAdjustment || 0,
    adjustedBid: c.adjustedBid === undefined ? c.amount : c.adjustedBid,
    pairDeclaredBySeat: p.declaredBySeat,
  };
}

/** Robot decision: a robot that holds the pair and may legally declare does so. */
function decidePair(view) {
  return view && view.canDeclarePair ? { type: 'pair' } : null;
}

module.exports = {
  PAIR_REDUCTION, PAIR_INCREASE, MIN_ADJUSTED_BID,
  computeAdjustment, holdsTrumpPair, validateDeclarePair, canDeclarePair, declarePair, publicPairInfo, pairView, resultFields, decidePair, emptyPairInfo,
};
