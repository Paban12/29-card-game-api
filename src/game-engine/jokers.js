'use strict';

/**
 * Joker variant (profile.jokerMode). Pure helpers + the JOKER_PICK phase.
 *
 * Deck: jokers REPLACE 7C (JK1) and 7S (JK2), so the deck stays 32 cards / 8 per player. With jokerPick the jokers are
 * NOT in the deck; the declarer may draw one at JOKER_PICK from 4 face-down slots and swaps it for their lowest
 * non-point card (that card leaves play).
 * A joker never satisfies or breaks follow-suit. The trick suit is the suit of the first non-joker card (null while only
 * jokers were led, then any card may be played).
 */

const crypto = require('crypto');
const { GameError } = require('./errors');
const { SUITS } = require('./rule-profile');
const deck = require('./deck');
const sm = require('./state-machine');

const { PHASES, moveTo, clone } = sm;
const { isJoker, cardSuit } = deck;
const SLOTS = 4;

/** Suit that must be followed in a trick, or null when the lead is (still only) jokers / the trick is empty. */
function leadSuitOf(plays) {
  for (const p of plays || []) if (!isJoker(p.card)) return cardSuit(p.card);
  return null;
}

/**
 * Winner among the jokers of a trick, or null. When jokerHighest is false and the top trump card is in the trick, that
 * card wins (the joker ranks just below the highest trump and above everything else).
 */
function jokerWinner(plays, trump, profile) {
  const jokers = plays.filter((p) => isJoker(p.card));
  if (!jokers.length) return null;
  const j = profile.jokerPriority === 'LAST_PLAYED' ? jokers[jokers.length - 1] : jokers[0];
  if (profile.jokerHighest !== false || !trump) return j;
  const top = profile.rankOrder[0] + trump;
  const topPlay = plays.find((p) => p.card === top);
  return topPlay || j;
}

function describeJokerRules(profile) {
  return {
    jokerMode: !!profile.jokerMode,
    jokerCount: profile.jokerCount,
    jokerPoints: profile.jokerPoints,
    jokerHighest: profile.jokerHighest,
    jokerPriority: profile.jokerPriority,
    jokerTrumpInteraction: profile.jokerHighest ? 'BEATS_TRUMP' : 'BELOW_TRUMP',
    jokerPlayRestriction: profile.jokerPlayRestriction,
    jokerPick: !!profile.jokerPick,
  };
}

/** Jokers played so far this round (public information). */
function playedJokers(state) {
  const out = [];
  (state.completedTricks || []).forEach((t, i) => t.plays.forEach((p) => isJoker(p.card) && out.push({ seat: p.seat, card: p.card, trickNumber: i + 1 })));
  if (state.currentTrick) {
    const n = (state.completedTricks || []).length + 1;
    state.currentTrick.plays.forEach((p) => isJoker(p.card) && out.push({ seat: p.seat, card: p.card, trickNumber: n }));
  }
  return out;
}

/** All card points that exist in this round (deck minus swapped-out cards, plus a picked joker) + last trick bonus. */
function totalPointsInPlay(state) {
  const p = state.profile;
  let cards = deck.createDeck(p).filter((c) => !(state.removedCards || []).includes(c));
  const picked = state.jokerPick && state.jokerPick.hit ? [state.jokerPick.joker] : [];
  cards = cards.concat(picked);
  return cards.reduce((a, c) => a + deck.calculateCardPoints(c, p), 0) + p.lastTrickBonus;
}

/** Declarer-private + public joker pick view. */
function jokerPickView(s, seat) {
  const p = s.profile;
  const jp = s.jokerPick;
  if (!p.jokerPick) return { enabled: false, status: 'NONE' };
  const view = {
    enabled: true,
    status: jp ? jp.status : 'PENDING',
    declarerSeat: s.declarerSeat,
    slots: SLOTS,
    pickedSlot: jp ? jp.pickedSlot : null,
    hit: jp && jp.pickedSlot !== null ? jp.hit : null,
    canPick: s.phase === PHASES.JOKER_PICK && seat !== null && seat === s.declarerSeat,
  };
  if (jp && seat !== null && seat === jp.declarerSeat && jp.hit) {
    view.joker = jp.joker;
    view.swappedCard = jp.swappedCard;
  }
  return view;
}

