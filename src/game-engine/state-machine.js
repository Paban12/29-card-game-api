'use strict';

const { GameError } = require('./errors');
const { resolveProfile, SUITS } = require('./rule-profile');
const deck = require('./deck');

const PHASES = Object.freeze({
  WAITING_FOR_PLAYERS: 'WAITING_FOR_PLAYERS',
  PLAYER_READY: 'PLAYER_READY',
  GAME_STARTING: 'GAME_STARTING',
  FIRST_CARD_DISTRIBUTION: 'FIRST_CARD_DISTRIBUTION',
  BIDDING: 'BIDDING',
  BIDDING_COMPLETED: 'BIDDING_COMPLETED',
  TRUMP_SELECTION: 'TRUMP_SELECTION',
  SEVENTH_CARD_PICK: 'SEVENTH_CARD_PICK',
  SECOND_CARD_DISTRIBUTION: 'SECOND_CARD_DISTRIBUTION',
  JOKER_PICK: 'JOKER_PICK',
  DOUBLING: 'DOUBLING',
  GAME_PLAYING: 'GAME_PLAYING',
  TRUMP_REVEAL: 'TRUMP_REVEAL',
  TRICK_COMPLETED: 'TRICK_COMPLETED',
  ROUND_SCORING: 'ROUND_SCORING',
  GAME_COMPLETED: 'GAME_COMPLETED',
});

const P = PHASES;
const ALLOWED_TRANSITIONS = Object.freeze({
  [P.WAITING_FOR_PLAYERS]: Object.freeze([P.PLAYER_READY, P.GAME_COMPLETED]),
  [P.PLAYER_READY]: Object.freeze([P.WAITING_FOR_PLAYERS, P.GAME_STARTING, P.GAME_COMPLETED]),
  [P.GAME_STARTING]: Object.freeze([P.FIRST_CARD_DISTRIBUTION, P.GAME_COMPLETED]),
  [P.FIRST_CARD_DISTRIBUTION]: Object.freeze([P.BIDDING]),
  [P.BIDDING]: Object.freeze([P.BIDDING_COMPLETED]),
  [P.BIDDING_COMPLETED]: Object.freeze([P.TRUMP_SELECTION, P.FIRST_CARD_DISTRIBUTION]),
  [P.TRUMP_SELECTION]: Object.freeze([P.SECOND_CARD_DISTRIBUTION, P.SEVENTH_CARD_PICK]),
  [P.SEVENTH_CARD_PICK]: Object.freeze([P.SECOND_CARD_DISTRIBUTION]),
  [P.SECOND_CARD_DISTRIBUTION]: Object.freeze([P.JOKER_PICK, P.DOUBLING, P.GAME_PLAYING]),
  [P.JOKER_PICK]: Object.freeze([P.DOUBLING, P.GAME_PLAYING]),
  [P.DOUBLING]: Object.freeze([P.GAME_PLAYING]),
  [P.GAME_PLAYING]: Object.freeze([P.TRUMP_REVEAL, P.TRICK_COMPLETED]),
  [P.TRUMP_REVEAL]: Object.freeze([P.GAME_PLAYING]),
  [P.TRICK_COMPLETED]: Object.freeze([P.GAME_PLAYING, P.ROUND_SCORING]),
  [P.ROUND_SCORING]: Object.freeze([P.GAME_COMPLETED]),
  [P.GAME_COMPLETED]: Object.freeze([]),
});

function canTransition(from, to) {
  return !!ALLOWED_TRANSITIONS[from] && ALLOWED_TRANSITIONS[from].includes(to);
}

function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new GameError('INVALID_TRANSITION', `Cannot move from ${from} to ${to}`);
  }
}

// Mutates a draft state (callers always pass a clone).
function moveTo(draft, to) {
  assertTransition(draft.phase, to);
  draft.phase = to;
  return draft;
}

const clone = (x) => JSON.parse(JSON.stringify(x));
const teamOf = (seat) => (seat % 2 === 0 ? 'A' : 'B');
const partnerOf = (seat) => (seat + 2) % 4;
const nextSeat = (seat) => (seat + 1) % 4;

function openingSeat(s) {
  return s.profile.openingBidder === 'dealer' ? s.dealerSeat : nextSeat(s.dealerSeat);
}

