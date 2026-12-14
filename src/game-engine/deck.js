'use strict';

const crypto = require('crypto');
const { GameError } = require('./errors');
const { SUITS, RANKS, DEFAULT_RULE_PROFILE } = require('./rule-profile');

const JOKERS = Object.freeze(['JK1', 'JK2']);
const isJoker = (card) => typeof card === 'string' && JOKERS.includes(card);

function parseCard(card) {
  if (isJoker(card)) return { rank: 'JK', suit: 'JK', joker: true };
  if (typeof card !== 'string' || card.length < 2 || card.length > 3) {
    throw new GameError('INVALID_CARD', 'Invalid card: ' + String(card));
  }
  const suit = card.slice(-1);
  const rank = card.slice(0, -1);
  if (!SUITS.includes(suit) || !RANKS.includes(rank)) {
    throw new GameError('INVALID_CARD', 'Invalid card: ' + card);
  }
  return { rank, suit };
}

function isValidCard(card) {
  try {
    parseCard(card);
    return true;
  } catch (e) {
    return false;
  }
}

const cardSuit = (card) => (isJoker(card) ? 'JK' : card.slice(-1));
const cardRankSymbol = (card) => card.slice(0, -1);

// With a joker profile (and no joker pick) JK1 replaces 7C and JK2 replaces 7S: still 32 cards.
function createDeck(profile) {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(r + s);
  if (profile && profile.jokerMode && !profile.jokerPick) {
    deck[deck.indexOf('7C')] = 'JK1';
    if (profile.jokerCount === 2) deck[deck.indexOf('7S')] = 'JK2';
  }
  return deck;
}

// rng: any object with randomInt(min, maxExclusive); defaults to node crypto.
function shuffleDeck(deck, rng) {
  const r = rng || crypto;
  const a = deck.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = r.randomInt(0, i + 1);
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

// Higher number = stronger card inside its suit.
function calculateCardRank(card, profile) {
  const p = profile || DEFAULT_RULE_PROFILE;
  if (isJoker(card)) return 100;
  const { rank } = parseCard(card);
  return p.rankOrder.length - 1 - p.rankOrder.indexOf(rank);
}

function calculateCardPoints(card, profile) {
  const p = profile || DEFAULT_RULE_PROFILE;
  if (isJoker(card)) return p.jokerMode ? p.jokerPoints || 0 : 0;
  const { rank } = parseCard(card);
  return p.cardPoints[rank];
}

function sortHand(hand, profile) {
  return hand.slice().sort((a, b) => {
    const sa = SUITS.indexOf(cardSuit(a));
    const sb = SUITS.indexOf(cardSuit(b));
    if (sa !== sb) return sa - sb;
    return calculateCardRank(b, profile) - calculateCardRank(a, profile);
  });
}

module.exports = {
  JOKERS,
  isJoker,
  parseCard,
  isValidCard,
  cardSuit,
  cardRankSymbol,
  createDeck,
  shuffleDeck,
  calculateCardRank,
  calculateCardPoints,
  sortHand,
};
