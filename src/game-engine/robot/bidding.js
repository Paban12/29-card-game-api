'use strict';

const { cardSuit, calculateCardPoints } = require('../deck');
const { SUITS } = require('../rule-profile');
const { partnerOf } = require('./memory');

// Rough strength of the first 4 cards (the only cards known while bidding).
function handStrength(hand, profile) {
  let pts = 0;
  let jacks = 0;
  let nines = 0;
  const bySuit = {};
  hand.forEach((c) => {
    pts += calculateCardPoints(c, profile);
    const r = c.slice(0, -1);
    if (r === 'J') jacks++;
    if (r === '9') nines++;
    const s = cardSuit(c);
    (bySuit[s] = bySuit[s] || []).push(r);
  });
  let longest = 0;
  let pair = 0;
  SUITS.forEach((s) => {
    const l = (bySuit[s] || []).length;
    if (l > longest) longest = l;
    if ((bySuit[s] || []).includes('J') && (bySuit[s] || []).includes('9')) pair = 2;
  });
  return pts + 1.5 * jacks + 0.5 * nines + (longest >= 3 ? 1.5 : 0) + (longest === 4 ? 1 : 0) + pair;
}

function estimateBid(hand, difficulty, profile) {
  const s = handStrength(hand, profile);
  const adj = { EASY: -1, MEDIUM: 0, HARD: 0, EXPERT: 0 }[difficulty] || 0;
  return Math.floor(13 + s + adj);
}

function decideBid(view, difficulty, profile) {
  const b = view.bidding;
  const me = view.mySeat;
  const min = b.nextMinBid;
  const est = Math.min(profile.maxBid, estimateBid(view.myCards, difficulty, profile));
  const pass = () => (b.canPass ? { type: 'pass' } : { type: 'bid', amount: min });
  if (min > profile.maxBid) return pass();

  const partnerLeads = b.highestBidderSeat === partnerOf(me);
  if (partnerLeads) {
    // Partner awareness: only overbid a partner with a clearly stronger hand.
    const margin = difficulty === 'EASY' ? 99 : difficulty === 'MEDIUM' ? 2 : 3;
    if (est >= b.currentBid + margin) return { type: 'bid', amount: min };
    return pass();
  }
  if (est >= min) {
    // Strong hands jump a little when first to speak; others raise by one step.
    let amount = min;
    if ((difficulty === 'HARD' || difficulty === 'EXPERT') && b.currentBid === null && est - min >= 3) {
      amount = Math.min(est - 1, min + 2);
    }
    return { type: 'bid', amount: Math.max(min, Math.min(amount, profile.maxBid)) };
  }
  return pass();
}

module.exports = { decideBid, estimateBid, handStrength };
