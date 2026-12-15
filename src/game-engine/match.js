'use strict';

const { GameError } = require('./errors');
const { resolveProfile } = require('./rule-profile');
const sm = require('./state-machine');
const bidding = require('./bidding');
const tricks = require('./tricks');
const scoring = require('./scoring');

const { PHASES, clone, nextSeat } = sm;

function totalRoundsOf(profile, extraRounds = 0) {
  if (profile.matchMode === 'rounds') return profile.matchRounds + extraRounds;
  if (profile.matchMode === 'single') return 1;
  return profile.maxRounds || null;
}

function createMatch(opts) {
  const o = opts || {};
  const profile = resolveProfile(o.profile);
  return {
    profile,
    players: (o.players || []).map((p) => ({ ...p })),
    scores: { A: 0, B: 0 },
    target: profile.targetScore,
    roundNumber: 1,
    dealerSeat: Number.isInteger(o.dealerSeat) ? o.dealerSeat : profile.firstDealerSeat,
    extraRounds: 0,
    totalRounds: totalRoundsOf(profile),
    status: 'IN_PROGRESS',
    winnerTeam: null,
    draw: false,
    history: [],
  };
}

// Compact per-round record kept in match.history[].summary and exposed to clients.
function summarizeRound(round, result, matchScoreAfter) {
  return {
    round,
    dealerSeat: result.dealerSeat === undefined ? null : result.dealerSeat,
    declarerSeat: result.declarerSeat,
    declarerTeam: result.declarerTeam,
    bid: result.contractAmount,
    teamPoints: { ...result.teamPoints },
    success: result.made,
    multiplier: result.multiplier,
    gamePointsDelta: { ...result.gamePointsDelta },
    matchScore: { A: matchScoreAfter.A, B: matchScoreAfter.B },
    hasTrumpPair: !!result.hasTrumpPair,
    pairOwnerTeam: result.pairOwnerTeam === undefined ? null : result.pairOwnerTeam,
    trumpSuit: result.trumpSuit === undefined ? null : result.trumpSuit,
    originalBid: result.originalBid === undefined ? result.contractAmount : result.originalBid,
    pairAdjustment: result.pairAdjustment || 0,
    adjustedBid: result.adjustedBid === undefined ? result.contractAmount : result.adjustedBid,
  };
}

const roundResultsOf = (m) => m.history.map((h) => h.summary);

function startMatchRound(matchState, rng, extra) {
  if (matchState.status !== 'IN_PROGRESS') throw new GameError('MATCH_COMPLETED', 'Match already completed');
  return sm.createGame({
    ...(extra || {}),
    players: matchState.players,
    profile: matchState.profile,
    dealerSeat: matchState.dealerSeat,
    roundNumber: matchState.roundNumber,
    totalRounds: matchState.totalRounds,
    roundResults: roundResultsOf(matchState),
    matchScore: { A: matchState.scores.A, B: matchState.scores.B, target: matchState.target },
    rng,
  });
}

function calculateMatchScore(matchState, gameResult) {
  if (!gameResult) throw new GameError('NO_RESULT', 'Game result required');
  if (matchState.status !== 'IN_PROGRESS') throw new GameError('MATCH_COMPLETED', 'Match already completed');
  const m = clone(matchState);
  const p = m.profile;
  m.scores.A += gameResult.gamePointsDelta.A;
  m.scores.B += gameResult.gamePointsDelta.B;
  m.history.push({
    round: m.roundNumber,
    result: clone(gameResult),
    summary: summarizeRound(m.roundNumber, gameResult, m.scores),
  });
  let winner = null;
  let draw = false;
  if (p.matchMode === 'single') {
    winner = gameResult.winnerTeam;
  } else if (p.matchMode === 'rounds') {
    if (m.roundNumber >= p.matchRounds + m.extraRounds) {
      if (m.scores.A !== m.scores.B) winner = m.scores.A > m.scores.B ? 'A' : 'B';
      else if (p.tieBreak === 'EXTRA_ROUND' && m.extraRounds < p.maxExtraRounds) {
        m.extraRounds += 1;
        m.totalRounds = totalRoundsOf(p, m.extraRounds);
      } else draw = true;
    }
  } else if (m.scores.A >= m.target || m.scores.B <= -m.target) {
    winner = 'A';
  } else if (m.scores.B >= m.target || m.scores.A <= -m.target) {
    winner = 'B';
  } else if (p.maxRounds > 0 && m.roundNumber >= p.maxRounds) {
    winner = m.scores.A === m.scores.B ? gameResult.winnerTeam : m.scores.A > m.scores.B ? 'A' : 'B';
  }
  const events = [
    { type: 'scoreUpdated', matchScore: { A: m.scores.A, B: m.scores.B, target: m.target }, visibleTo: 'all' },
  ];
  if (winner || draw) {
    m.status = 'COMPLETED';
    m.winnerTeam = winner;
    m.draw = draw;
    events.push({ type: 'matchCompleted', winnerTeam: winner, draw, scores: { ...m.scores }, visibleTo: 'all' });
  } else {
    m.roundNumber += 1;
    if (p.rotateDealer) m.dealerSeat = nextSeat(m.dealerSeat);
  }
  return { state: m, events };
}

// Resolves any automatic (non-player) phase. Loops until a player action is required.
function autoAdvance(state, rng) {
  let s = state;
  const events = [];
  for (let guard = 0; guard < 20; guard++) {
    let r = null;
    if (s.phase === PHASES.BIDDING_COMPLETED) r = bidding.completeAuction(s, rng);
    else if (s.phase === PHASES.TRICK_COMPLETED) r = tricks.completeTrick(s);
    else if (s.phase === PHASES.ROUND_SCORING) r = scoring.completeGame(s);
    if (!r) break;
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

module.exports = { createMatch, startMatchRound, calculateMatchScore, autoAdvance, summarizeRound, roundResultsOf, totalRoundsOf };
