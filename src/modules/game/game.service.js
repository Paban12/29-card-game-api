'use strict';
const crypto = require('crypto');
const { Injectable, Dependencies } = require('@nestjs/common');
const { DataSource } = require('typeorm');
const E = require('../../game-engine');
const { EventBus, KvService } = require('../../core/core.module');
const { SettingsService } = require('../settings');
const { ProfilesService } = require('../profiles');
const { GameRewardsService } = require('../rewards');
const { NotificationsService } = require('../notifications');
const { CardsService, BiddingService, TrumpService, TricksService, ScoringService } = require('../recorders');
const { AppError, badRequest, notFound, forbidden, conflict } = require('../../common/errors');

/** Seat whose action is awaited (bidding keeps its own turn pointer in the engine). */
function turnSeatOf(state) {
  if (!state || state.phase === 'GAME_COMPLETED') return null;
  if (state.phase === 'BIDDING') return state.bidding.turnSeat;
  return state.turnSeat === undefined ? null : state.turnSeat;
}

const ACTION_TYPES = ['bid', 'pass', 'trump', 'reveal', 'play', 'double', 'redouble', 'decline', 'jokerPick', 'seventhPick', 'pair'];

const PRESETS = {
  STANDARD: { standardMode: true },
  SEVENTH_CARD: { standardMode: false, seventhCardMode: true, jokerMode: false, jokerPick: false },
  JOKER: { standardMode: false, jokerMode: true, seventhCardMode: false },
};

/** Variant columns stored on Game / GameRound from a resolved profile. */
function variantFields(p) {
  return {
    variant: p.variantPreset || 'STANDARD',
    seventhCardEnabled: !!p.seventhCardMode,
    jokerEnabled: !!p.jokerMode,
    jokerCount: p.jokerCount || 1,
    jokerPoints: p.jokerPoints || 0,
    jokerPriority: p.jokerMode ? p.jokerPriority : null,
  };
}

/**
 * Authoritative game orchestration. Every action (human REST/socket, robot, timeout autoplay) passes through
 * applyAction(): per-game lock -> idempotency -> engine -> transaction (snapshot + normalized rows) -> event bus.
 */
@Injectable()
@Dependencies(DataSource, EventBus, KvService, SettingsService, ProfilesService, NotificationsService, CardsService, BiddingService, TrumpService, TricksService, ScoringService, GameRewardsService)
class GameService {
  constructor(ds, bus, kv, settings, profiles, notifications, cards, bidding, trump, tricks, scoring, rewards) {
    Object.assign(this, { ds, bus, kv, settings, profiles, notifications, cards, bidding, trump, tricks, scoring, rewards });
    this.locks = new Map();
    this.roundTimers = new Map();
    this.recorders = [cards, bidding, trump, tricks, scoring];
  }

