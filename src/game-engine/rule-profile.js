'use strict';

const { GameError } = require('./errors');

const SUITS = Object.freeze(['H', 'D', 'C', 'S']);
const RANKS = Object.freeze(['7', '8', '9', '10', 'J', 'Q', 'K', 'A']);
const TRICKS_PER_ROUND = 8;

function deepFreeze(o) {
  Object.values(o).forEach((v) => {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  });
  return Object.freeze(o);
}

const DEFAULT_RULE_PROFILE = deepFreeze({
  name: 'Standard 29',
  profileVersion: 4,
  minBid: 16,
  maxBid: 28,
  bidStep: 1,
  openingBidder: 'leftOfDealer', // leftOfDealer | dealer
  allPassPolicy: 'redeal', // redeal | forceLastBidder
  endOnMaxBid: true,
  enableDouble: true, // DOUBLING phase between SECOND_CARD_DISTRIBUTION and GAME_PLAYING
  enableRedouble: true, // declarer team may answer a double with a redouble (x4)
  doubleTimeoutSeconds: 10, // timeout = decline
  playDirection: 'ANTICLOCKWISE', // seat -> (seat+1)%4
  trumpMode: 'hidden', // hidden | open
  revealConditions: { cannotFollow: true, declarerAnytime: false },
  mustTrumpAfterReveal: true,
  mustTrumpWhenCannotFollow: false,
  firstLeader: 'leftOfDealer', // leftOfDealer | declarer
  lastTrickBonus: 1,
  rankOrder: ['J', '9', 'A', '10', 'K', 'Q', '8', '7'], // strongest first
  cardPoints: { J: 3, 9: 2, A: 1, 10: 1, K: 0, Q: 0, 8: 0, 7: 0 },
  matchMode: 'multi', // multi (first to +targetScore, default) | rounds (legacy fixed matchRounds, not used by room games) | single (one round)
  matchRounds: 6,
  tieBreak: 'EXTRA_ROUND', // EXTRA_ROUND | DRAW
  maxExtraRounds: 1,
  firstDealerSeat: 0, // round r dealer = (firstDealerSeat + r - 1) % 4
  roundDelayMs: 3000, // pause before the next round starts automatically
  targetScore: 6, // win target: a team wins at net +targetScore, or when the other team reaches -targetScore
  maxRounds: 50, // safety cap (multi mode): after this many rounds the higher score wins; 0 = unlimited
  gamePointsOnSuccess: 1,
  gamePointsOnFailure: 1,
  rotateDealer: true,
  turnTimeoutSeconds: 30,
  // ---- optional rule variants (all OFF = standard 29) ----
  standardMode: true, // true => every variant below is forced off
  seventhCardMode: false, // declarer may pick 'Seventh card' as trump source at TRUMP_SELECTION
  seventhCardLockedUntilReveal: false, // declarer cannot play the face-down 7th card before reveal (unless last legal card)
  jokerMode: false, // JK1 (and JK2) replace 7C (and 7S)
  jokerCount: 1, // 1 | 2
  jokerPoints: 0,
  jokerHighest: true, // true: joker beats every card incl. trump; false: ranks just below the highest trump
  jokerPriority: 'FIRST_PLAYED', // FIRST_PLAYED | LAST_PLAYED when two jokers meet in one trick
  jokerPlayRestriction: 'ANYTIME', // ANYTIME | ONLY_WHEN_CANNOT_FOLLOW
  jokerPick: false, // JOKER_PICK phase (requires jokerMode): jokers are not in the deck, declarer draws one from 4 face-down slots
});

const VARIANT_OFF = Object.freeze({ seventhCardMode: false, jokerMode: false, jokerPick: false });

