'use strict';

const { GameError } = require('./errors');
const { DEFAULT_RULE_PROFILE, TRICKS_PER_ROUND } = require('./rule-profile');
const sm = require('./state-machine');

const { PHASES, moveTo, clone } = sm;

function calculateLastTrickBonus(trickNumber, profile) {
  const p = profile || DEFAULT_RULE_PROFILE;
  return trickNumber === TRICKS_PER_ROUND ? p.lastTrickBonus : 0;
}

function calculateTeamScore(state, team) {
  const t = state.scores[team];
  return { points: t.points, tricks: t.tricks };
}

function calculateContractResult(state) {
  if (!state.contract) throw new GameError('NO_CONTRACT', 'No contract has been set');
  const p = state.profile;
  const c = state.contract;
  const declarerTeam = c.teamId;
  const defenderTeam = declarerTeam === 'A' ? 'B' : 'A';
  const declarerPoints = state.scores[declarerTeam].points;
  const target = c.adjustedBid === undefined ? c.amount : c.adjustedBid; // trump pair adjusted bid
  const made = declarerPoints >= target;
  const mult = c.multiplier || 1;
  const delta = { A: 0, B: 0 };
  const pts = made ? p.gamePointsOnSuccess * mult : -p.gamePointsOnFailure * mult;
  delta[declarerTeam] = pts;
  // Only the declarer team's score changes; the defending team stays at 0.
  return {
    round: state.roundNumber,
    dealerSeat: state.dealerSeat,
    bid: c.amount,
    success: made,
    declarerSeat: c.declarerSeat,
    declarerTeam,
    defenderTeam,
    contractAmount: c.amount,
    multiplier: mult,
    made,
    winnerTeam: made ? declarerTeam : defenderTeam,
    teamPoints: { A: state.scores.A.points, B: state.scores.B.points },
    tricks: { A: state.scores.A.tricks, B: state.scores.B.tricks },
    totalPoints: state.scores.A.points + state.scores.B.points,
    expectedTotalPoints: require('./jokers').totalPointsInPlay(state),
    variant: p.variantPreset || 'STANDARD',
    gamePointsDelta: delta,
    ...require('./pair').resultFields(state),
  };
}

function completeGame(state) {
  if (state.phase !== PHASES.ROUND_SCORING) {
    throw new GameError('INVALID_PHASE', 'Round is not ready for scoring');
  }
  const s = clone(state);
  s.result = calculateContractResult(s);
  moveTo(s, PHASES.GAME_COMPLETED);
  s.turnSeat = null;
  const r = s.result;
  const ms = s.matchScore || { A: 0, B: 0 };
  return {
    state: s,
    events: [
      {
        type: 'roundCompleted',
        round: s.roundNumber,
        declarerTeam: r.declarerTeam,
        bid: r.bid,
        teamPoints: { ...r.teamPoints },
        success: r.success,
        multiplier: r.multiplier,
        gamePointsDelta: { ...r.gamePointsDelta },
        matchScore: { A: ms.A + r.gamePointsDelta.A, B: ms.B + r.gamePointsDelta.B },
        result: JSON.parse(JSON.stringify(r)),
        visibleTo: 'all',
      },
      { type: 'gameCompleted', result: JSON.parse(JSON.stringify(s.result)), visibleTo: 'all' },
    ],
  };
}

module.exports = { calculateLastTrickBonus, calculateTeamScore, calculateContractResult, completeGame };
