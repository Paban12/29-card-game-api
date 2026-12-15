'use strict';
/**
 * Admin features: broadcasts table, notifications.broadcastId, mission template XP/difficulty/dates, user mission XP,
 * plus the staff permissions and the Admin / Moderator / Support role permissions. Schema part uses the schema builder
 * diff (like the baseline migration) so the SQL always matches the entities; the role part only adds what is missing.
 */
module.exports = class AdminFeatures1700000000900 {
  name = 'AdminFeatures1700000000900';

  async up(queryRunner) {
    const plan = await queryRunner.connection.driver.createSchemaBuilder().log();
    for (const q of plan.upQueries) await queryRunner.query(q.query, q.parameters);
    const { seedRoles } = require('../../seed/seed-data');
    await seedRoles(queryRunner.manager);
  }

  async down(queryRunner) {
    await queryRunner.dropTable('broadcasts', true);
    await queryRunner.dropColumn('notifications', 'broadcastId');
    for (const c of ['xpReward', 'difficulty', 'startDate', 'endDate']) await queryRunner.dropColumn('mission_templates', c);
    await queryRunner.dropColumn('user_missions', 'xpReward');
  }
};
