'use strict';

const { cardSuit, calculateCardPoints } = require('../deck');
const { SUITS } = require('../rule-profile');

const RANK_WEIGHT = { J: 5, 9: 4, A: 2.2, 10: 2, K: 1, Q: 0.8, 8: 0.4, 7: 0.2 };

function suitScore(hand, suit, profile) {
  const cards = hand.filter((c) => cardSuit(c) === suit);
  let v = cards.length * 2;
  cards.forEach((c) => {
    v += RANK_WEIGHT[c.slice(0, -1)] + calculateCardPoints(c, profile) * 0.3;
  });
  return v;
}

function decideTrump(view, difficulty, profile) {
  const hand = view.myCards;
  let best = null;
  let bestScore = -Infinity;
  SUITS.forEach((suit) => {
    const cards = hand.filter((c) => cardSuit(c) === suit);
    let score;
    if (difficulty === 'EASY') {
      score = cards.length * 10 + cards.reduce((a, c) => a + calculateCardPoints(c, profile), 0);
    } else {
      score = suitScore(hand, suit, profile);
      // A lone low card makes a poor trump; a long suit with J/9 is best.
      if (cards.length <= 1 && difficulty !== 'MEDIUM') score -= 1.5;
    }
    if (score > bestScore) {
      bestScore = score;
      best = suit;
    }
  });
  const sevenOk = view.rules && view.rules.seventhCardMode;
  if (sevenOk && (difficulty === 'EASY' ? Math.random() < 0.3 : bestScore < 13 && Math.random() < 0.5)) {
    return { type: 'trump', mode: 'SEVENTH_CARD' };
  }
  return { type: 'trump', suit: best };
}

module.exports = { decideTrump, suitScore };
