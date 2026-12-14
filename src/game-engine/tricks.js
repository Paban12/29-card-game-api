'use strict';

const { GameError } = require('./errors');
const { cardSuit, calculateCardRank, calculateCardPoints, isJoker } = require('./deck');
const { DEFAULT_RULE_PROFILE, TRICKS_PER_ROUND } = require('./rule-profile');
const sm = require('./state-machine');
const { leadSuitOf, jokerWinner } = require('./jokers');
const { applySeventhLock, markRevealed } = require('./seventh-card');

const { PHASES, moveTo, clone, teamOf, nextSeat } = sm;

// Pure helper shared with the robots.
// ctx: {hand, seat, trick:{plays,revealedBy}|null, trump:{suit,revealed}|null, profile, seventh?:{seat,card,status}}
// A joker never satisfies follow-suit; it is legal per profile.jokerPlayRestriction.
function computeLegalCards(ctx) {
  const { hand, seat, trick, trump } = ctx;
  const profile = ctx.profile || DEFAULT_RULE_PROFILE;
  const lead = trick && trick.plays.length ? leadSuitOf(trick.plays) : null;
  let legal;
  if (!lead) {
    legal = hand.slice();
  } else {
    const jokers = hand.filter(isJoker);
    const anytime = profile.jokerPlayRestriction !== 'ONLY_WHEN_CANNOT_FOLLOW';
    const follow = hand.filter((c) => !isJoker(c) && cardSuit(c) === lead);
    if (follow.length) {
      legal = anytime ? follow.concat(jokers) : follow;
    } else {
      legal = hand.slice();
      if (trump && trump.suit && trump.revealed) {
        const trumps = hand.filter((c) => !isJoker(c) && cardSuit(c) === trump.suit);
        if (trumps.length && ((profile.mustTrumpAfterReveal && trick.revealedBy === seat) || profile.mustTrumpWhenCannotFollow)) {
          legal = anytime ? trumps.concat(jokers) : trumps;
        }
      }
    }
  }
  return applySeventhLock(legal, seat, ctx.seventh, profile);
}

function legalCtx(state, seat) {
  return {
    hand: state.hands[seat],
    seat,
    trick: state.currentTrick,
    trump: state.trump,
    profile: state.profile,
    seventh: state.seventhCard || null,
  };
}

function getLegalCards(state, seat) {
  if (state.phase !== PHASES.GAME_PLAYING || state.turnSeat !== seat) return [];
  return computeLegalCards(legalCtx(state, seat));
}

const okR = () => ({ valid: true, code: null, reason: null });
const noR = (code, reason) => ({ valid: false, code, reason });

function validateFollowSuit(state, seat, card) {
  const trick = state.currentTrick;
  if (!trick || trick.plays.length === 0) return okR();
  const lead = leadSuitOf(trick.plays);
  if (!lead) return okR();
  const hasFollow = state.hands[seat].some((c) => !isJoker(c) && cardSuit(c) === lead);
  if (isJoker(card)) {
    if (hasFollow && state.profile.jokerPlayRestriction === 'ONLY_WHEN_CANNOT_FOLLOW') {
      return noR('JOKER_RESTRICTED', 'A joker may only be played when you cannot follow suit');
    }
    return okR();
  }
  if (cardSuit(card) === lead) return okR();
  if (hasFollow) return noR('MUST_FOLLOW_SUIT', 'You must follow the lead suit');
  return okR();
}

function validateTrumpRules(state, seat, card) {
  const legal = computeLegalCards({ ...legalCtx(state, seat), seventh: null });
  if (!legal.includes(card)) return noR('MUST_PLAY_TRUMP', 'You must play a trump card');
  return okR();
}

function validateCardPlay(state, seat, card) {
  if (state.phase !== PHASES.GAME_PLAYING) return noR('INVALID_PHASE', 'Cards are not being played');
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) return noR('INVALID_SEAT', 'Invalid seat');
  if (state.turnSeat !== seat) return noR('NOT_YOUR_TURN', 'Not your turn');
  if (typeof card !== 'string' || !state.hands[seat].includes(card)) return noR('CARD_NOT_IN_HAND', 'Card is not in your hand');
  const f = validateFollowSuit(state, seat, card);
  if (!f.valid) return f;
  const t = validateTrumpRules(state, seat, card);
  if (!t.valid) return t;
  if (!computeLegalCards(legalCtx(state, seat)).includes(card)) {
    return noR('SEVENTH_CARD_LOCKED', 'The face-down 7th card cannot be played before the trump is revealed');
  }
  return okR();
}

