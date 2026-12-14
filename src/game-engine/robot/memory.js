'use strict';

const { createDeck, cardSuit, isJoker } = require('../deck');
const { leadSuitOf } = require('../jokers');

const partnerOf = (seat) => (seat + 2) % 4;

// Builds what a robot can legitimately know from its own-seat view.
// useHistory=false limits knowledge to the current trick (MEDIUM); true uses all played cards.
function buildMemory(view, options) {
  const useHistory = !options || options.useHistory !== false;
  const useVoids = !options || options.useVoids !== false;
  const played = new Set();
  const voids = { 0: new Set(), 1: new Set(), 2: new Set(), 3: new Set() };
  const tricks = [];
  if (useHistory || useVoids) (view.completedTricks || []).forEach((t) => tricks.push(t));
  const current = view.currentTrick && view.currentTrick.plays.length ? view.currentTrick : null;
  if (current) tricks.push(current);

  tricks.forEach((t) => {
    const lead = leadSuitOf(t.plays);
    t.plays.forEach((p) => {
      if (useVoids && lead && !isJoker(p.card) && cardSuit(p.card) !== lead) voids[p.seat].add(lead);
    });
  });
  if (useHistory) {
    tricks.forEach((t) => t.plays.forEach((p) => played.add(p.card)));
  } else if (current) {
    current.plays.forEach((p) => played.add(p.card));
  }
  const mine = new Set(view.myCards || []);
  const unseen = createDeck(options && options.profile).filter((c) => !played.has(c) && !mine.has(c));
  const handSizes = {};
  (view.players || []).forEach((p) => {
    handSizes[p.seat] = p.cardCount;
  });
  return { played, unseen, voids, handSizes, partner: partnerOf(view.mySeat) };
}

module.exports = { buildMemory, partnerOf };