  // ---------------------------------------------------------------- locking
  lock(key, fn) {
    const prev = this.locks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.locks.set(key, tail);
    tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key); });
    return run;
  }

  // ---------------------------------------------------------------- views
  /** Player-private state: own cards only, trump suit only when the seat may know it. */
  viewFor(game, snap, seat) {
    const st = snap.engine;
    const view = E.getPlayerGameState(st, seat);
    view.gameId = game.id;
    view.roomId = game.roomId;
    view.currentTurnSeat = turnSeatOf(st);
    view.turnDeadline = game.turnDeadline ? new Date(game.turnDeadline).toISOString() : null;
    view.bidding.currentBidderSeat = st.phase === 'BIDDING' ? st.bidding.turnSeat : null;
    view.contract = st.contract ? {
      amount: st.contract.amount, teamId: st.contract.teamId, declarerSeat: st.contract.declarerSeat,
      originalBid: st.contract.originalBid === undefined ? st.contract.amount : st.contract.originalBid,
      pairAdjustment: st.contract.pairAdjustment || 0,
      adjustedBid: st.contract.adjustedBid === undefined ? st.contract.amount : st.contract.adjustedBid,
    } : null;
    this.decorate(view, game, snap);
    return view;
  }
  /** Match-level fields shared by the private and public views. */
  decorate(view, game, snap) {
    const st = snap.engine;
    view.matchScore = { A: snap.match.scores.A, B: snap.match.scores.B, target: snap.match.target };
    view.round = st.roundNumber;
    view.totalRounds = snap.match.totalRounds;
    view.winTarget = snap.match.target;
    view.maxRounds = snap.match.profile.maxRounds;
    view.redBlack = snap.match.counts || { A: { red: 0, black: 0 }, B: { red: 0, black: 0 } };
    view.matchStatus = snap.match.status;
    view.winnerTeam = snap.match.winnerTeam || null;
    view.roundResults = snap.match.history.map((h) => h.summary);
    view.playDirection = 'ANTICLOCKWISE';
    view.multiplier = st.doubling ? st.doubling.multiplier : 1;
    if (view.doubling) view.doubling.deadline = st.phase === 'DOUBLING' && game.turnDeadline ? new Date(game.turnDeadline).toISOString() : null;
    if (snap.betweenRounds) {
      view.phase = 'ROUND_SCORING';
      view.nextRoundAt = snap.nextRoundAt ? new Date(snap.nextRoundAt).toISOString() : null;
    }
    const pauseLeft = snap.trickPauseUntil ? Math.max(0, snap.trickPauseUntil - Date.now()) : 0;
    view.trickPauseUntil = pauseLeft > 0 ? new Date(snap.trickPauseUntil).toISOString() : null;
    view.trickPauseRemainingMs = pauseLeft;
    // event hold: server-authoritative pause after a round / match result, trump reveal, pair, double or bid announcement
    const holdLeft = snap.holdUntil ? Math.max(0, snap.holdUntil - Date.now()) : 0;
    view.holdKind = holdLeft > 0 ? snap.holdKind || null : null;
    view.holdSeq = snap.holdSeq || 0;
    view.holdUntil = holdLeft > 0 ? new Date(snap.holdUntil).toISOString() : null;
    view.holdRemainingMs = holdLeft;
    view.holdInfo = holdLeft > 0 ? snap.holdInfo || null : null;
    view.serverNow = new Date().toISOString();
    view.status = game.status;
    view.result = snap.betweenRounds ? null : snap.result || null;
    view.lastRoundResult = snap.betweenRounds || (game.status === 'COMPLETED' && holdLeft > 0) ? st.result || null : null;
  }
  publicView(game, snap) {
    const st = snap.engine;
    const view = E.getPublicGameState(st);
    view.gameId = game.id;
    view.roomId = game.roomId;
    view.currentTurnSeat = turnSeatOf(st);
    view.turnDeadline = game.turnDeadline ? new Date(game.turnDeadline).toISOString() : null;
    this.decorate(view, game, snap);
    if (view.trump && !view.trump.revealed) delete view.trump.suit;
    return view;
  }

  async load(gameId, em) {
    const game = await (em || this.ds).getRepository('Game').findOne({ where: { id: gameId } });
    if (!game) throw notFound('Game not found', 'GAME_NOT_FOUND');
    return game;
  }
  seatOfUser(snap, userId) {
    const p = snap.match.players.find((x) => x.userId === userId && !x.isRobot);
    return p ? p.seat : null;
  }

  async stateFor(gameId, userId) {
    const game = await this.load(gameId);
    const snap = game.snapshot;
    const seat = this.seatOfUser(snap, userId);
    if (seat === null) throw forbidden('You are not a player in this game', 'NOT_PARTICIPANT');
    return this.viewFor(game, snap, seat);
  }
  async publicState(gameId) {
    const game = await this.load(gameId);
    return this.publicView(game, game.snapshot);
  }
  /** Rule snapshot of a game (public information; never changes after the match starts). */
  async rulesOf(gameId) {
    const game = await this.load(gameId);
    const profile = game.gameRulesConfig || (game.snapshot && game.snapshot.match && game.snapshot.match.profile);
    return { gameId, ...E.rulesView(profile), profileSnapshot: true };
  }
  async playersOf(gameId) { return this.ds.getRepository('GamePlayer').find({ where: { gameId }, order: { seat: 'ASC' } }); }

  // ---------------------------------------------------------------- start
  /** Create a game from a full room (4 seats). */
  async startFromRoom(roomId) {
    return this.lock(`room:${roomId}`, async () => {
      const room = await this.ds.getRepository('GameRoom').findOne({ where: { id: roomId } });
      if (!room) throw notFound('Room not found', 'ROOM_NOT_FOUND');
      if (room.gameId) return this.load(room.gameId);
      const seats = await this.ds.getRepository('RoomPlayer').find({ where: { roomId, status: 'ACTIVE' }, order: { seat: 'ASC' } });
      if (seats.length !== 4) throw badRequest('Room needs 4 players', 'NOT_ENOUGH_PLAYERS');
      const gameId = crypto.randomUUID();
      const players = [];
      for (const rp of seats) {
        let username = rp.robotName; let avatar = rp.isRobot ? rp.robotAvatar || null : null; let level = 1; let cardBack = null;
        if (rp.userId) {
          const u = await this.ds.getRepository('User').findOne({ where: { id: rp.userId } });
          const prof = await this.profiles.ensure(rp.userId);
          username = prof.displayName || u.username; avatar = prof.avatar; level = prof.level || 1; cardBack = prof.cardBack || null;
        }
        players.push({ seat: rp.seat, userId: rp.userId || null, isRobot: !!rp.isRobot, robotDifficulty: rp.robotDifficulty || null, username, avatar, level, cardBack });
      }
      const ruleRow = await this.settings.defaultProfile();
      const gs = await this.settings.get('game.settings');
      const preset = room.settings && room.settings.variant;
      const override = preset && gs.allowRoomVariants && PRESETS[preset] ? PRESETS[preset] : {};
      const profile = E.resolveProfile({ ...(ruleRow ? ruleRow.config : {}), ...override });
      profile.turnTimeoutSeconds = gs.turnTimeoutSeconds || profile.turnTimeoutSeconds;
      if (Number.isFinite(gs.doubleTimeoutSeconds)) profile.doubleTimeoutSeconds = gs.doubleTimeoutSeconds;
      if (Number.isFinite(gs.roundDelayMs)) profile.roundDelayMs = gs.roundDelayMs;
      // Match ending: first team to +winTarget (or opponents at -winTarget). Taken from the admin settings when the match starts and never changed mid-match.
      profile.matchMode = 'multi';
      if (Number.isInteger(gs.winTarget) && gs.winTarget > 0) profile.targetScore = gs.winTarget;
      if (Number.isInteger(gs.maxRounds) && gs.maxRounds > 0) profile.maxRounds = gs.maxRounds;
      const dealerSeat = profile.firstDealerSeat;
      const match = E.createMatch({ players, profile, dealerSeat });
      const first = E.createGameWithEvents({
        gameId, roomId, players: match.players, profile: match.profile, dealerSeat: match.dealerSeat, roundNumber: 1,
        totalRounds: match.totalRounds, matchScore: { A: 0, B: 0, target: match.target },
      });
      const snap = { engine: first.state, match, result: null };
      const game = await this.ds.transaction(async (em) => {
        const g = await em.getRepository('Game').save({
          id: gameId, roomId, ruleProfileId: ruleRow ? ruleRow.id : null, status: 'PLAYING', phase: first.state.phase,
          snapshot: snap, matchScore: { A: 0, B: 0, target: match.target }, actionIds: [], dealerSeat, roundNumber: 1, version: 1,
          startedAt: new Date(), turnDeadline: this.deadline(first.state, gs, profile),
          ...variantFields(match.profile), gameRulesConfig: JSON.parse(JSON.stringify(match.profile)),
        });
        for (const p of players) {
          await em.getRepository('GamePlayer').save({
            gameId, seat: p.seat, team: p.seat % 2 === 0 ? 'A' : 'B', userId: p.userId, username: p.username, avatar: p.avatar,
            isRobot: p.isRobot, robotDifficulty: p.robotDifficulty,
          });
        }
        for (const team of ['A', 'B']) await em.getRepository('GameTeam').save({ gameId, team });
        await em.getRepository('GameRoom').update({ id: roomId }, { status: 'PLAYING', gameId });
        const ctx = this.newCtx(em, g, snap, null, false, { trickNo: 1, bidSeq: 0 });
        await this.recordEvents(ctx, first.events);
        return g;
      });
      await this.ds.getRepository('GameAuditLog').save({ gameId, action: 'game.started', accepted: true, actor: 'system' }).catch(() => {});
      this.bus.publish('game.started', { gameId, roomId });
      this.publishChange(game, snap, first.events, { started: true });
      return game;
    });
  }

  /** A player declares the trump King & Queen pair they were dealt (server re-checks hand, trump suit and team). */
  declarePair(gameId, userId, actionId) {
    return this.applyAction(gameId, { userId }, { type: 'pair' }, actionId || crypto.randomUUID());
  }

  /** How long the trick-win message holds the table (ms). */
  trickPauseMs(gs) { return Number.isFinite(gs.trickPauseMs) ? Math.max(0, gs.trickPauseMs) : 7000; }

  /** Turn deadline; rom (epoch ms) lets the timer start after a trick-win pause. */
  /** Pause (ms) after round/match result, trump reveal, pair, double and bid-won announcements. */
  eventDelayMs(gs) { return Number.isFinite(gs.eventDelayMs) ? Math.max(0, Math.min(15000, gs.eventDelayMs)) : 5000; }

  /** Epoch ms until which nobody may act: the later of the trick-win pause and the event hold. */
  gateUntil(snap) { return Math.max((snap && snap.trickPauseUntil) || 0, (snap && snap.holdUntil) || 0); }

  deadline(state, gs, profile, from = Date.now()) {
    if (!state || state.phase === 'GAME_COMPLETED') return null;
    if (state.phase === 'DOUBLING') {
      const secs = profile && Number.isFinite(profile.doubleTimeoutSeconds) ? profile.doubleTimeoutSeconds : gs.doubleTimeoutSeconds;
      return new Date(from + (Number.isFinite(secs) ? secs : 10) * 1000);
    }
    return new Date(from + (gs.turnTimeoutSeconds || 30) * 1000);
  }

  newCtx(em, game, snap, actionId, isRobot, scratch) {
    return { em, game, state: snap.engine, snap, round: null, actionId, isRobot, scratch };
  }

  // ---------------------------------------------------------------- actions
  dispatch(state, seat, action) {
    switch (action.type) {
      case 'bid': return E.placeBid(state, seat, action.amount);
      case 'pass': return E.passBid(state, seat);
      case 'trump': return E.selectTrump(state, seat, action.mode === 'SEVENTH_CARD' && !action.suit ? 'SEVENTH_CARD' : action.suit);
      case 'jokerPick': return E.pickJoker(state, seat, action.slot);
      case 'seventhPick': return E.pickSeventhSlot(state, seat, action.slot);
      case 'reveal': return E.revealTrump(state, seat);
      case 'play': return E.playCard(state, seat, action.card);
      case 'double': return E.double(state, seat);
      case 'redouble': return E.redouble(state, seat);
      case 'decline': return E.declineDouble(state, seat);
      case 'pair': return E.declarePair(state, seat);
      default: throw badRequest('Unknown action', 'UNKNOWN_ACTION');
    }
  }

  /**
   * Resolve automatic phases. When a round ends the match score is updated; the next round is NOT dealt here:
   * `betweenRounds` tells commit() to park the game and schedule startNextRound() after the round delay.
   */
  advance(first, snap) {
    let state = first.state;
    const events = [...first.events];
    let match = snap.match;
    let finished = false;
    let betweenRounds = false;
    const a = E.autoAdvance(state);
    state = a.state; events.push(...a.events);
    if (state.phase === 'GAME_COMPLETED') {
      const done = events.slice().reverse().find((e) => e.type === 'roundCompleted');
      if (done) done._tricks = JSON.parse(JSON.stringify(state.completedTricks));
      const m = E.calculateMatchScore(match, state.result);
      match = m.state; events.push(...m.events);
      if (done) { done.redBlack = JSON.parse(JSON.stringify(match.counts)); done.winTarget = match.target; done.matchCompleted = match.status === 'COMPLETED'; }
      if (match.status === 'COMPLETED') finished = true; else betweenRounds = true;
    }
    return { state, match, events, finished, betweenRounds };
  }

  /**
   * actor: { userId } for humans or { seat } for robot/timeout. action: {type, amount|suit|card}.
   * opts: { isRobot, source: 'human'|'robot'|'timeout' }
   */
  async applyAction(gameId, actor, action, actionId, opts = {}) {
    if (!action || !ACTION_TYPES.includes(action.type)) throw badRequest('Unknown action', 'UNKNOWN_ACTION');
    if (!actionId || typeof actionId !== 'string' || actionId.length > 64) throw badRequest('actionId is required', 'ACTION_ID_REQUIRED');
    return this.lock(`game:${gameId}`, async () => {
      const game = await this.load(gameId);
      if (game.status !== 'PLAYING') throw conflict('Game is not in progress', 'GAME_NOT_ACTIVE');
      const snap = game.snapshot;
      let seat = actor.seat;
      if (actor.userId) {
        seat = this.seatOfUser(snap, actor.userId);
        if (seat === null) throw forbidden('You are not a player in this game', 'NOT_PARTICIPANT');
      }
      const source = opts.source || (actor.userId ? 'human' : 'robot');
      if (source === 'human' && action.type !== 'pair' && Date.now() < this.gateUntil(snap)) {
        const code = snap.trickPauseUntil && Date.now() < snap.trickPauseUntil ? 'TRICK_PAUSE' : 'EVENT_PAUSE';
        await this.audit(gameId, actor.userId, seat, action.type, actionId, false, code, source);
        throw conflict('A result is showing - your turn starts in a moment', code);
      }
      const kvKey = `act:${gameId}:${actionId}`;
      if ((game.actionIds || []).includes(actionId) || !(await this.kv.setNx(kvKey, 6 * 3600))) {
        await this.audit(gameId, actor.userId, seat, action.type, actionId, false, 'DUPLICATE_ACTION', source);
        throw conflict('Duplicate action', 'DUPLICATE_ACTION');
      }
      let adv;
      try {
        const r = this.dispatch(snap.engine, seat, action);
        adv = this.advance(r, snap);
      } catch (e) {
        await this.kv.del(kvKey);
        if (e instanceof AppError) throw e;
        if (e && e.name === 'GameError') {
          await this.audit(gameId, actor.userId, seat, action.type, actionId, false, e.code || e.message, source);
          throw badRequest(e.message, e.code || 'INVALID_ACTION');
        }
        throw e;
      }
      const next = { engine: adv.state, match: adv.match, result: snap.result, betweenRounds: false };
      const updated = await this.commit(game, snap, next, adv, { actionId, isRobot: source !== 'human', seat, actionType: action.type, userId: actor.userId, source });
      return { version: updated.version, phase: updated.phase };
    });
  }

  async audit(gameId, userId, seat, action, actionId, accepted, reason, actor) {
    await this.ds.getRepository('GameAuditLog').save({ gameId, userId: userId || null, seat: seat === undefined ? null : seat, action, actionId, accepted, reason, actor }).catch(() => {});
  }

  /** One transaction: snapshot + normalized rows + audit; then publish. */
  async commit(game, prevSnap, nextSnap, adv, info) {
    const gs = await this.settings.get('game.settings');
    const finished = adv.finished;
    let resultSummary = null;
    const pauseMs = adv.events.some((e) => e.type === 'trickCompleted') ? this.trickPauseMs(gs) : 0;
    const pauseUntil = pauseMs > 0 ? Date.now() + pauseMs : null;
    nextSnap.trickPauseUntil = pauseUntil;
    // Event hold: one consistent server-side pause (eventDelayMs) before the next step. Nobody (humans, robots, timers) acts meanwhile.
    const hold = this.eventHold(adv, this.eventDelayMs(gs), pauseUntil);
    nextSnap.holdUntil = hold ? hold.until : (prevSnap.holdUntil && prevSnap.holdUntil > Date.now() ? prevSnap.holdUntil : null);
    nextSnap.holdKind = hold ? hold.kind : (nextSnap.holdUntil ? prevSnap.holdKind || null : null);
    nextSnap.holdInfo = hold ? hold.info : (nextSnap.holdUntil ? prevSnap.holdInfo || null : null);
    nextSnap.holdSeq = (prevSnap.holdSeq || 0) + (hold ? 1 : 0);
    if (finished) {
      const rounds = adv.match.history.map((h) => h.summary);
      resultSummary = {
        matchStatus: 'COMPLETED', winnerTeam: adv.match.winnerTeam, winnerTeamKey: adv.match.winnerTeam ? `TEAM_${adv.match.winnerTeam}` : null,
        draw: !!adv.match.draw, scoreA: adv.match.scores.A, scoreB: adv.match.scores.B,
        matchScore: { A: adv.match.scores.A, B: adv.match.scores.B }, redBlack: adv.match.counts, winTarget: adv.match.target, maxRounds: adv.match.profile.maxRounds,
        roundsPlayed: rounds.length, rounds, finalResultAt: nextSnap.holdUntil ? new Date(nextSnap.holdUntil).toISOString() : null,
        endReason: Math.abs(adv.match.scores.A) >= adv.match.target || Math.abs(adv.match.scores.B) >= adv.match.target ? 'WIN_TARGET' : 'MAX_ROUNDS',
      };
      nextSnap.result = resultSummary;
    }
    nextSnap.betweenRounds = !!adv.betweenRounds;
    nextSnap.nextRoundAt = adv.betweenRounds ? (nextSnap.holdUntil || pauseUntil || Date.now()) + Math.max(0, adv.match.profile.roundDelayMs || 0) : null;
    const nextVersion = game.version + 1;
    const ids = [...(game.actionIds || []), ...(info.actionId ? [info.actionId] : [])].slice(-300);
    const patch = {
      snapshot: nextSnap, phase: adv.betweenRounds ? 'ROUND_SCORING' : nextSnap.engine.phase, version: nextVersion, actionIds: ids,
      matchScore: { A: adv.match.scores.A, B: adv.match.scores.B, target: adv.match.target },
      dealerSeat: nextSnap.engine.dealerSeat, roundNumber: nextSnap.engine.roundNumber,
      // declaring a pair is not a turn action: it must not restart the turn timer
      turnDeadline: finished || adv.betweenRounds ? null : info.actionType === 'pair' ? game.turnDeadline : this.deadline(nextSnap.engine, gs, adv.match.profile, Math.max(this.gateUntil(nextSnap), Date.now())),
      status: finished ? 'COMPLETED' : 'PLAYING', endedAt: finished ? new Date() : null,
      matchStatus: adv.match.status, winnerTeam: adv.match.winnerTeam || null, redBlack: adv.match.counts,
    };
    await this.ds.transaction(async (em) => {
      const res = await em.getRepository('Game').update({ id: game.id, version: game.version }, patch);
      if (!res.affected) throw conflict('Game changed concurrently, retry', 'VERSION_CONFLICT');
      const ctx = this.newCtx(em, game, nextSnap, info.actionId, info.isRobot, {
        trickNo: (prevSnap.engine.completedTricks || []).length + 1, bidSeq: ((prevSnap.engine.bidding || {}).history || []).length,
      });
      ctx.round = await em.getRepository('GameRound').findOne({ where: { gameId: game.id, roundNumber: prevSnap.engine.roundNumber } });
      if (info.actionType) {
        await em.getRepository('GameAuditLog').save({
          gameId: game.id, userId: info.userId || null, seat: info.seat, action: info.actionType, actionId: info.actionId, accepted: true, actor: info.source,
        });
      }
      await this.recordEvents(ctx, adv.events);
      if (finished) await this.finalize(em, game, nextSnap, resultSummary);
    });
    const fresh = { ...game, ...patch };
    const roundDone = adv.events.find((e) => e.type === 'roundCompleted');
    if (roundDone) await this.rewards.onRound(nextSnap.match.players, roundDone).catch(() => {});
    this.publishChange(fresh, nextSnap, adv.events, { finished, resultSummary, betweenRounds: !!adv.betweenRounds });
    if (adv.betweenRounds) this.scheduleNextRound(game.id, Math.max(0, nextSnap.nextRoundAt - Date.now()));
    if (finished) await this.afterFinish(fresh, nextSnap, resultSummary);
    return fresh;
  }

  /**
   * Which announcement (if any) the clients must show, and until when the server holds the game.
   * Match/round results wait for the trick-win message first; other announcements start now.
   */
  eventHold(adv, delay, trickUntil) {
    if (!(delay > 0)) return null;
    const ev = (t) => adv.events.find((e) => e.type === t);
    const now = Date.now();
    const base = trickUntil || now;
    if (adv.finished) return { kind: 'MATCH_RESULT', until: base + delay, info: null };
    if (adv.betweenRounds) return { kind: 'ROUND_RESULT', until: base + delay, info: null };
    const rev = ev('trumpRevealed');
    if (rev) return { kind: 'TRUMP_REVEAL', until: now + delay, info: { seat: rev.seat, suit: rev.suit, reason: rev.reason } };
    const pair = ev('pairDeclared');
    if (pair) return { kind: 'PAIR', until: now + delay, info: { seat: pair.declaredBySeat === undefined ? null : pair.declaredBySeat, pairOwnerTeam: pair.pairOwnerTeam === undefined ? null : pair.pairOwnerTeam } };
    const dbl = adv.events.find((e) => e.type === 'doubleUpdated' && (e.state === 'DOUBLED' || e.state === 'REDOUBLED'));
    if (dbl) return { kind: 'DOUBLE', until: now + delay, info: { state: dbl.state, multiplier: dbl.multiplier, by: dbl.by } };
    const bid = adv.events.find((e) => e.type === 'biddingCompleted' && !e.allPass);
    if (bid) return { kind: 'BID_WON', until: now + delay, info: { seat: bid.declarerSeat, amount: bid.amount } };
    return null;
  }

  async finalize(em, game, snap, result) {
    await em.getRepository('GameResult').save({
      gameId: game.id, winnerTeam: result.winnerTeam, scoreA: result.scoreA, scoreB: result.scoreB, rounds: result.roundsPlayed, details: result, endedAt: new Date(),
    });
    for (const team of ['A', 'B']) {
      await em.getRepository('GameTeam').update({ gameId: game.id, team }, { score: team === 'A' ? result.scoreA : result.scoreB, isWinner: result.winnerTeam === team });
    }
    if (game.roomId) await em.getRepository('GameRoom').update({ id: game.roomId }, { status: 'COMPLETED' });
    await em.getRepository('GameRound').update({ gameId: game.id, roundNumber: snap.engine.roundNumber }, { status: 'COMPLETED', endedAt: new Date() });
  }

  async afterFinish(game, snap, result) {
    for (const p of snap.match.players) {
      if (!p.userId || p.isRobot) continue;
      const team = p.seat % 2 === 0 ? 'A' : 'B';
      const won = result.winnerTeam === team;
      try {
        await this.profiles.recordMatch(p.userId, { won, points: team === 'A' ? result.scoreA : result.scoreB });
        await this.notifications.create(p.userId, {
          type: 'GAME_RESULT', title: won ? 'You won the match!' : 'Match finished',
          body: `Final score A ${result.scoreA} - B ${result.scoreB}`, data: { gameId: game.id },
        });
      } catch (e) { /* stats must not break the game flow */ }
    }
    await this.rewards.onMatchFinished(game, snap.match.players, result).catch(() => {});
    this.bus.publish('game.completed', { gameId: game.id, roomId: game.roomId, result });
  }

  // ---------------------------------------------------------------- rounds
  scheduleNextRound(gameId, delayMs) {
    const prev = this.roundTimers.get(gameId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.roundTimers.delete(gameId);
      this.startNextRound(gameId).catch(() => {});
    }, Math.max(0, delayMs));
    if (timer.unref) timer.unref();
    this.roundTimers.set(gameId, timer);
  }

  async onApplicationBootstrap() {
    const rows = await this.ds.getRepository('Game').find({ where: { status: 'PLAYING' } }).catch(() => []);
    for (const g of rows) {
      const snap = g.snapshot;
      if (snap && snap.betweenRounds) this.scheduleNextRound(g.id, Math.max(0, (snap.nextRoundAt || 0) - Date.now()));
    }
  }

  onModuleDestroy() {
    for (const tm of this.roundTimers.values()) clearTimeout(tm);
    this.roundTimers.clear();
  }

  /** Deal the next round of a parked match: new shuffle, same seats (robots/humans unchanged). */
  async startNextRound(gameId) {
    return this.lock(`game:${gameId}`, async () => {
      const game = await this.load(gameId).catch(() => null);
      if (!game || game.status !== 'PLAYING') return null;
      const snap = game.snapshot;
      if (!snap.betweenRounds) return null;
      const match = snap.match;
      const first = E.createGameWithEvents({
        gameId, roomId: game.roomId, players: match.players, profile: match.profile, dealerSeat: match.dealerSeat, roundNumber: match.roundNumber,
        totalRounds: match.totalRounds, roundResults: E.roundResultsOf(match), matchScore: { A: match.scores.A, B: match.scores.B, target: match.target },
      });
      // keep live seat/presence data from the parked state
      first.state.players.forEach((p, i) => {
        const old = snap.engine.players[i];
        if (old) Object.assign(p, { isRobot: old.isRobot, connected: old.connected, userId: old.userId, username: old.username, avatar: old.avatar });
      });
      const next = { engine: first.state, match, result: null, betweenRounds: false, nextRoundAt: null };
      const gs = await this.settings.get('game.settings');
      const patch = {
        snapshot: next, phase: first.state.phase, version: game.version + 1, dealerSeat: first.state.dealerSeat, roundNumber: first.state.roundNumber,
        turnDeadline: this.deadline(first.state, gs, match.profile),
      };
      await this.ds.transaction(async (em) => {
        const res = await em.getRepository('Game').update({ id: gameId, version: game.version }, patch);
        if (!res.affected) throw conflict('Game changed concurrently, retry', 'VERSION_CONFLICT');
        const ctx = this.newCtx(em, game, next, null, true, { trickNo: 1, bidSeq: 0 });
        await this.recordEvents(ctx, first.events);
      });
      const fresh = { ...game, ...patch };
      this.publishChange(fresh, next, first.events, { roundStarted: true });
      return fresh;
    });
  }

  // ---------------------------------------------------------------- recording
  async openRound(em, game, roundNumber, dealerSeat) {
    const repo = em.getRepository('GameRound');
    let round = await repo.findOne({ where: { gameId: game.id, roundNumber } });
    if (round) {
      // redeal after an all-pass auction: wipe this round's partial rows
      await em.getRepository('GameCard').delete({ roundId: round.id });
      await em.getRepository('BidHistory').delete({ roundId: round.id });
      await repo.update({ id: round.id }, { dealerSeat, status: 'PLAYING' });
      round = await repo.findOne({ where: { id: round.id } });
    } else {
      round = await repo.save({ gameId: game.id, roundNumber, dealerSeat, status: 'PLAYING', startedAt: new Date() });
    }
    return round;
  }

  async recordEvents(ctx, events) {
    const em = ctx.em;
    let seq = await em.getRepository('GameHistory').count({ where: { gameId: ctx.game.id } });
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'cardsDistributed' && ev.stage === 1) {
        const prev = events[i - 1];
        if (!(prev && prev.type === 'cardsDistributed' && prev.stage === 1)) {
          const rs = events.slice(i).find((e) => e.type === 'roundStarted');
          ctx.round = await this.openRound(em, ctx.game, rs.roundNumber, rs.dealerSeat);
          ctx.scratch.trickNo = 1;
          ctx.scratch.bidSeq = 0;
        }
      }
      if (!ctx.round) continue;
      if (ev.type === 'roundCompleted') {
        const r = ev.result || {};
        await em.getRepository('GameRound').update({ id: ctx.round.id }, {
          status: 'COMPLETED', endedAt: new Date(), multiplier: ev.multiplier, success: ev.success, gamePointsDelta: ev.gamePointsDelta,
          pairInfo: {
            hasTrumpPair: !!r.hasTrumpPair, pairOwnerTeam: r.pairOwnerTeam === undefined ? null : r.pairOwnerTeam, trumpSuit: r.trumpSuit === undefined ? null : r.trumpSuit,
            originalBid: r.originalBid, pairAdjustment: r.pairAdjustment || 0, adjustedBid: r.adjustedBid, declaredBySeat: r.pairDeclaredBySeat === undefined ? null : r.pairDeclaredBySeat,
          },
        });
      }
      if (ev.type === 'pairDeclared') {
        // full info incl. the suit (server-side record); the broadcast event omits the suit while trump is hidden
        const p = ctx.state.pair;
        if (p) await em.getRepository('GameRound').update({ id: ctx.round.id }, { pairInfo: { ...p } });
      }
      if (ev.type === 'contractSet') {
        await em.getRepository('GameRound').update({ id: ctx.round.id }, { contractAmount: ev.contract.amount, contractTeam: ev.contract.teamId, contractSeat: ev.contract.declarerSeat });
      }
      if ((ev.type === 'trumpSelected' && ev.suit) || ev.type === 'trumpSuitPrivate') {
        await em.getRepository('GameRound').update({ id: ctx.round.id }, { trumpSuit: ev.suit, trumpSelectionMode: ev.selectionMode || 'SUIT' });
      }
      if (ev.type === 'trumpSelected' && ev.selectionMode) {
        await em.getRepository('GameRound').update({ id: ctx.round.id }, { trumpSelectionMode: ev.selectionMode });
      }
      if (ev.type === 'seventhCardPrivate' || ev.type === 'seventhCardSelected' || ev.type === 'seventhCardRevealed') {
        const sc = ctx.state.seventhCard;
        if (sc) await em.getRepository('GameRound').update({ id: ctx.round.id }, { selectedSeventhCard: { seat: sc.seat, card: sc.card, suit: sc.suit, status: sc.status, pickedSlot: sc.pickedSlot } });
      }
      if (ev.type === 'jokerSelected' || ev.type === 'jokerPrivate') {
        const jp = ctx.state.jokerPick;
        if (jp) await em.getRepository('GameRound').update({ id: ctx.round.id }, { selectedJoker: { slot: jp.pickedSlot, hit: jp.hit, joker: jp.joker, swappedCard: jp.swappedCard, seat: jp.declarerSeat } });
      }
      if (ev.type === 'roundStarted') {
        await em.getRepository('GameRound').update({ id: ctx.round.id }, {
          seventhCardEnabled: !!ctx.state.profile.seventhCardMode, jokerEnabled: !!ctx.state.profile.jokerMode, jokerCount: ctx.state.profile.jokerCount,
          jokerPoints: ctx.state.profile.jokerPoints, jokerPriority: ctx.state.profile.jokerMode ? ctx.state.profile.jokerPriority : null,
        });
      }
      for (const r of this.recorders) await r.handle(ctx, ev);
      if (ev.visibleTo === 'all' && ev.type !== 'cardsDistributed') {
        const { visibleTo, _tricks, ...data } = ev;
        seq += 1;
        await em.getRepository('GameHistory').save({ gameId: ctx.game.id, seq, type: ev.type, data });
      }
    }
  }

  // ---------------------------------------------------------------- publishing
  publishChange(game, snap, events, extra = {}) {
    const st = snap.engine;
    const views = {};
    for (const p of snap.match.players) {
      if (!p.isRobot && p.userId) views[p.userId] = this.viewFor(game, snap, p.seat);
    }
    const clean = events.map((e) => { const { _tricks, ...rest } = e; return rest; });
    this.bus.publish('game.changed', {
      gameId: game.id, roomId: game.roomId, version: game.version, phase: st.phase, status: game.status,
      turnSeat: turnSeatOf(st), turnDeadline: game.turnDeadline || null, trickPauseUntil: snap.trickPauseUntil || null, gateUntil: this.gateUntil(snap) || null, holdUntil: snap.holdUntil || null, holdKind: snap.holdKind || null,
      players: snap.match.players.map((p) => ({ seat: p.seat, userId: p.userId, isRobot: p.isRobot, robotDifficulty: p.robotDifficulty, username: p.username })),
      events: clean, views, publicState: this.publicView(game, snap), profile: snap.match.profile, ...extra,
    });
  }

  // ---------------------------------------------------------------- presence
  /** Mark a human seat disconnected/reconnected; the seat and state are preserved. */
  async setConnected(gameId, userId, connected) {
    return this.lock(`game:${gameId}`, async () => {
      const game = await this.load(gameId);
      if (game.status !== 'PLAYING') return null;
      const snap = game.snapshot;
      const seat = this.seatOfUser(snap, userId);
      if (seat === null) return null;
      if (snap.engine.players[seat].connected === connected) return { seat, changed: false };
      const r = connected ? E.handlePlayerReconnect(snap.engine, seat) : E.handlePlayerDisconnect(snap.engine, seat);
      const next = { engine: r.state, match: snap.match, result: snap.result };
      const version = game.version + 1;
      await this.ds.getRepository('Game').update({ id: game.id }, { snapshot: next, version });
      await this.ds.getRepository('GamePlayer').update({ gameId, seat }, { disconnectedAt: connected ? null : new Date() });
      const hist = this.ds.getRepository('GameHistory');
      const seq = (await hist.count({ where: { gameId } })) + 1;
      await hist.save({ gameId, seq, type: connected ? 'playerReconnected' : 'playerDisconnected', data: { type: connected ? 'playerReconnected' : 'playerDisconnected', seat } });
      const fresh = { ...game, snapshot: next, version };
      this.publishChange(fresh, next, r.events, { presence: true });
      return { seat, changed: true };
    });
  }

  /**
   * A human permanently leaves a live game (penalty applies). If robots are allowed and another human remains,
   * a robot takes the seat at once and finishes the game for that team; otherwise the game is abandoned.
   */
  async leaveTable(gameId, userId) {
    return this.lock(`game:${gameId}`, async () => {
      const game = await this.load(gameId);
      const snap = game.snapshot;
      const seat = this.seatOfUser(snap, userId);
      if (seat === null) throw forbidden('You are not a player in this game', 'NOT_PARTICIPANT');
      if (game.status !== 'PLAYING') throw conflict('Game is not in progress', 'GAME_NOT_ACTIVE');
      const room = game.roomId ? await this.ds.getRepository('GameRoom').findOne({ where: { id: game.roomId } }) : null;
      const robotCfg = await this.settings.get('robots.config');
      const othersHuman = snap.match.players.filter((p) => p.userId && !p.isRobot && p.userId !== userId).length;
      const robotsOk = !!(room && room.robotsAllowed && robotCfg.enabled);
      const abandon = !robotsOk || othersHuman === 0;
      const leaver = snap.match.players[seat];
      const meta = { gameId, roomId: game.roomId, seat, username: leaver.username, penalty: true, outcome: abandon ? 'abandoned' : 'robotReplaced' };
      const roomRepo = this.ds.getRepository('GameRoom');
      const seatRepo = this.ds.getRepository('RoomPlayer');
      let fresh; let events;
      if (abandon) {
        await this.ds.getRepository('Game').update({ id: gameId }, { status: 'CANCELLED', endedAt: new Date(), turnDeadline: null, version: game.version + 1 });
        if (game.roomId) {
          await roomRepo.update({ id: game.roomId }, { status: 'CANCELLED' });
          await seatRepo.update({ roomId: game.roomId, userId }, { connected: false, status: 'LEFT' });
        }
        fresh = { ...game, status: 'CANCELLED', version: game.version + 1, turnDeadline: null };
        events = [
          { type: 'playerLeft', seat, userId, username: leaver.username, penalty: true, visibleTo: 'all' },
          { type: 'gameCancelled', reason: 'player left', visibleTo: 'all' },
        ];
      } else {
        const used = snap.match.players.map((p) => p.username);
        const profs = (await this.ds.getRepository('RobotProfile').find({ where: { enabled: true } })).filter((p) => !used.includes(p.name));
        const prof = profs.length ? profs[crypto.randomInt(0, profs.length)] : null;
        const names = (robotCfg.names || []).filter((n) => !used.includes(n));
        const name = prof ? prof.name : names.length ? names[crypto.randomInt(0, names.length)] : `Bot ${crypto.randomInt(100, 999)}`;
        const botAvatar = prof ? prof.avatar || null : null;
        const difficulty = robotCfg.defaultDifficulty || 'MEDIUM';
        const mp = snap.match.players[seat];
        Object.assign(mp, { userId: null, isRobot: true, robotDifficulty: difficulty, username: name, avatar: botAvatar });
        const ep = snap.engine.players && snap.engine.players[seat];
        if (ep) Object.assign(ep, { isRobot: true, connected: true, userId: null, username: name, avatar: botAvatar });
        const next = { engine: snap.engine, match: snap.match, result: snap.result };
        const version = game.version + 1;
        await this.ds.getRepository('Game').update({ id: gameId }, { snapshot: next, version });
        await this.ds.getRepository('GamePlayer').update({ gameId, seat }, { isRobot: true, robotDifficulty: difficulty, username: name, avatar: botAvatar, disconnectedAt: null });
        if (game.roomId) {
          await seatRepo.update({ roomId: game.roomId, userId }, { userId: null, isRobot: true, robotName: name, robotAvatar: botAvatar, robotDifficulty: difficulty, ready: true, connected: true });
          if (room.hostId === userId) {
            const nh = snap.match.players.find((p) => p.userId && !p.isRobot);
            if (nh) await roomRepo.update({ id: game.roomId }, { hostId: nh.userId });
          }
        }
        fresh = { ...game, snapshot: next, version };
        events = [
          { type: 'playerLeft', seat, userId, username: leaver.username, penalty: true, visibleTo: 'all' },
          { type: 'robotJoined', seat, username: name, difficulty, visibleTo: 'all' },
        ];
      }
      await this.audit(gameId, userId, seat, 'leaveTable', null, true, `penalty:${meta.outcome}`, 'human');
      await this.ds.getRepository('UserActivityLog').save({ userId, action: 'game.leave', meta }).catch(() => {});
      await this.profiles.recordMatch(userId, { won: false, points: 0 }).catch(() => {});
      await this.notifications.create(userId, {
        type: 'GAME_LEFT', title: 'You left the table', body: 'Leaving a live game counts as a loss.', data: { gameId },
      }).catch(() => {});
      this.publishChange(fresh, fresh.snapshot, events, { left: true, cancelled: abandon });
      if (game.roomId) {
        this.bus.publish('room.changed', { roomId: game.roomId, room: null, events: [], leave: [userId] });
        this.bus.publish('room.status', { roomId: game.roomId, room: { id: game.roomId, status: abandon ? 'CANCELLED' : 'PLAYING' } });
      }
      this.bus.publish('game.left', { gameId, userId });
      return { gameId, roomId: game.roomId, left: true, penalty: true, abandoned: abandon, robotReplaced: !abandon };
    });
  }

  async markTimeout(gameId, seat) {
    this.bus.publish('game.timeout', { gameId, seat });
  }

  /** Admin close of a live game: no result is recorded and no game data is altered. */
  async cancelGame(gameId, reason = 'closed by admin') {
    return this.lock(`game:${gameId}`, async () => {
      const game = await this.load(gameId);
      if (game.status !== 'PLAYING') return game;
      await this.ds.getRepository('Game').update({ id: gameId }, { status: 'CANCELLED', endedAt: new Date(), turnDeadline: null, version: game.version + 1 });
      await this.audit(gameId, null, null, 'game.cancelled', null, true, reason, 'admin');
      const fresh = { ...game, status: 'CANCELLED', version: game.version + 1, turnDeadline: null };
      this.publishChange(fresh, game.snapshot, [{ type: 'gameCancelled', reason, visibleTo: 'all' }], { cancelled: true });
      return fresh;
    });
  }

  // ---------------------------------------------------------------- queries
  async listForUser(userId, page, limit) {
    const [rows, total] = await this.ds.getRepository('GamePlayer').findAndCount({
      where: { userId }, relations: ['game'], order: { createdAt: 'DESC' }, skip: (page - 1) * limit, take: limit,
    });
    return {
      total,
      items: rows.map((r) => ({ id: r.gameId, roomId: r.game.roomId, status: r.game.status, phase: r.game.phase, seat: r.seat, team: r.team, matchScore: r.game.matchScore, startedAt: r.game.startedAt, endedAt: r.game.endedAt })),
    };
  }
  async assertAccess(gameId, auth) {
    if (auth.type === 'admin') return;
    const gp = await this.ds.getRepository('GamePlayer').findOne({ where: { gameId, userId: auth.sub } });
    if (!gp) throw forbidden('You are not a player in this game', 'NOT_PARTICIPANT');
  }
  async history(gameId) {
    return this.ds.getRepository('GameHistory').find({ where: { gameId }, order: { seq: 'ASC' } });
  }
  async result(gameId) {
    const game = await this.load(gameId);
    const r = await this.ds.getRepository('GameResult').findOne({ where: { gameId } });
    if (!r) throw notFound('Game not finished yet', 'RESULT_NOT_READY');
    const players = await this.playersOf(gameId);
    const det = r.details || {};
    return { gameId, status: game.status, winnerTeam: r.winnerTeam, draw: !!det.draw, scoreA: r.scoreA, scoreB: r.scoreB, matchScore: { A: r.scoreA, B: r.scoreB },
      matchStatus: 'COMPLETED', winnerTeamKey: r.winnerTeam ? `TEAM_${r.winnerTeam}` : null, redBlack: det.redBlack || null, winTarget: det.winTarget || null, maxRounds: det.maxRounds || null, endReason: det.endReason || null,
      rounds: det.rounds || [], roundsPlayed: r.rounds, roundResults: det.rounds || [], details: det, endedAt: r.endedAt,
      players: players.map((p) => ({ seat: p.seat, team: p.team, userId: p.userId, username: p.username, isRobot: p.isRobot, won: p.team === r.winnerTeam })) };
  }
  async summary(gameId) {
    const game = await this.load(gameId);
    const players = await this.playersOf(gameId);
    return {
      id: game.id, roomId: game.roomId, status: game.status, phase: game.phase, matchScore: game.matchScore, roundNumber: game.roundNumber,
      startedAt: game.startedAt, endedAt: game.endedAt,
      players: players.map((p) => ({ seat: p.seat, team: p.team, userId: p.userId, username: p.username, avatar: p.avatar, isRobot: p.isRobot, robotDifficulty: p.robotDifficulty })),
    };
  }
}

module.exports = { GameService, turnSeatOf, variantFields, PRESETS };

