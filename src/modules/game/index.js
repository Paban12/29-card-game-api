'use strict';
const { Module, Controller, Get, Post, Bind, Req, Param, Body, Query, HttpCode, Dependencies } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured } = require('../../core/core.module');
const { v, paging } = require('../../common/validate');
const { paged } = require('../../common/http');
const { GameService } = require('./game.service');
const { RULE_SERVICES, TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService } = require('./rule-services');
const { ProfilesModule } = require('../profiles');
const { RewardsModule } = require('../rewards');
const { NotificationsModule } = require('../notifications');
const { CardsModule, BiddingModule, TrumpModule, TricksModule, ScoringModule, BiddingService, TrumpService, TricksService, ScoringService } = require('../recorders');

const actionId = { min: 8, max: 64 };
const CARD = /^((7|8|9|10|J|Q|K|A)[HDCS]|JK[12])$/;

@ApiTags('games')
@ApiBearerAuth()
@Controller('games')
@Secured({ type: 'user' })
@Dependencies(GameService, DataSource, BiddingService, TrumpService, TricksService, ScoringService, TrumpSelectionService, SeventhCardService, JokerSelectionService, JokerRuleService)
class GameController {
  constructor(games, ds, bidding, trump, tricks, scoring, trumpSel, seventh, jokerSel, jokerRules) {
    Object.assign(this, { games, ds, bidding, trumpSvc: trump, tricksSvc: tricks, scoring, trumpSel, seventh, jokerSel, jokerRules });
  }

  @Get()
  @Bind(Req(), Query())
  async list(req, q) {
    const { page, limit } = paging(q);
    const r = await this.games.listForUser(req.auth.sub, page, limit);
    return paged(r.items, page, limit, r.total);
  }

  @Get(':id')
  @Bind(Req(), Param('id'))
  async get(req, id) { await this.games.assertAccess(id, req.auth); return this.games.summary(id); }

  @Get(':id/state')
  @Bind(Req(), Param('id'))
  state(req, id) { return this.games.stateFor(id, req.auth.sub); }

  @Post(':id/bid') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ amount: { type: 'int', min: 1, max: 100 }, actionId })))
  bid(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'bid', amount: b.amount }, b.actionId); }

  @Post(':id/pass') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  pass(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'pass' }, b.actionId); }

  @Post(':id/trump') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ suit: { enum: ['H', 'D', 'C', 'S'], required: false }, mode: { enum: ['SUIT', 'SEVENTH_CARD'], required: false }, actionId })))
  trump(req, id, b) { return this.trumpSel.select(id, req.auth.sub, b); }

  /** 7th card mode: the declarer chooses Seventh card as the trump source. */
  @Post(':id/seventh-card') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ slot: { type: 'int', required: false }, actionId })))
  seventhCard(req, id, b) { return this.seventh.select(id, req.auth.sub, b.actionId, b.slot); }

  /** Joker pick: the declarer draws one of 4 face-down slots. */
  @Post(':id/joker-pick') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ slot: { type: 'int', min: 0, max: 3 }, actionId })))
  jokerPick(req, id, b) { return this.jokerSel.pick(id, req.auth.sub, b.slot, b.actionId); }

  /** Rule snapshot of the game (variant flags); identical for every player. */
  @Get(':id/rules')
  @Bind(Req(), Param('id'))
  async rules(req, id) { await this.games.assertAccess(id, req.auth); return this.jokerRules.rules(id); }

  @Post(':id/double') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  double(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'double' }, b.actionId); }

  @Post(':id/redouble') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  redouble(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'redouble' }, b.actionId); }

  /** Opponent team: declines the double. Declarer team: declines the redouble. */
  @Post(':id/decline-double') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  decline(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'decline' }, b.actionId); }

  @Post(':id/leave') @HttpCode(200)
  @Bind(Req(), Param('id'))
  leave(req, id) { return this.games.leaveTable(id, req.auth.sub); }

  /** Declare the trump King & Queen pair (server checks the dealt hand, trump suit and team). */
  @Post(':id/declare-pair') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  declarePair(req, id, b) { return this.games.declarePair(id, req.auth.sub, b.actionId); }

  @Post(':id/reveal-trump') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ actionId })))
  reveal(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'reveal' }, b.actionId); }

  @Post(':id/play-card') @HttpCode(200)
  @Bind(Req(), Param('id'), Body(v({ card: { pattern: CARD, patternMessage: 'card is invalid' }, actionId })))
  play(req, id, b) { return this.games.applyAction(id, { userId: req.auth.sub }, { type: 'play', card: b.card }, b.actionId); }

  @Get(':id/history')
  @Bind(Req(), Param('id'))
  async history(req, id) { await this.games.assertAccess(id, req.auth); return this.games.history(id); }

  @Get(':id/result')
  @Bind(Req(), Param('id'))
  async result(req, id) { await this.games.assertAccess(id, req.auth); return this.games.result(id); }

  @Get(':id/bids')
  @Bind(Req(), Param('id'))
  async bids(req, id) { await this.games.assertAccess(id, req.auth); return this.bidding.list(this.ds, id); }

  @Get(':id/trump')
  @Bind(Req(), Param('id'))
  async trumpInfo(req, id) { await this.games.assertAccess(id, req.auth); return this.trumpSvc.publicInfo(this.ds, id); }

  @Get(':id/tricks')
  @Bind(Req(), Param('id'))
  async tricksList(req, id) { await this.games.assertAccess(id, req.auth); return this.tricksSvc.list(this.ds, id); }

  @Get(':id/scores')
  @Bind(Req(), Param('id'))
  async scores(req, id) { await this.games.assertAccess(id, req.auth); return this.scoring.list(this.ds, id); }
}

@Module({
  imports: [ProfilesModule, RewardsModule, NotificationsModule, CardsModule, BiddingModule, TrumpModule, TricksModule, ScoringModule],
  controllers: [GameController],
  providers: [GameService, ...RULE_SERVICES],
  exports: [GameService, ...RULE_SERVICES],
})
class GameModule {}

module.exports = { GameModule, GameService };

