'use strict';
/** Cosmetic store: store_items, user_cosmetics and the equipped-cosmetic columns on user_profiles. */
module.exports = class CosmeticStore1700000000500 {
  name = 'CosmeticStore1700000000500';

  async up(queryRunner) {
    const plan = await queryRunner.connection.driver.createSchemaBuilder().log();
    for (const q of plan.upQueries) await queryRunner.query(q.query, q.parameters);
  }

  async down(queryRunner) {
    for (const t of ['user_cosmetics', 'store_items']) await queryRunner.dropTable(t, true);
    for (const c of ['cardBack', 'cardFace', 'suitColors']) await queryRunner.dropColumn('user_profiles', c);
  }
};
