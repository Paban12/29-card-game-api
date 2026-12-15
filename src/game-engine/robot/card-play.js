'use strict';

const { cardSuit, calculateCardPoints, calculateCardRank, isJoker } = require('../deck');
const { computeLegalCards, determineTrickWinner } = require('../tricks');
const { TRICKS_PER_ROUND } = require('../rule-profile');
const { buildMemory, partnerOf } = require('./memory');

const LEVEL = { EASY: 0, MEDIUM: 1, HARD: 2, EXPERT: 3 };

function beats(c, best, lead, trump) {
  const cs = cardSuit(c);
  const bs = cardSuit(best);
  if (cs === bs) return null; // caller compares ranks
  if (trump && cs === trump && bs !== trump) return true;
  return false;
}

function makeBeats(profile, lead, trump) {
  return (c, best) => {
    const r = beats(c, best, lead, trump);
    if (r === null) return calculateCardRank(c, profile) > calculateCardRank(best, profile);
    return r;
  };
}

function legalFromView(view, profile) {
  if (view.legalCards && view.legalCards.length) return view.legalCards;
  return computeLegalCards({
    hand: view.myCards,
    seat: view.mySeat,
    trick: view.currentTrick,
    trump: view.trump && view.trump.suit ? { suit: view.trump.suit, revealed: view.trump.revealed } : null,
    profile,
  });
}

const cardValue = (c, profile) => calculateCardPoints(c, profile) * 10 + calculateCardRank(c, profile);

function pickLowest(cards, profile) {
  return cards.slice().sort((a, b) => cardValue(a, profile) - cardValue(b, profile))[0];
}

function trickWinnerSeat(plays, trump, profile) {
  return determineTrickWinner({ plays }, trump, profile);
}

/* ---------------- EASY: simple heuristics ---------------- */
function decideEasy(view, legal, profile) {
  const me = view.mySeat;
  const partner = partnerOf(me);
  const trump = view.trump.suit || null;
  const plays = view.currentTrick ? view.currentTrick.plays : [];
  if (Math.random() < 0.08) return legal[Math.floor(Math.random() * legal.length)];
  if (plays.length === 0) {
    const bySuit = {};
    legal.forEach((c) => (bySuit[cardSuit(c)] = bySuit[cardSuit(c)] || []).push(c));
    let suits = Object.keys(bySuit).filter((s) => s !== trump);
    if (!suits.length) suits = Object.keys(bySuit);
    suits.sort((a, b) => bySuit[b].length - bySuit[a].length);
    return pickLowest(bySuit[suits[0]], profile);
  }
  const cur = trickWinnerSeat(plays, trump, profile);
  const trickPts = plays.reduce((a, p) => a + calculateCardPoints(p.card, profile), 0);
  if (cur === partner) return pickLowest(legal, profile);
  const winners = legal.filter((c) => trickWinnerSeat(plays.concat({ seat: me, card: c }), trump, profile) === me);
  if (winners.length && trickPts > 0) return pickLowest(winners, profile);
  return pickLowest(legal, profile);
}

/* ---------------- MEDIUM / HARD / EXPERT: probability based ---------------- */
function opponentBeatProb(seat, bestCard, lead, ctx) {
  const { mem, trump, profile } = ctx;
  const voidSet = mem.voids[seat];
  const unseenJokers = mem.unseen.filter(isJoker).length;
  const possible = mem.unseen.filter((c) => !isJoker(c) && !voidSet.has(cardSuit(c)));
  const U = possible.length;
  if (U === 0) return 0;
  const h = Math.min(mem.handSizes[seat] || 0, U);
  if (h === 0) return 0;
  const beatsFn = makeBeats(profile, lead, trump);
  const L = possible.filter((c) => cardSuit(c) === lead).length;
  const pHasLead = L === 0 || voidSet.has(lead) ? 0 : 1 - Math.pow(1 - L / U, h);
  const leadBeaters = possible.filter((c) => cardSuit(c) === lead && beatsFn(c, bestCard)).length;
  let pBeatLead = 0;
  if (leadBeaters > 0 && pHasLead > 0) {
    const nl = Math.max(1, (h * L) / U / pHasLead);
    pBeatLead = pHasLead * (1 - Math.pow(1 - leadBeaters / L, nl));
  }
  let pTrump = 0;
  const pVoid = 1 - pHasLead;
  if (pVoid > 0 && cardSuit(bestCard) !== trump) {
    if (trump && lead !== trump) {
      const pool = U - L;
      const tb = possible.filter((c) => cardSuit(c) === trump && beatsFn(c, bestCard)).length;
      if (pool > 0 && tb > 0) pTrump = pVoid * (1 - Math.pow(1 - tb / pool, h));
    } else if (!trump) {
      pTrump = pVoid * 0.2;
    }
  } else if (pVoid > 0 && trump && cardSuit(bestCard) === trump && lead !== trump) {
    const pool = U - L;
    const tb = possible.filter((c) => cardSuit(c) === trump && beatsFn(c, bestCard)).length;
    if (pool > 0 && tb > 0) pTrump = pVoid * (1 - Math.pow(1 - tb / pool, h));
  }
  let pJoker = 0;
  if (unseenJokers > 0 && !isJoker(bestCard)) {
    const pool = U + unseenJokers;
    pJoker = 1 - Math.pow(1 - unseenJokers / pool, h);
  }
  return 1 - (1 - pBeatLead) * (1 - pTrump) * (1 - pJoker);
}

