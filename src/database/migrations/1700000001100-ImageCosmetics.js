'use strict';
const { STORE_ITEMS, NEW_KEYS_IMAGES } = require('../../modules/store/catalog');

/** Collection 3: card backs, card fronts and table themes made from the user's artwork (PNG assets). Idempotent: inserts only keys that are missing, never touches existing rows. */
module.exports = class ImageCosmetics1700000001100 {
  name = 'ImageCosmetics1700000001100';

  async up(queryRunner) {
    const repo = queryRunner.manager.getRepository('StoreItem');
    for (const it of STORE_ITEMS) {
      if (!NEW_KEYS_IMAGES.includes(it.key)) continue;
      if (!(await repo.findOne({ where: { key: it.key } }))) await repo.save({ ...it });
    }
  }

  async down(queryRunner) {
    await queryRunner.manager.getRepository('StoreItem').delete(NEW_KEYS_IMAGES.map((key) => ({ key })));
  }
};
