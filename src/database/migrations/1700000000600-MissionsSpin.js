'use strict';
/**
 * Daily missions + lucky spin: new tables (mission_templates, user_missions, spin_rewards, user_spins).
 * Uses the schema builder diff (like the baseline migration) so SQL always matches the entities; a no-op on a fresh
 * database. Templates and the spin table are inserted by `npm run seed`.
 */
module.exports = class MissionsSpin1700000000600 {
  name = 'MissionsSpin1700000000600';

  async up(queryRunner) {
    const plan = await queryRunner.connection.driver.createSchemaBuilder().log();
    for (const q of plan.upQueries) await queryRunner.query(q.query, q.parameters);
  }

  async down(queryRunner) {
    for (const t of ['user_spins', 'spin_rewards', 'user_missions', 'mission_templates']) {
      await queryRunner.query(`DROP TABLE IF EXISTS "${t}" CASCADE`);
    }
  }
};