function resetRoundFields(s) {
  s.hands = [[], [], [], []];
  s.stock = [];
  s.bidding = {
    turnSeat: null,
    currentBid: null,
    highestBidderSeat: null,
    passed: [false, false, false, false],
    history: [],
    nextMinBid: s.profile.minBid,
    ended: false,
    endReason: null,
    openingSeat: openingSeat(s),
  };
  s.doubling = { state: 'NONE', multiplier: 1, doubledBy: null, redoubledBy: null, declinedBy: null, outcome: 'NONE' };
  s.declarerSeat = null;
  s.contract = null;
  s.trump = { suit: null, revealed: false, mode: s.profile.trumpMode, selectionMode: null, declarerSeat: null, revealedBy: null };
  s.seventhCard = null; // { seat, card, suit, index, status: 'HIDDEN' | 'REVEALED' }
  s.seventhPick = null; // server-private { status, declarerSeat, pickedSlot, usedSlot, slotMap[4 cards] } (never in any view)
  s.pendingSecondDeal = null; // { seat, cards } declarer's second-deal cards while SEVENTH_CARD_PICK is open
  s.jokerPick = null; // { status, declarerSeat, pickedSlot, hit, joker, swappedCard }
  s.removedCards = []; // cards swapped out by a joker pick (out of play, excluded from scoring)
  s.currentTrick = null;
  s.completedTricks = [];
  s.turnSeat = null;
  s.scores = { A: { points: 0, tricks: 0 }, B: { points: 0, tricks: 0 } };
  s.result = null;
  s.pair = null; // declared trump K+Q pair { hasTrumpPair, pairOwnerTeam, trumpSuit, originalBid, pairAdjustment, adjustedBid, declaredBySeat }
  s.dealtHands = null; // server-private snapshot of every seat's dealt hand when card play begins (never in any view)
}

// Deals the first 4 cards to each seat and opens bidding. Phase must allow ->FIRST_CARD_DISTRIBUTION.
function startRound(s, rng) {
  const events = [];
  moveTo(s, PHASES.FIRST_CARD_DISTRIBUTION);
  resetRoundFields(s);
  const shuffled = deck.shuffleDeck(deck.createDeck(s.profile), rng);
  for (let seat = 0; seat < 4; seat++) {
    s.hands[seat] = deck.sortHand(shuffled.slice(seat * 4, seat * 4 + 4), s.profile);
    events.push({ type: 'cardsDistributed', stage: 1, seat, cards: s.hands[seat].slice(), visibleTo: seat });
  }
  s.stock = shuffled.slice(16);
  moveTo(s, PHASES.BIDDING);
  s.bidding.turnSeat = s.bidding.openingSeat;
  s.turnSeat = s.bidding.turnSeat;
  events.push({
    type: 'roundStarted', round: s.roundNumber, roundNumber: s.roundNumber, totalRounds: s.totalRounds, dealerSeat: s.dealerSeat, visibleTo: 'all',
  });
  events.push({ type: 'turnChanged', seat: s.bidding.turnSeat, phase: s.phase, visibleTo: 'all' });
  return events;
}

function normalizePlayers(players) {
  if (!Array.isArray(players) || players.length !== 4) {
    throw new GameError('INVALID_PLAYERS', 'Exactly 4 players required');
  }
  const out = [];
  for (let seat = 0; seat < 4; seat++) {
    const p = players.find((x) => x.seat === seat);
    if (!p) throw new GameError('INVALID_PLAYERS', 'Missing seat ' + seat);
    out.push({
      seat,
      team: teamOf(seat),
      userId: p.userId === undefined ? null : p.userId,
      isRobot: !!p.isRobot,
      username: p.username || null,
      avatar: p.avatar || null,
      cardBack: p.cardBack || null,
      level: p.level || 1,
      connected: true,
    });
  }
  return out;
}

function createGameWithEvents(opts) {
  const o = opts || {};
  const profile = resolveProfile(o.profile);
  const dealerSeat = Number.isInteger(o.dealerSeat) ? o.dealerSeat : profile.firstDealerSeat;
  if (dealerSeat < 0 || dealerSeat > 3) throw new GameError('INVALID_DEALER', 'dealerSeat must be 0..3');
  const s = {
    version: 1,
    gameId: o.gameId || null,
    roomId: o.roomId || null,
    roundNumber: o.roundNumber || 1,
    phase: PHASES.WAITING_FOR_PLAYERS,
    profile,
    dealerSeat,
    players: normalizePlayers(o.players),
    redealCount: 0,
    matchScore: o.matchScore || { A: 0, B: 0, target: profile.targetScore },
    totalRounds: o.totalRounds || (profile.matchMode === 'rounds' ? profile.matchRounds : profile.matchMode === 'single' ? 1 : null),
    roundResults: o.roundResults || [],
    playDirection: profile.playDirection,
  };
  resetRoundFields(s);
  moveTo(s, PHASES.PLAYER_READY);
  moveTo(s, PHASES.GAME_STARTING);
  const events = startRound(s, o.rng);
  return { state: s, events };
}

