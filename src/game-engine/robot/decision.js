'use strict';

const { GameError } = require('../errors');
const { DEFAULT_RULE_PROFILE } = require('../rule-profile');
const { decideBid } = require('./bidding');
const { decideTrump } = require('./trump');
const { decideCard } = require('./card-play');
const { decideDouble } = require('./doubling');

const DIFFICULTIES = Object.freeze(['EASY', 'MEDIUM', 'HARD', 'EXPERT']);

// view: output of getPlayerGameState(state, seat). Uses only this seat's information.
// Returns {type:'double'} | {type:'redouble'} | {type:'decline'} | {type:'bid',amount} | {type:'pass'} | {type:'trump',suit} | {type:'play',card} | {type:'reveal'}
function decideAction(view, difficulty, profile) {
  const diff = String(difficulty || 'MEDIUM').toUpperCase();
  if (!DIFFICULTIES.includes(diff)) throw new GameError('INVALID_DIFFICULTY', 'Unknown difficulty ' + difficulty);
  const p = profile || DEFAULT_RULE_PROFILE;
  if (view.currentTurnSeat !== view.mySeat) throw new GameError('NOT_YOUR_TURN', 'Robot is not to act');
  switch (view.phase) {
    case 'BIDDING':
      return decideBid(view, diff, p);
    case 'TRUMP_SELECTION':
      return decideTrump(view, diff, p);
    case 'SEVENTH_CARD_PICK':
      return { type: 'seventhPick', slot: require('crypto').randomInt(0, 4) };
    case 'JOKER_PICK':
      return { type: 'jokerPick', slot: Math.floor(Math.random() * 4) };
    case 'DOUBLING':
      return decideDouble(view, diff, p);
    case 'GAME_PLAYING':
      return decideCard(view, diff, p);
    default:
      throw new GameError('NO_ACTION', 'No robot action in phase ' + view.phase);
  }
}

module.exports = { decideAction, DIFFICULTIES };
