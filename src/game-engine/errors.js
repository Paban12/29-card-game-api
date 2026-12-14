'use strict';

class GameError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'GameError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

module.exports = { GameError };
