'use strict';

/**
 * 7th Card Mode (profile.seventhCardMode). At TRUMP_SELECTION the declarer may choose "Seventh card" instead of a suit.
 * Hidden trump: the declarer's LAST 4 cards (the second deal, still in the stock) are mapped by the server to 4 face-down
 * slots in a crypto-shuffled order (phase SEVENTH_CARD_PICK). The declarer picks a slot; that card's suit is the trump.
 * The slot -> card mapping never leaves the server. If the mapped card is a joker the next non-joker slot (wrapping) is used.
 * The card stays in the declarer's hand, face down for the others, and the normal trump-reveal rules reveal it.
 */

const crypto = require('crypto');
const { GameError } = require('./errors');
const { isJoker, cardSuit } = require('./deck');
const sm = require('./state-machine');

const { PHASES, moveTo } = sm;
const SLOTS = 4;
const MODE_SEVENTH = 'SEVENTH_CARD';
const MODE_SUIT = 'SUIT';

/** Lock rule: before reveal the declarer cannot play the face-down card unless it is the only legal card. */
function applySeventhLock(legal, seat, seventh, profile) {
  if (!profile || !profile.seventhCardLockedUntilReveal || !seventh) return legal;
  if (seventh.status !== 'HIDDEN' || seat !== seventh.seat) return legal;
  if (!legal.includes(seventh.card) || legal.length <= 1) return legal;
  return legal.filter((c) => c !== seventh.card);
}

function markRevealed(s, events, by) {
  if (!s.seventhCard || s.seventhCard.status === 'REVEALED') return;
  s.seventhCard.status = 'REVEALED';
  events.push({ type: 'seventhCardRevealed', seat: s.seventhCard.seat, card: s.seventhCard.card, suit: s.seventhCard.suit, by: by === undefined ? null : by, visibleTo: 'all' });
}

/** Per-viewer view: the card itself is visible to the declarer, or to everybody once revealed. Never contains the slot mapping. */
function seventhCardView(s, seat) {
  const enabled = !!s.profile.seventhCardMode;
  const sc = s.seventhCard;
  if (!enabled) return { enabled: false, selected: false, status: 'NONE' };
  const sp = s.seventhPick;
  const picking = !!sp && sp.pickedSlot === null && s.phase === PHASES.SEVENTH_CARD_PICK;
  const view = {
    enabled: true,
    phase: picking ? 'PICK' : sc ? 'DONE' : null,
    pickedSlot: sc ? sc.pickedSlot : null,
    selected: !!sc,
    status: sc ? sc.status : 'NONE',
    revealed: !!sc && sc.status === 'REVEALED',
    declarerSeat: sc ? sc.seat : s.declarerSeat,
    lockedUntilReveal: !!s.profile.seventhCardLockedUntilReveal,
  };
  if (picking) {
    view.canPick = seat !== null && seat === sp.declarerSeat;
    if (view.canPick) view.slots = SLOTS;
  }
  if (sc && (sc.status === 'REVEALED' || (seat !== null && seat === sc.seat))) {
    view.card = sc.card;
    view.suit = sc.suit;
  }
  return view;
}

/** Slot actually used: the picked slot, or the next non-joker slot (wrapping) when it holds a joker. */
function resolveSlot(slotMap, slot) {
  for (let i = 0; i < SLOTS; i++) {
    const idx = (slot + i) % SLOTS;
    if (!isJoker(slotMap[idx])) return idx;
  }
  return null;
}

/** Draft state at TRUMP_SELECTION -> SEVENTH_CARD_PICK. Called by trump.selectTrump. */
function openSeventhPick(s, seat, events, rng) {
  const r = rng && rng.randomInt ? rng : crypto;
  const cards = s.stock.slice(seat * 4, seat * 4 + 4);
  const slotMap = cards.slice();
  for (let i = slotMap.length - 1; i > 0; i--) {
    const j = r.randomInt(0, i + 1);
    [slotMap[i], slotMap[j]] = [slotMap[j], slotMap[i]];
  }
  s.pendingSecondDeal = { seat, cards: cards.slice() };
  s.seventhPick = { status: 'OPEN', declarerSeat: seat, slots: SLOTS, pickedSlot: null, usedSlot: null, slotMap };
  s.trump.declarerSeat = s.declarerSeat;
  s.trump.selectionMode = MODE_SEVENTH;
  moveTo(s, PHASES.SEVENTH_CARD_PICK);
  s.turnSeat = seat;
  events.push({ type: 'seventhCardPickOpened', seat, slots: SLOTS, visibleTo: 'all' });
  events.push({ type: 'seventhCardSlots', seat, slots: SLOTS, visibleTo: seat });
  events.push({ type: 'turnChanged', seat, phase: s.phase, visibleTo: 'all' });
}

function validateSeventhPick(state, seat, slot) {
  const no = (code, reason) => ({ valid: false, code, reason });
  if (!state.profile.seventhCardMode) return no('SEVENTH_CARD_DISABLED', '7th card mode is not enabled');
  const sp = state.seventhPick;
  if (!sp) return no('INVALID_PHASE', 'Not in 7th card pick');
  if (seat !== sp.declarerSeat) return no('NOT_DECLARER', 'Only the declarer picks the 7th card');
  if (sp.pickedSlot !== null) return no('ALREADY_PICKED', '7th card already picked');
  if (state.phase !== PHASES.SEVENTH_CARD_PICK) return no('INVALID_PHASE', 'Not in 7th card pick');
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) return no('INVALID_SLOT', 'Slot must be 0..3');
  return { valid: true, code: null, reason: null };
}

/** Declarer picks a face-down slot: the mapped card's suit becomes the hidden trump, then the second deal completes. */
function pickSeventhSlot(state, seat, slot) {
  const v = validateSeventhPick(state, seat, slot);
  if (!v.valid) throw new GameError(v.code, v.reason);
  const s = sm.clone(state);
  const events = [];
  const sp = s.seventhPick;
  const used = resolveSlot(sp.slotMap, slot);
  if (used === null) throw new GameError('SEVENTH_CARD_UNAVAILABLE', 'No 7th card could be determined');
  const card = sp.slotMap[used];
  sp.pickedSlot = slot;
  sp.usedSlot = used;
  sp.status = 'DONE';
  const open = s.profile.trumpMode === 'open';
  s.trump.suit = cardSuit(card);
  s.trump.revealed = open;
  s.seventhCard = { seat, card, suit: cardSuit(card), pickedSlot: slot, usedSlot: used, status: 'HIDDEN' };
  s.pendingSecondDeal = null;
  events.push({ type: 'trumpSelected', seat, mode: open ? 'open' : 'hidden', selectionMode: MODE_SEVENTH, ...(open ? { suit: s.trump.suit } : {}), visibleTo: 'all' });
  events.push({ type: 'trumpSuitPrivate', seat, suit: s.trump.suit, selectionMode: MODE_SEVENTH, visibleTo: seat });
  events.push({ type: 'seventhCardSelected', seat, status: 'HIDDEN', picked: true, slot, visibleTo: 'all' });
  events.push({ type: 'seventhCardPrivate', seat, card, suit: s.trump.suit, slot, status: 'HIDDEN', visibleTo: seat });
  const trump = require('./trump');
  trump.completeSecondDeal(s, events);
  if (open) markRevealed(s, events, null);
  trump.afterSecondDeal(s, events);
  return { state: s, events };
}

module.exports = {
  MODE_SEVENTH, MODE_SUIT, SLOTS, applySeventhLock, markRevealed, seventhCardView, openSeventhPick, validateSeventhPick, pickSeventhSlot, resolveSlot,
};