// Per contract: returns the state itself.
function createGame(opts) {
  return createGameWithEvents(opts).state;
}

function currentTurnSeat(s) {
  return s.turnSeat === undefined ? null : s.turnSeat;
}

function trumpSuitVisibleTo(s, seat) {
  const t = s.trump;
  return !!t.suit && (t.revealed || (seat !== null && seat === t.declarerSeat));
}

function playersView(s) {
  return s.players.map((p) => ({
    seat: p.seat,
    team: p.team,
    userId: p.userId,
    username: p.username,
    avatar: p.avatar,
    cardBack: p.cardBack || null,
    level: p.level || 1,
    isRobot: p.isRobot,
    connected: p.connected,
    cardCount: s.hands[p.seat].length,
  }));
}

function biddingView(s, seat) {
  const b = s.bidding;
  const bidding = require('./bidding');
  return {
    currentBid: b.currentBid,
    currentBidderSeat: s.phase === PHASES.BIDDING ? b.turnSeat : null,
    highestBidderSeat: b.highestBidderSeat,
    history: b.history.map((h) => ({ ...h })),
    minBid: s.profile.minBid,
    maxBid: s.profile.maxBid,
    nextMinBid: b.nextMinBid,
    passed: b.passed.slice(),
    canPass: seat !== null && bidding.canPass(s, seat),
    ended: b.ended,
  };
}

function doublingView(s, seat) {
  const d = s.doubling;
  const decl = s.declarerSeat;
  const opp = s.phase === PHASES.DOUBLING && d.state === 'OPEN';
  const dt = s.phase === PHASES.DOUBLING && d.state === 'DOUBLED';
  const known = seat !== null && decl !== null;
  const isOpp = known && teamOf(seat) !== teamOf(decl);
  const isDecl = known && teamOf(seat) === teamOf(decl);
  return {
    state: d.state,
    multiplier: d.multiplier,
    outcome: d.outcome,
    doubledBy: d.doubledBy,
    redoubledBy: d.redoubledBy,
    declinedBy: d.declinedBy,
    whoCanAct: opp ? 'OPPONENTS' : dt ? 'DECLARER_TEAM' : null,
    canDouble: opp && isOpp,
    canRedouble: dt && isDecl,
    canDecline: (opp && isOpp) || (dt && isDecl),
    deadline: null,
  };
}

/** Public rule summary sent to every client (also used by GET /games/:id/rules). */
function rulesView(p) {
  return {
    variant: p.variantPreset || (p.jokerMode ? 'JOKER' : p.seventhCardMode ? 'SEVENTH_CARD' : 'STANDARD'),
    standardMode: !p.seventhCardMode && !p.jokerMode,
    trumpSelection: true,
    trumpMode: p.trumpMode,
    hiddenTrump: p.trumpMode === 'hidden',
    seventhCardMode: !!p.seventhCardMode,
    seventhCardLockedUntilReveal: !!p.seventhCardLockedUntilReveal,
    jokerMode: !!p.jokerMode,
    jokerCount: p.jokerCount,
    jokerPoints: p.jokerPoints,
    jokerHighest: p.jokerHighest,
    jokerPriority: p.jokerPriority,
    jokerTrumpInteraction: p.jokerHighest ? 'BEATS_TRUMP' : 'BELOW_TRUMP',
    jokerPlayRestriction: p.jokerPlayRestriction,
    jokerPick: !!p.jokerPick,
    enableDouble: p.enableDouble,
    enableRedouble: p.enableRedouble !== false,
    matchMode: p.matchMode,
    matchRounds: p.matchRounds,
    winTarget: p.targetScore,
    maxRounds: p.maxRounds,
    minBid: p.minBid,
    maxBid: p.maxBid,
  };
}