function resolveProfile(partial) {
  const base = DEFAULT_RULE_PROFILE;
  const p = {
    ...base,
    ...(partial || {}),
    revealConditions: { ...base.revealConditions, ...((partial && partial.revealConditions) || {}) },
    cardPoints: { ...base.cardPoints, ...((partial && partial.cardPoints) || {}) },
    rankOrder: [...((partial && partial.rankOrder) || base.rankOrder)],
  };
  if (partial && partial.standardMode === true) Object.assign(p, VARIANT_OFF);
  if (!p.jokerMode) p.jokerPick = false;
  p.standardMode = !p.seventhCardMode && !p.jokerMode;
  p.jokerTrumpInteraction = p.jokerHighest ? 'BEATS_TRUMP' : 'BELOW_TRUMP';
  p.variantPreset = p.jokerMode ? 'JOKER' : p.seventhCardMode ? 'SEVENTH_CARD' : 'STANDARD';
  validateProfile(p);
  return JSON.parse(JSON.stringify(p));
}

function validateProfile(p) {
  const bad = (m) => {
    throw new GameError('INVALID_PROFILE', m);
  };
  const int = (v) => Number.isInteger(v);
  if (!int(p.minBid) || !int(p.maxBid) || p.minBid < 1 || p.minBid > p.maxBid) bad('minBid/maxBid invalid');
  if (!int(p.bidStep) || p.bidStep < 1) bad('bidStep invalid');
  if (!['leftOfDealer', 'dealer'].includes(p.openingBidder)) bad('openingBidder invalid');
  if (!['redeal', 'forceLastBidder'].includes(p.allPassPolicy)) bad('allPassPolicy invalid');
  if (!['hidden', 'open'].includes(p.trumpMode)) bad('trumpMode invalid');
  if (!['leftOfDealer', 'declarer'].includes(p.firstLeader)) bad('firstLeader invalid');
  if (!['single', 'multi', 'rounds'].includes(p.matchMode)) bad('matchMode invalid');
  if (!int(p.matchRounds) || p.matchRounds < 1) bad('matchRounds invalid');
  if (!['EXTRA_ROUND', 'DRAW'].includes(p.tieBreak)) bad('tieBreak invalid');
  if (!int(p.maxExtraRounds) || p.maxExtraRounds < 0) bad('maxExtraRounds invalid');
  if (!int(p.firstDealerSeat) || p.firstDealerSeat < 0 || p.firstDealerSeat > 3) bad('firstDealerSeat invalid');
  if (typeof p.doubleTimeoutSeconds !== 'number' || p.doubleTimeoutSeconds < 0) bad('doubleTimeoutSeconds invalid');
  if (typeof p.roundDelayMs !== 'number' || p.roundDelayMs < 0) bad('roundDelayMs invalid');
  if (p.playDirection !== 'ANTICLOCKWISE') bad('playDirection invalid');
  if (!int(p.lastTrickBonus) || p.lastTrickBonus < 0) bad('lastTrickBonus invalid');
  if (!int(p.targetScore) || p.targetScore < 1) bad('targetScore invalid');
  if (!int(p.maxRounds) || p.maxRounds < 0) bad('maxRounds invalid');
  if (typeof p.enableRedouble !== 'boolean') bad('enableRedouble invalid');
  if (!int(p.jokerCount) || p.jokerCount < 1 || p.jokerCount > 2) bad('jokerCount must be 1 or 2');
  if (!int(p.jokerPoints) || p.jokerPoints < 0) bad('jokerPoints invalid');
  if (typeof p.jokerHighest !== 'boolean') bad('jokerHighest invalid');
  if (!['FIRST_PLAYED', 'LAST_PLAYED'].includes(p.jokerPriority)) bad('jokerPriority invalid');
  if (!['ANYTIME', 'ONLY_WHEN_CANNOT_FOLLOW'].includes(p.jokerPlayRestriction)) bad('jokerPlayRestriction invalid');
  if (p.jokerPick && !p.jokerMode) bad('jokerPick requires jokerMode');
  if (p.rankOrder.length !== RANKS.length || RANKS.some((r) => !p.rankOrder.includes(r))) bad('rankOrder invalid');
  RANKS.forEach((r) => {
    if (!int(p.cardPoints[r]) || p.cardPoints[r] < 0) bad('cardPoints invalid for ' + r);
  });
}

module.exports = {
  SUITS,
  RANKS,
  TRICKS_PER_ROUND,
  DEFAULT_RULE_PROFILE,
  VARIANT_OFF,
  resolveProfile,
  validateProfile,
};