function totalRoundPoints(profile) {
  const per = Object.values(profile.cardPoints).reduce((a, b) => a + b, 0);
  const jk = profile.jokerMode ? (profile.jokerPoints || 0) * (profile.jokerPick ? 1 : profile.jokerCount) : 0;
  return per * 4 + jk + profile.lastTrickBonus;
}

function contractWeight(view, profile) {
  if (!view.contract) return 1;
  const total = totalRoundPoints(profile);
  const mine = view.scores[view.myTeam].points;
  const taken = view.scores.A.points + view.scores.B.points;
  const remaining = Math.max(0, total - taken);
  const declarer = view.contract.teamId === view.myTeam;
  const target = view.contract.adjustedBid === undefined ? view.contract.amount : view.contract.adjustedBid; // trump pair adjusted bid
  const needed = declarer ? target - mine : total - target + 1 - mine;
  if (needed <= 0) return 0.6;
  if (remaining <= 0) return 1;
  const ratio = Math.min(1.2, needed / remaining);
  return 0.6 + 0.8 * ratio;
}

function evaluateCard(card, ctx) {
  const { view, profile, trump, mem, level, me, partner } = ctx;
  const plays = view.currentTrick ? view.currentTrick.plays : [];
  const newPlays = plays.concat({ seat: me, card });
  const winner = trickWinnerSeat(newPlays, trump, profile);
  const best = newPlays.find((p) => p.seat === winner).card;
  const lead = cardSuit(newPlays[0].card);
  const remaining = [];
  for (let k = 1; k <= 4 - newPlays.length; k++) remaining.push((me + k) % 4);
  const teamWinning = winner === me || winner === partner;
  let pTeam;
  if (teamWinning) {
    pTeam = 1;
    remaining.forEach((s) => {
      if (s !== partner) pTeam *= 1 - opponentBeatProb(s, best, lead, ctx);
    });
  } else if (remaining.includes(partner)) {
    const pb = opponentBeatProb(partner, best, lead, ctx);
    const oppAfter = remaining.filter((s) => s !== partner && remaining.indexOf(s) > remaining.indexOf(partner)).length;
    pTeam = pb * Math.pow(0.75, oppAfter);
  } else {
    pTeam = 0;
  }
  const number = view.completedTricks.length + 1;
  const bonus = number === TRICKS_PER_ROUND ? profile.lastTrickBonus : 0;
  const tp = newPlays.reduce((a, p) => a + calculateCardPoints(p.card, profile), 0) + remaining.length * 0.45 + bonus;
  const w = level >= LEVEL.EXPERT ? contractWeight(view, profile) : 1;
  let value = (2 * pTeam - 1) * tp * w;
  const rankNorm = isJoker(card) ? 1 : calculateCardRank(card, profile) / 7;
  let cost = 0.9 * rankNorm;
  if (trump && cardSuit(card) === trump) cost += 0.7 * (0.4 + rankNorm);
  // A joker is saved for a high-point trick or to beat trump: its cost shrinks as tricks run out.
  if (isJoker(card)) cost = 0.6 + 2.2 * Math.max(0, TRICKS_PER_ROUND - number + 1) / TRICKS_PER_ROUND;
  // Slight preference for dumping from long suits when nothing is at stake.
  value -= cost;
  if (plays.length === 0 && level >= LEVEL.HARD) {
    // Lead from a suit where we hold the master card; avoid breaking ten/ace of a suit still holding J/9 outside.
    value -= 0.05 * calculateCardPoints(card, profile);
  }
  return value;
}

function shouldReveal(view, ctx) {
  if (!view.canRevealTrump || ctx.level < LEVEL.MEDIUM) return false;
  if (view.mySeat === view.trump.declarerSeat) return false;
  const plays = view.currentTrick ? view.currentTrick.plays : [];
  if (!plays.length) return false;
  const cur = trickWinnerSeat(plays, ctx.trump, ctx.profile);
  if (cur === ctx.me || cur === ctx.partner) return false;
  const pts = plays.reduce((a, p) => a + calculateCardPoints(p.card, ctx.profile), 0);
  return pts >= (ctx.level === LEVEL.MEDIUM ? 2 : 1);
}

function decideCard(view, difficulty, profile) {
  const level = LEVEL[difficulty] === undefined ? LEVEL.MEDIUM : LEVEL[difficulty];
  const legal = legalFromView(view, profile);
  if (!legal.length) return null;
  const me = view.mySeat;
  const partner = partnerOf(me);
  const trump = view.trump && view.trump.suit ? view.trump.suit : null;
  if (level === LEVEL.EASY) {
    return { type: 'play', card: decideEasy(view, legal, profile) };
  }
  const mem = buildMemory(view, { useHistory: level >= LEVEL.HARD, useVoids: level >= LEVEL.HARD, profile });
  const ctx = { view, profile, trump, mem, level, me, partner };
  if (shouldReveal(view, ctx)) return { type: 'reveal' };
  if (legal.length === 1) return { type: 'play', card: legal[0] };
  let bestCard = legal[0];
  let bestVal = -Infinity;
  legal.forEach((c) => {
    const v = evaluateCard(c, ctx);
    if (v > bestVal + 1e-9) {
      bestVal = v;
      bestCard = c;
    }
  });
  return { type: 'play', card: bestCard };
}

module.exports = { decideCard, evaluateCard, opponentBeatProb, contractWeight };
