'use strict';

const { GameError } = require('./errors');
const rp = require('./rule-profile');
const deck = require('./deck');
const sm = require('./state-machine');
const bidding = require('./bidding');
const trump = require('./trump');
const tricks = require('./tricks');
const scoring = require('./scoring');
const match = require('./match');
const doubling = require('./doubling');
const jokers = require('./jokers');
const seventh = require('./seventh-card');
const pair = require('./pair');
const { decideAction, DIFFICULTIES } = require('./robot/decision');

module.exports = {
  GameError,
  PHASES: sm.PHASES,
  SUITS: rp.SUITS,
  RANKS: rp.RANKS,
  ALLOWED_TRANSITIONS: sm.ALLOWED_TRANSITIONS,
  DIFFICULTIES,
  DEFAULT_RULE_PROFILE: rp.DEFAULT_RULE_PROFILE,
  resolveProfile: rp.resolveProfile,
  validateProfile: rp.validateProfile,

  createDeck: deck.createDeck,
  shuffleDeck: deck.shuffleDeck,
  calculateCardRank: deck.calculateCardRank,
  calculateCardPoints: deck.calculateCardPoints,
  parseCard: deck.parseCard,

  canTransition: sm.canTransition,
  createGame: sm.createGame,
  createGameWithEvents: sm.createGameWithEvents,
  getPlayerGameState: sm.getPlayerGameState,
  getPublicGameState: sm.getPublicGameState,
  handlePlayerDisconnect: sm.handlePlayerDisconnect,
  handlePlayerReconnect: sm.handlePlayerReconnect,

  validateBid: bidding.validateBid,
  placeBid: bidding.placeBid,
  passBid: bidding.passBid,
  double: doubling.double,
  redouble: doubling.redouble,
  declineDouble: doubling.declineDouble,
  doublingActingSeats: doubling.actingSeats,
  completeAuction: bidding.completeAuction,

  selectTrump: trump.selectTrump,
  validateTrumpSelection: trump.validateTrumpSelection,
  validateReveal: trump.validateReveal,
  revealTrump: trump.revealTrump,

  getLegalCards: tricks.getLegalCards,
  computeLegalCards: tricks.computeLegalCards,
  validateCardPlay: tricks.validateCardPlay,
  validateFollowSuit: tricks.validateFollowSuit,
  validateTrumpRules: tricks.validateTrumpRules,
  determineTrickWinner: tricks.determineTrickWinner,
  playCard: tricks.playCard,
  completeTrick: tricks.completeTrick,

  calculateLastTrickBonus: scoring.calculateLastTrickBonus,
  calculateTeamScore: scoring.calculateTeamScore,
  calculateContractResult: scoring.calculateContractResult,
  completeGame: scoring.completeGame,

  createMatch: match.createMatch,
  startMatchRound: match.startMatchRound,
  calculateMatchScore: match.calculateMatchScore,
  autoAdvance: match.autoAdvance,
  summarizeRound: match.summarizeRound,
  roundResultsOf: match.roundResultsOf,

  isJoker: deck.isJoker,
  JOKERS: deck.JOKERS,
  cardSuit: deck.cardSuit,
  leadSuitOf: jokers.leadSuitOf,
  pickJoker: jokers.pickJoker,
  validateJokerPick: jokers.validateJokerPick,
  pickSeventhSlot: seventh.pickSeventhSlot,
  validateSeventhPick: seventh.validateSeventhPick,
  totalPointsInPlay: jokers.totalPointsInPlay,
  jokerStatusView: jokers.jokerStatusView,
  rulesView: sm.rulesView,
  seventhCardView: seventh.seventhCardView,

  declarePair: pair.declarePair,
  validateDeclarePair: pair.validateDeclarePair,
  canDeclarePair: pair.canDeclarePair,
  computePairAdjustment: pair.computeAdjustment,
  decidePair: pair.decidePair,

  decideAction,
};
