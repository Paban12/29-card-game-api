'use strict';
/**
 * Normalized-row recorders for game events. Each service owns one slice of the schema and is called by
 * GameService inside the same DB transaction as the snapshot update.
 *   CardsService    -> game_cards
 *   BiddingService  -> bid_history
 *   TrumpService    -> trump_selections
 *   TricksService   -> tricks, card_plays
 *   ScoringService  -> game_scores, game_results
 */
const { Module, Injectable } = require('@nestjs/common');

class CardsService {
  /** Dealt cards are stored server-side only; they are never returned by any API. */
  async handle(ctx, ev) {
    if (ev.type !== 'cardsDistributed') return;
    const repo = ctx.em.getRepository('GameCard');
    const existing = await repo.find({ where: { roundId: ctx.round.id, seat: ev.seat } });
    const have = new Set(existing.map((c) => c.card));
    for (const card of ev.cards) {
      if (have.has(card)) continue;
      await repo.save({ gameId: ctx.game.id, roundId: ctx.round.id, seat: ev.seat, card, dealStage: ev.stage === 2 ? 'SECOND' : 'FIRST' });
    }
  }
}
Injectable()(CardsService);

class BiddingService {
  async handle(ctx, ev) {
    if (ev.type !== 'bidUpdated') return;
    ctx.scratch.bidSeq += 1;
    await ctx.em.getRepository('BidHistory').save({
      gameId: ctx.game.id, roundId: ctx.round.id, seat: ev.seat, action: ev.action, amount: ev.amount == null ? null : ev.amount,
      seq: ctx.scratch.bidSeq, actionId: ctx.actionId || null, isRobot: !!ctx.isRobot,
    });
  }
  list(ds, gameId) {
    return ds.getRepository('BidHistory').find({ where: { gameId }, order: { createdAt: 'ASC', seq: 'ASC' } });
  }
}
Injectable()(BiddingService);

class TrumpService {
  async handle(ctx, ev) {
    const repo = ctx.em.getRepository('TrumpSelection');
    if (ev.type === 'trumpSelected') {
      await repo.save({
        gameId: ctx.game.id, roundId: ctx.round.id, seat: ev.seat, suit: ctx.state.trump.suit, revealed: ev.mode === 'open',
        revealedAt: ev.mode === 'open' ? new Date() : null,
      });
    } else if (ev.type === 'trumpRevealed') {
      await repo.update({ roundId: ctx.round.id }, { revealed: true, revealedAt: new Date(), revealedBySeat: ev.seat });
    }
  }
  /** Public view only: the suit is hidden until revealed. */
  async publicInfo(ds, gameId) {
    const rows = await ds.getRepository('TrumpSelection').find({ where: { gameId }, order: { createdAt: 'ASC' } });
    return rows.map((r) => ({ roundId: r.roundId, declarerSeat: r.seat, revealed: r.revealed, suit: r.revealed ? r.suit : null, revealedBySeat: r.revealedBySeat }));
  }
}
Injectable()(TrumpService);

class TricksService {
  async handle(ctx, ev) {
    const tricks = ctx.em.getRepository('Trick');
    if (ev.type === 'cardPlayed') {
      const no = ctx.scratch.trickNo;
      let trick = await tricks.findOne({ where: { roundId: ctx.round.id, trickNumber: no } });
      if (!trick) {
        trick = await tricks.save({ gameId: ctx.game.id, roundId: ctx.round.id, trickNumber: no, leadSeat: ev.seat, points: 0 });
      }
      const count = await ctx.em.getRepository('CardPlay').count({ where: { trickId: trick.id } });
      await ctx.em.getRepository('CardPlay').save({
        gameId: ctx.game.id, roundId: ctx.round.id, trickId: trick.id, seat: ev.seat, card: ev.card, playOrder: count + 1,
        actionId: ctx.actionId || null, isRobot: !!ctx.isRobot,
      });
    } else if (ev.type === 'trickCompleted') {
      await tricks.update({ roundId: ctx.round.id, trickNumber: ctx.scratch.trickNo }, { winnerSeat: ev.winnerSeat, points: ev.points, completedAt: new Date() });
      ctx.scratch.trickNo += 1;
    }
  }
  async list(ds, gameId) {
    const rows = await ds.getRepository('Trick').find({ where: { gameId }, order: { createdAt: 'ASC', trickNumber: 'ASC' } });
    const plays = await ds.getRepository('CardPlay').find({ where: { gameId }, order: { createdAt: 'ASC', playOrder: 'ASC' } });
    return rows.map((t) => ({
      roundId: t.roundId, trickNumber: t.trickNumber, leadSeat: t.leadSeat, winnerSeat: t.winnerSeat, points: t.points,
      plays: plays.filter((p) => p.trickId === t.id).map((p) => ({ seat: p.seat, card: p.card, isRobot: p.isRobot })),
    }));
  }
}
Injectable()(TricksService);

class ScoringService {
  async handle(ctx, ev) {
    if (ev.type === 'roundCompleted') {
      const r = ev.result;
      const tricks = ev._tricks || (ctx.state.completedTricks || []);
      const bonus = tricks.reduce((a, t) => a + (t.bonus || 0), 0);
      const lastWinner = tricks.slice(-1)[0];
      for (const team of ['A', 'B']) {
        await ctx.em.getRepository('GameScore').save({
          gameId: ctx.game.id, roundId: ctx.round.id, team, points: r.teamPoints[team], tricks: r.tricks[team],
          lastTrickBonus: lastWinner && (lastWinner.winnerSeat % 2 === 0 ? 'A' : 'B') === team ? bonus : 0,
          contractMade: r.declarerTeam === team ? r.made : null, matchScoreAfter: 0,
          roundNumber: r.round || 1, multiplier: r.multiplier || 1, gamePointsDelta: r.gamePointsDelta[team],
        });
      }
      ctx.scratch.roundResult = r;
    } else if (ev.type === 'scoreUpdated' && ev.matchScore) {
      for (const team of ['A', 'B']) {
        await ctx.em.getRepository('GameScore').update({ roundId: ctx.round.id, team }, { matchScoreAfter: ev.matchScore[team] });
      }
    }
  }
  async list(ds, gameId) {
    return ds.getRepository('GameScore').find({ where: { gameId }, order: { createdAt: 'ASC' } });
  }
}
Injectable()(ScoringService);

class CardsModule {}
Module({ providers: [CardsService], exports: [CardsService] })(CardsModule);
class BiddingModule {}
Module({ providers: [BiddingService], exports: [BiddingService] })(BiddingModule);
class TrumpModule {}
Module({ providers: [TrumpService], exports: [TrumpService] })(TrumpModule);
class TricksModule {}
Module({ providers: [TricksService], exports: [TricksService] })(TricksModule);
class ScoringModule {}
Module({ providers: [ScoringService], exports: [ScoringService] })(ScoringModule);

module.exports = {
  CardsModule, CardsService, BiddingModule, BiddingService, TrumpModule, TrumpService, TricksModule, TricksService, ScoringModule, ScoringService,
};
