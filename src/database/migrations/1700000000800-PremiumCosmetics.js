'use strict';
const { STORE_ITEMS } = require('../../modules/store/catalog');

/** Premium cosmetics: new epic/legendary card backs, card faces and table themes. Idempotent: only inserts missing keys. */
module.exports = class PremiumCosmetics1700000000800 {
  name = 'PremiumCosmetics1700000000800';

  async up(queryRunner) {
    const repo = queryRunner.manager.getRepository('StoreItem');
    for (const it of STORE_ITEMS) {
      if (it.price === 0) continue; // defaults are created by the base seed
      if (!(await repo.findOne({ where: { key: it.key } }))) await repo.save({ ...it });
    }
  }

  async down(queryRunner) {
    const keys = ['royal-dragon', 'neon-samurai', 'ice-diamond', 'golden-crown', 'cosmic-galaxy', 'phoenix-fire', 'gold-leaf', 'jewel-corner', 'imperial-gold', 'royal-diamond', 'royal-velvet', 'galaxy-night', 'golden-sultan', 'emerald-dragon'];
    await queryRunner.manager.getRepository('StoreItem').delete(keys.map((key) => ({ key })));
  }
};
