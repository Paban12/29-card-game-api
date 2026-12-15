'use strict';
/** Trump King & Queen pair: per-round pair info (owner team, suit, original/adjusted bid) on game_rounds. */
module.exports = class TrumpPair1700000000700 {
  name = 'TrumpPair1700000000700';

  async up(queryRunner) {
    await queryRunner.query('ALTER TABLE "game_rounds" ADD COLUMN IF NOT EXISTS "pairInfo" jsonb');
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE "game_rounds" DROP COLUMN IF EXISTS "pairInfo"');
  }
};
