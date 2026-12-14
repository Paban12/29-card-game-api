'use strict';
/** 6-round rules: per-round multiplier / outcome on game_rounds and round number / multiplier / delta on game_scores. */
module.exports = class SixRoundRules1700000000200 {
  name = 'SixRoundRules1700000000200';

  async up(queryRunner) {
    await queryRunner.query('ALTER TABLE "game_rounds" ADD COLUMN IF NOT EXISTS "multiplier" integer NOT NULL DEFAULT 1');
    await queryRunner.query('ALTER TABLE "game_rounds" ADD COLUMN IF NOT EXISTS "success" boolean');
    await queryRunner.query('ALTER TABLE "game_rounds" ADD COLUMN IF NOT EXISTS "gamePointsDelta" jsonb');
    await queryRunner.query('ALTER TABLE "game_scores" ADD COLUMN IF NOT EXISTS "roundNumber" integer NOT NULL DEFAULT 1');
    await queryRunner.query('ALTER TABLE "game_scores" ADD COLUMN IF NOT EXISTS "multiplier" integer NOT NULL DEFAULT 1');
    await queryRunner.query('ALTER TABLE "game_scores" ADD COLUMN IF NOT EXISTS "gamePointsDelta" integer NOT NULL DEFAULT 0');
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE "game_scores" DROP COLUMN IF EXISTS "gamePointsDelta"');
    await queryRunner.query('ALTER TABLE "game_scores" DROP COLUMN IF EXISTS "multiplier"');
    await queryRunner.query('ALTER TABLE "game_scores" DROP COLUMN IF EXISTS "roundNumber"');
    await queryRunner.query('ALTER TABLE "game_rounds" DROP COLUMN IF EXISTS "gamePointsDelta"');
    await queryRunner.query('ALTER TABLE "game_rounds" DROP COLUMN IF EXISTS "success"');
    await queryRunner.query('ALTER TABLE "game_rounds" DROP COLUMN IF EXISTS "multiplier"');
  }
};
