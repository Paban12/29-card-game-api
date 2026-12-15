'use strict';
const { STORE_ITEMS, NEW_KEYS } = require('../../modules/store/catalog');

/** Collection 2: 6 card backs, 6 card faces and 8 table themes. Idempotent: inserts only keys that are missing, never touches existing rows. */
module.exports = class PremiumCosmetics21700000001000 {
  name = 'PremiumCosmetics21700000001000';

  async up(queryRunner) {
    const repo = queryRunner.manager.getRepository('StoreItem');
    for (const it of STORE_ITEMS) {
      if (!NEW_KEYS.includes(it.key)) continue;
      if (!(await repo.findOne({ where: { key: it.key } }))) await repo.save({ ...it });
    }
  }

  async down(queryRunner) {
    await queryRunner.manager.getRepository('StoreItem').delete(NEW_KEYS.map((key) => ({ key })));
  }
};