function sharedView(s, seat) {
  const t = s.trump;
  const known = trumpSuitVisibleTo(s, seat);
  const trump = {
    selected: !!t.suit,
    revealed: t.revealed,
    declarerSeat: s.declarerSeat,
    mode: t.mode,
    selectionMode: t.selectionMode || null,
  };
  if (known) trump.suit = t.suit;
  const completed = s.completedTricks;
  const last = completed.length ? completed[completed.length - 1] : null;
  const playedCards = [];
  completed.forEach((tr) => tr.plays.forEach((p) => playedCards.push(p.card)));
  if (s.currentTrick) s.currentTrick.plays.forEach((p) => playedCards.push(p.card));
  return {
    gameId: s.gameId,
    roomId: s.roomId,
    roundNumber: s.roundNumber,
    phase: s.phase,
    players: playersView(s),
    dealerSeat: s.dealerSeat,
    currentTurnSeat: currentTurnSeat(s),
    turnDeadline: null,
    trump,
    currentTrick: s.currentTrick
      ? { leadSeat: s.currentTrick.leadSeat, plays: s.currentTrick.plays.map((p) => ({ ...p })), revealedBy: s.currentTrick.revealedBy }
      : null,
    lastTrick: last ? { plays: last.plays.map((p) => ({ ...p })), winnerSeat: last.winnerSeat } : null,
    completedTricks: completed.map((tr) => ({
      leadSeat: tr.leadSeat,
      plays: tr.plays.map((p) => ({ ...p })),
      winnerSeat: tr.winnerSeat,
      points: tr.points,
    })),
    playedCards,
    trickNumber: Math.min(completed.length + (s.phase === PHASES.GAME_PLAYING || s.phase === PHASES.TRICK_COMPLETED ? 1 : 0), 8),
    scores: JSON.parse(JSON.stringify(s.scores)),
    contract: s.contract ? { ...s.contract } : null,
    round: s.roundNumber,
    totalRounds: s.totalRounds,
    multiplier: s.doubling.multiplier,
    doubling: doublingView(s, seat),
    matchScore: { A: s.matchScore.A, B: s.matchScore.B, target: s.matchScore.target },
    winTarget: s.matchScore.target,
    maxRounds: s.profile.maxRounds,
    roundResults: JSON.parse(JSON.stringify(s.roundResults || [])),
    playDirection: s.playDirection || 'ANTICLOCKWISE',
    redealCount: s.redealCount,
    rules: rulesView(s.profile),
    seventhCard: require('./seventh-card').seventhCardView(s, seat),
    jokerStatus: require('./jokers').jokerStatusView(s, seat),
    jokerPick: require('./jokers').jokerPickView(s, seat),
    result: s.result ? JSON.parse(JSON.stringify(s.result)) : null,
    pair: require('./pair').pairView(s, seat),
  };
}

function getPlayerGameState(s, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new GameError('INVALID_SEAT', 'Invalid seat');
  const tricks = require('./tricks');
  const trumpMod = require('./trump');
  const view = sharedView(s, seat);
  view.mySeat = seat;
  view.myTeam = teamOf(seat);
  view.myCards = s.hands[seat].slice();
  view.bidding = biddingView(s, seat);
  view.legalCards = s.phase === PHASES.GAME_PLAYING && s.turnSeat === seat ? tricks.getLegalCards(s, seat) : [];
  view.canRevealTrump = trumpMod.validateReveal(s, seat).valid;
  view.canDeclarePair = require('./pair').canDeclarePair(s, seat);
  return view;
}

function getPublicGameState(s) {
  const view = sharedView(s, null);
  view.bidding = biddingView(s, null);
  return view;
}

function setConnected(state, seat, connected, type) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new GameError('INVALID_SEAT', 'Invalid seat');
  const s = clone(state);
  s.players[seat].connected = connected;
  return { state: s, events: [{ type, seat, visibleTo: 'all' }] };
}

const handlePlayerDisconnect = (state, seat) => setConnected(state, seat, false, 'playerDisconnected');
const handlePlayerReconnect = (state, seat) => setConnected(state, seat, true, 'playerReconnected');

module.exports = {
  PHASES,
  ALLOWED_TRANSITIONS,
  SUITS,
  canTransition,
  assertTransition,
  moveTo,
  clone,
  teamOf,
  partnerOf,
  nextSeat,
  openingSeat,
  startRound,
  createGame,
  createGameWithEvents,
  getPlayerGameState,
  getPublicGameState,
  rulesView,
  handlePlayerDisconnect,
  handlePlayerReconnect,
};

