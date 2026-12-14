'use strict';
/**
 * Coins, daily rewards, XP, achievements and themes: new tables and user_profiles columns.
 * Uses the schema builder diff (like the baseline migration) so the SQL always matches the entities,
 * and is a no-op on a fresh database where the baseline already created everything.
 * Wallet backfill (signup bonus for existing users) and achievement rows are done by `npm run seed`.
 */
module.exports = class CoinsRewardsThemes1700000000300 {
  name = 'CoinsRewardsThemes1700000000300';

  async up(queryRunner) {
    const plan = await queryRunner.connection.driver.createSchemaBuilder().log();
    for (const q of plan.upQueries) await queryRunner.query(q.query, q.parameters);
  }

  async down(queryRunner) {
    for (const t of ['user_themes', 'user_achievements', 'achievements', 'coin_transactions', 'user_wallets']) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${t}" CASCADE`);
    }
    for (const c of ['selectedTheme', 'lastPlayDay', 'playStreakDays']) {
      await queryRunner.query(`ALTER TABLE "user_profiles" DROP COLUMN IF EXISTS "${c}"`);
    }
  }
};
