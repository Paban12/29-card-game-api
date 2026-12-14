'use strict';

const { cardSuit, calculateCardPoints } = require('../deck');

// Extra points a robot must expect beyond the break-even before it risks the multiplier.
// EASY almost never doubles; HARD / EXPERT decide on hand strength versus the contract.
const DOUBLE_MARGIN = { EASY: 8, MEDIUM: 4.5, HARD: 2.5, EXPERT: 1.5 };
const REDOUBLE_MARGIN = { EASY: 8, MEDIUM: 4, HARD: 2.5, EXPERT: 1.5 };

// Expected card points of my team: my own 8 cards plus a third of what I do not hold for my partner
// (the other 20 cards are spread over three unknown hands), plus half of the last-trick bonus.
function expectedTeamPoints(view, profile, trumpBonus) {
  const mine = view.myCards.reduce((a, c) => a + calculateCardPoints(c, profile), 0);
  const total = Object.values(profile.cardPoints).reduce((a, v) => a + v, 0) * 4; // 28 for the standard deck
  return mine + (total - mine) / 3 + trumpBonus + profile.lastTrickBonus * 0.5;
}

// Probability model. Strength decides, randomness keeps robots from being predictable (and from doubling every deal).
// EASY ignores strength: a flat random chance. Others: chance rises with the surplus over the break-even margin.
const EASY_DOUBLE_CHANCE = 0.07;
const MAX_DOUBLE_CHANCE = { MEDIUM: 0.5, HARD: 0.6, EXPERT: 0.65 };
const MAX_REDOUBLE_CHANCE = { MEDIUM: 0.3, HARD: 0.4, EXPERT: 0.5 };
const NOISE_FLOOR = { MEDIUM: 0.02, HARD: 0.01, EXPERT: 0.01 }; // bluff / misjudgement chance on a weak hand

const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function doubleChance(difficulty, surplus) {
  if (difficulty === 'EASY') return EASY_DOUBLE_CHANCE;
  return Math.max(NOISE_FLOOR[difficulty], MAX_DOUBLE_CHANCE[difficulty] * sigmoid(surplus * 1.1));
}

function redoubleChance(difficulty, surplus) {
  if (difficulty === 'EASY') return 0.02;
  if (surplus < 0) return 0;
  return MAX_REDOUBLE_CHANCE[difficulty] * sigmoid(surplus * 1.1);
}

function decideDouble(view, difficulty, profile, rand = Math.random) {
  const d = view.doubling;
  const bid = view.contract ? view.contract.amount : profile.minBid;
  // Opponents break even when they keep the declarer below the bid: they need (total + bonus) - bid + 1 points.
  const need = 28 + profile.lastTrickBonus - bid + 1;
  if (d.canDouble) {
    const est = expectedTeamPoints(view, profile, 0);
    const surplus = est - (need + DOUBLE_MARGIN[difficulty]);
    return rand() < doubleChance(difficulty, surplus) ? { type: 'double' } : { type: 'decline' };
  }
  if (d.canRedouble) {
    // The declarer team knows its trump suit: every trump card in hand adds weight.
    const suit = view.trump && view.trump.suit;
    const trumps = suit ? view.myCards.filter((c) => cardSuit(c) === suit).length : 0;
    const est = expectedTeamPoints(view, profile, trumps * 0.8);
    const surplus = est - (bid + REDOUBLE_MARGIN[difficulty]);
    return rand() < redoubleChance(difficulty, surplus) ? { type: 'redouble' } : { type: 'decline' };
  }
  return { type: 'decline' };
}
module.exports = { decideDouble };
