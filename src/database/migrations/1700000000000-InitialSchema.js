'use strict';
/**
 * Baseline schema migration. Generated from the entity metadata at run time so the
 * migration always matches the 32 EntitySchemas. Later schema changes must be added
 * as new timestamped migration files next to this one.
 */
module.exports = class InitialSchema1700000000000 {
  name = 'InitialSchema1700000000000';

  async up(queryRunner) {
    const plan = await queryRunner.connection.driver.createSchemaBuilder().log();
    for (const q of plan.upQueries) await queryRunner.query(q.query, q.parameters);
  }

  async down(queryRunner) {
    const tables = (await queryRunner.connection.entityMetadatas).map((m) => m.tableName);
    for (const t of tables) await queryRunner.query(`DROP TABLE IF EXISTS "${t}" CASCADE`);
  }
};