// trick: {plays:[{seat,card}]} (first play = lead); trump: suit string or null.
// Jokers (see jokers.js): highest by default; with jokerHighest=false only the top trump card beats a joker.
function determineTrickWinner(trick, trump, profile) {
  const p = profile || DEFAULT_RULE_PROFILE;
  const plays = trick.plays;
  const jw = jokerWinner(plays, trump, p);
  if (jw) return jw.seat;
  let best = plays[0];
  for (let i = 1; i < plays.length; i++) {
    const c = plays[i];
    const cs = cardSuit(c.card);
    const bs = cardSuit(best.card);
    let wins = false;
    if (cs === bs) wins = calculateCardRank(c.card, p) > calculateCardRank(best.card, p);
    else if (trump && cs === trump) wins = true;
    if (wins) best = c;
  }
  return best.seat;
}

function playCard(state, seat, card) {
  const v = validateCardPlay(state, seat, card);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const s = clone(state);
  const events = [];
  s.hands[seat] = s.hands[seat].filter((c) => c !== card);
  s.currentTrick.plays.push({ seat, card });
  events.push({ type: 'cardPlayed', seat, card, visibleTo: 'all' });
  if (isJoker(card)) {
    events.push({ type: 'jokerPlayed', seat, card, trickNumber: s.completedTricks.length + 1, visibleTo: 'all' });
  }
  if (s.trump.suit && !s.trump.revealed && cardSuit(card) === s.trump.suit) {
    s.trump.revealed = true;
    s.trump.revealedBy = seat;
    events.push({ type: 'trumpRevealed', seat, suit: s.trump.suit, reason: 'played', visibleTo: 'all' });
    markRevealed(s, events, seat);
  }
  if (s.currentTrick.plays.length === 4) {
    moveTo(s, PHASES.TRICK_COMPLETED);
    s.turnSeat = null;
  } else {
    s.turnSeat = nextSeat(seat);
    events.push({ type: 'turnChanged', seat: s.turnSeat, phase: s.phase, visibleTo: 'all' });
  }
  return { state: s, events };
}

function trickPoints(plays, profile) {
  return plays.reduce((a, p) => a + calculateCardPoints(p.card, profile), 0);
}

function completeTrick(state) {
  if (state.phase !== PHASES.TRICK_COMPLETED) {
    throw new GameError('INVALID_PHASE', 'No completed trick to resolve');
  }
  const scoring = require('./scoring');
  const s = clone(state);
  const trick = s.currentTrick;
  const winnerSeat = determineTrickWinner(trick, s.trump.suit, s.profile);
  const number = s.completedTricks.length + 1;
  const bonus = scoring.calculateLastTrickBonus(number, s.profile);
  const points = trickPoints(trick.plays, s.profile) + bonus;
  const team = teamOf(winnerSeat);
  s.scores[team].points += points;
  s.scores[team].tricks += 1;
  s.completedTricks.push({
    leadSeat: trick.leadSeat,
    plays: trick.plays,
    winnerSeat,
    points,
    bonus,
    revealedBy: trick.revealedBy,
  });
  const events = [
    { type: 'trickCompleted', winnerSeat, points, bonus, trickNumber: number, plays: trick.plays.map((p) => ({ ...p })), visibleTo: 'all' },
    { type: 'scoreUpdated', scores: JSON.parse(JSON.stringify(s.scores)), visibleTo: 'all' },
  ];
  if (number >= TRICKS_PER_ROUND) {
    s.currentTrick = null;
    s.turnSeat = null;
    moveTo(s, PHASES.ROUND_SCORING);
  } else {
    s.currentTrick = { leadSeat: winnerSeat, plays: [], revealedBy: null };
    s.turnSeat = winnerSeat;
    moveTo(s, PHASES.GAME_PLAYING);
    events.push({ type: 'turnChanged', seat: winnerSeat, phase: s.phase, visibleTo: 'all' });
  }
  return { state: s, events };
}

module.exports = {
  computeLegalCards,
  getLegalCards,
  validateFollowSuit,
  validateTrumpRules,
  validateCardPlay,
  determineTrickWinner,
  playCard,
  completeTrick,
  trickPoints,
};
