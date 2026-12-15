'use strict';
/** Match ending (first to +winTarget): matchStatus, winnerTeam and red/black counts on games; refreshes the default rule profile. */
module.exports = class MatchWinTarget1700000000800 {
  name = 'MatchWinTarget1700000000800';

  async up(queryRunner) {
    await queryRunner.query(`ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "matchStatus" varchar(12) NOT NULL DEFAULT 'IN_PROGRESS'`);
    await queryRunner.query('ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "winnerTeam" varchar(1)');
    await queryRunner.query('ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "redBlack" jsonb');
    await queryRunner.query(`UPDATE "games" SET "matchStatus" = 'COMPLETED' WHERE "status" = 'COMPLETED'`);
    await queryRunner.query(`UPDATE "games" g SET "winnerTeam" = r."winnerTeam" FROM "game_results" r WHERE r."gameId" = g."id" AND g."winnerTeam" IS NULL`);
    // default rule profile: first to +target instead of a fixed 6 rounds (new matches only; running games keep their snapshot)
    await queryRunner.query(`UPDATE "game_rule_profiles" SET "config" = (("config")::jsonb || '{"matchMode":"multi","targetScore":6,"maxRounds":50,"profileVersion":4}'::jsonb) WHERE "isDefault" = true`);
  }

  async down(queryRunner) {
    await queryRunner.query('ALTER TABLE "games" DROP COLUMN IF EXISTS "redBlack"');
    await queryRunner.query('ALTER TABLE "games" DROP COLUMN IF EXISTS "winnerTeam"');
    await queryRunner.query('ALTER TABLE "games" DROP COLUMN IF EXISTS "matchStatus"');
  }
};
