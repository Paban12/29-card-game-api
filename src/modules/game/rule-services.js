'use strict';
/**
 * Thin NestJS wrappers over the pure rule engine. Every state change goes through GameService.applyAction
 * (per-game lock, actionId idempotency, one DB transaction, event bus), so these services add no second code path.
 */
const { Injectable, Dependencies } = require('@nestjs/common');
const E = require('../../game-engine');
const { GameService } = require('./game.service');

const SUITS = ['H', 'D', 'C', 'S'];

class TrumpSelectionService {
  constructor(games) { this.games = games; }
  /** payload: { suit } or { mode: 'SEVENTH_CARD' }, plus actionId. Only the declarer may select (engine-enforced). */
  select(gameId, userId, payload) {
    const action = payload.suit && SUITS.includes(payload.suit)
      ? { type: 'trump', suit: payload.suit }
      : { type: 'trump', suit: payload.suit, mode: payload.mode };
    return this.games.applyAction(gameId, { userId }, action, payload.actionId);
  }
  validate(state, seat, choice) { return E.validateTrumpSelection(state, seat, choice); }
}
Dependencies(GameService)(TrumpSelectionService);
Injectable()(TrumpSelectionService);

class SeventhCardService {
  constructor(games) { this.games = games; }
  /** Without slot: choose 7th card mode at TRUMP_SELECTION (opens the pick). With slot: pick a face-down slot (SEVENTH_CARD_PICK). */
  select(gameId, userId, actionId, slot) {
    if (slot === undefined || slot === null) return this.games.applyAction(gameId, { userId }, { type: 'trump', mode: 'SEVENTH_CARD' }, actionId);
    return this.games.applyAction(gameId, { userId }, { type: 'seventhPick', slot }, actionId);
  }
  /** Per-viewer view (the card itself only for the declarer, or for everybody once revealed). */
  view(state, seat) { return E.seventhCardView(state, seat); }
}
Dependencies(GameService)(SeventhCardService);
Injectable()(SeventhCardService);

class JokerSelectionService {
  constructor(games) { this.games = games; }
  pick(gameId, userId, slot, actionId) { return this.games.applyAction(gameId, { userId }, { type: 'jokerPick', slot }, actionId); }
  validate(state, seat, slot) { return E.validateJokerPick(state, seat, slot); }
}
Dependencies(GameService)(JokerSelectionService);
Injectable()(JokerSelectionService);

class JokerRuleService {
  constructor(games) { this.games = games; }
  rules(gameId) { return this.games.rulesOf(gameId); }
  status(state, seat) { return E.jokerStatusView(state, seat); }
}
Dependencies(GameService)(JokerRuleService);
Injectable()(JokerRuleService);

class CardValidationService {
  validate(state, seat, card) { return E.validateCardPlay(state, seat, card); }
  legal(state, seat) { return E.getLegalCards(state, seat); }
}
Injectable()(CardValidationService);

class TrickCalculationService {
  winner(trick, trump, profile) { return E.determineTrickWinner(trick, trump, profile); }
}
Injectable()(TrickCalculationService);

class GameScoringService {
  /** Points that exist in the round for this profile: 28 + jokers*jokerPoints + last trick bonus (minus swapped-out cards). */
  totalPoints(state) { return E.totalPointsInPlay(state); }
  contractResult(state) { return E.calculateContractResult(state); }
}
Injectable()(GameScoringService);

const RULE_SERVICES = [TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService, CardValidationService, TrickCalculationService, GameScoringService];

module.exports = {
  TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService, CardValidationService, TrickCalculationService, GameScoringService, RULE_SERVICES,
};