function jokerStatusView(s, seat) {
  const p = s.profile;
  if (!p.jokerMode) return { enabled: false };
  const mine = seat === null ? 0 : s.hands[seat].filter(isJoker).length;
  return {
    enabled: true,
    ...describeJokerRules(p),
    inMyHand: mine,
    played: playedJokers(s),
    pick: jokerPickView(s, seat),
  };
}

/** Enter JOKER_PICK (draft state, from SECOND_CARD_DISTRIBUTION). */
function openJokerPick(s, events) {
  moveTo(s, PHASES.JOKER_PICK);
  s.jokerPick = { status: 'OPEN', declarerSeat: s.declarerSeat, slots: SLOTS, pickedSlot: null, hit: null, joker: null, swappedCard: null };
  s.turnSeat = s.declarerSeat;
  events.push({ type: 'jokerPickOpened', seat: s.declarerSeat, slots: SLOTS, visibleTo: 'all' });
  events.push({ type: 'turnChanged', seat: s.turnSeat, phase: s.phase, visibleTo: 'all' });
}

function validateJokerPick(state, seat, slot) {
  const no = (code, reason) => ({ valid: false, code, reason });
  if (!state.profile.jokerPick) return no('JOKER_PICK_DISABLED', 'Joker pick is not enabled');
  if (state.phase !== PHASES.JOKER_PICK) return no('INVALID_PHASE', 'Not in joker pick');
  if (seat !== state.declarerSeat) return no('NOT_DECLARER', 'Only the declarer picks a joker');
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) return no('INVALID_SLOT', 'Slot must be 0..3');
  if (state.jokerPick && state.jokerPick.pickedSlot !== null) return no('ALREADY_PICKED', 'Joker already picked');
  return { valid: true, code: null, reason: null };
}

/** Card the declarer gives up: lowest-ranked non-point card, never the face-down 7th card. */
function swapCandidate(s, seat) {
  const p = s.profile;
  const seventh = s.seventhCard ? s.seventhCard.card : null;
  const cards = s.hands[seat].filter((c) => !isJoker(c) && c !== seventh);
  const key = (c) => deck.calculateCardPoints(c, p) * 100 + deck.calculateCardRank(c, p) + (cardSuit(c) === s.trump.suit ? 50 : 0);
  return cards.sort((a, b) => key(a) - key(b))[0];
}

function pickJoker(state, seat, slot, rng) {
  const v = validateJokerPick(state, seat, slot);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const r = rng || crypto;
  const s = clone(state);
  const events = [];
  // server-side random mapping at pick time: jokerCount of the 4 slots hold a joker
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = r.randomInt(0, i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const jokerSlots = order.slice(0, s.profile.jokerCount);
  const idx = jokerSlots.indexOf(slot);
  const jp = s.jokerPick;
  jp.pickedSlot = slot;
  jp.hit = idx >= 0;
  jp.status = 'DONE';
  if (jp.hit) {
    jp.joker = idx === 0 ? 'JK1' : 'JK2';
    const out = swapCandidate(s, seat);
    jp.swappedCard = out;
    s.hands[seat] = deck.sortHand(s.hands[seat].filter((c) => c !== out).concat(jp.joker), s.profile);
    s.removedCards = (s.removedCards || []).concat(out);
  }
  events.push({ type: 'jokerSelected', seat, slot, hit: jp.hit, visibleTo: 'all' });
  if (jp.hit) events.push({ type: 'jokerPrivate', seat, slot, joker: jp.joker, swappedCard: jp.swappedCard, visibleTo: seat });
  require('./trump').afterPick(s, events);
  return { state: s, events };
}

module.exports = {
  SLOTS,
  SUITS,
  leadSuitOf,
  jokerWinner,
  describeJokerRules,
  playedJokers,
  totalPointsInPlay,
  jokerPickView,
  jokerStatusView,
  openJokerPick,
  validateJokerPick,
  pickJoker,
  swapCandidate,
};
