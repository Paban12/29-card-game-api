'use strict';

const { GameError } = require('./errors');
const { SUITS } = require('./rule-profile');
const { sortHand, cardSuit, isJoker } = require('./deck');
const sm = require('./state-machine');
const { MODE_SEVENTH, MODE_SUIT, markRevealed } = require('./seventh-card');

const { PHASES, moveTo, clone, nextSeat } = sm;

// Lead suit of a trick: first non-joker card (jokers never set or satisfy the suit).
function leadSuitOf(plays) {
  for (const p of plays || []) if (!isJoker(p.card)) return cardSuit(p.card);
  return null;
}

// `choice` is a suit ('H'|'D'|'C'|'S'), 'SEVENTH_CARD' or { suit } / { mode: 'SEVENTH_CARD' }.
function normalizeChoice(choice) {
  if (choice && typeof choice === 'object') {
    if (choice.mode === MODE_SEVENTH && !choice.suit) return { mode: MODE_SEVENTH, suit: null };
    return { mode: MODE_SUIT, suit: choice.suit };
  }
  if (choice === MODE_SEVENTH) return { mode: MODE_SEVENTH, suit: null };
  return { mode: MODE_SUIT, suit: choice };
}

function validateTrumpSelection(state, seat, choice) {
  const c = normalizeChoice(choice);
  if (state.phase !== PHASES.TRUMP_SELECTION) return { valid: false, code: 'INVALID_PHASE', reason: 'Not in trump selection' };
  if (seat !== state.declarerSeat) return { valid: false, code: 'NOT_DECLARER', reason: 'Only the declarer selects trump' };
  if (state.trump && state.trump.suit) return { valid: false, code: 'ALREADY_SELECTED', reason: 'Trump already selected' };
  if (c.mode === MODE_SEVENTH) {
    if (!state.profile.seventhCardMode) return { valid: false, code: 'SEVENTH_CARD_DISABLED', reason: '7th card mode is not enabled' };
    return { valid: true, code: null, reason: null };
  }
  if (!SUITS.includes(c.suit)) return { valid: false, code: 'INVALID_SUIT', reason: 'Invalid suit' };
  return { valid: true, code: null, reason: null };
}

function firstLeaderSeat(s) {
  return s.profile.firstLeader === 'declarer' ? s.declarerSeat : nextSeat(s.dealerSeat);
}

function selectTrump(state, seat, choice, rng) {
  const v = validateTrumpSelection(state, seat, choice);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const c = normalizeChoice(choice);
  const s = clone(state);
  const events = [];
  const open = s.profile.trumpMode === 'open';
  s.trump.declarerSeat = s.declarerSeat;
  s.trump.selectionMode = c.mode;
  if (c.mode === MODE_SEVENTH) {
    // hidden trump: the declarer picks one of 4 face-down slots (their second-deal cards) in SEVENTH_CARD_PICK
    require('./seventh-card').openSeventhPick(s, seat, events, rng);
    return { state: s, events };
  }
  s.trump.suit = c.suit;
  s.trump.revealed = open;
  events.push({ type: 'trumpSelected', seat, mode: open ? 'open' : 'hidden', selectionMode: c.mode, ...(open ? { suit: s.trump.suit } : {}), visibleTo: 'all' });
  if (!open) events.push({ type: 'trumpSuitPrivate', seat, suit: s.trump.suit, selectionMode: c.mode, visibleTo: seat });
  completeSecondDeal(s, events);
  afterSecondDeal(s, events);
  return { state: s, events };
}

// Draft state in TRUMP_SELECTION or SEVENTH_CARD_PICK: deal the second 4 cards to every seat.
function completeSecondDeal(s, events) {
  moveTo(s, PHASES.SECOND_CARD_DISTRIBUTION);
  for (let st = 0; st < 4; st++) {
    s.hands[st] = sortHand(s.hands[st].concat(s.stock.slice(st * 4, st * 4 + 4)), s.profile);
    events.push({ type: 'cardsDistributed', stage: 2, seat: st, cards: s.hands[st].slice(), visibleTo: st });
  }
  s.stock = [];
}

function afterSecondDeal(s, events) {
  if (s.profile.jokerPick) require('./jokers').openJokerPick(s, events);
  else proceedToDoubling(s, events);
}
// Draft state in SECOND_CARD_DISTRIBUTION or JOKER_PICK -> DOUBLING (or straight to card play).
function proceedToDoubling(s, events) {
  if (s.profile.enableDouble) {
    require('./doubling').openDoubling(s, events);
  } else {
    s.doubling.state = 'LOCKED';
    beginPlay(s, events);
  }
}

const afterPick = proceedToDoubling;

// Moves a draft state (from SECOND_CARD_DISTRIBUTION, JOKER_PICK or DOUBLING) into card play and sets the first leader.
function beginPlay(s, events) {
  moveTo(s, PHASES.GAME_PLAYING);
  s.dealtHands = clone(s.hands); // trump pair is judged on the dealt hand, even after cards were played
  const leader = firstLeaderSeat(s);
  s.currentTrick = { leadSeat: leader, plays: [], revealedBy: null };
  s.turnSeat = leader;
  events.push({ type: 'turnChanged', seat: leader, phase: s.phase, visibleTo: 'all' });
}

// Explicit trump reveal request by the player to act.
function validateReveal(state, seat) {
  const no = (code, reason) => ({ valid: false, code, reason });
  if (state.phase !== PHASES.GAME_PLAYING) return no('INVALID_PHASE', 'Cards are not being played');
  if (state.turnSeat !== seat) return no('NOT_YOUR_TURN', 'Not your turn');
  const t = state.trump;
  if (!t.suit) return no('NO_TRUMP', 'Trump not selected');
  if (t.revealed) return no('ALREADY_REVEALED', 'Trump already revealed');
  const cond = state.profile.revealConditions;
  const trick = state.currentTrick;
  if (seat === state.declarerSeat && cond.declarerAnytime) return { valid: true, code: null, reason: null };
  if (cond.cannotFollow && trick && trick.plays.length > 0) {
    const lead = leadSuitOf(trick.plays);
    if (!lead) return no('REVEAL_NOT_ALLOWED', 'Trump cannot be revealed now');
    if (!state.hands[seat].some((c) => !isJoker(c) && cardSuit(c) === lead)) return { valid: true, code: null, reason: null };
    return no('CAN_FOLLOW_SUIT', 'You can follow suit');
  }
  return no('REVEAL_NOT_ALLOWED', 'Trump cannot be revealed now');
}

function revealTrump(state, seat) {
  const v = validateReveal(state, seat);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const s = clone(state);
  moveTo(s, PHASES.TRUMP_REVEAL);
  s.trump.revealed = true;
  s.trump.revealedBy = seat;
  s.currentTrick.revealedBy = seat;
  moveTo(s, PHASES.GAME_PLAYING);
  const events = [{ type: 'trumpRevealed', seat, suit: s.trump.suit, reason: 'requested', visibleTo: 'all' }];
  markRevealed(s, events, seat);
  return { state: s, events };
}

module.exports = {
  completeSecondDeal, afterSecondDeal, proceedToDoubling, afterPick, normalizeChoice, leadSuitOf, beginPlay, validateTrumpSelection, selectTrump, validateReveal, revealTrump, firstLeaderSeat,
};
