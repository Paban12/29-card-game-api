'use strict';
/**
 * Cosmetic store: card backs, card faces, suit colour schemes (DB catalog, admin editable) merged with the
 * table themes (served by ThemesService, kept at /api/themes). Purchases are one transaction on the coin ledger
 * (STORE_PURCHASE, refId = item key), so a repeated buy never charges twice.
 */
const { Module, Injectable, Dependencies, Controller, Get, Put, Post, Bind, Req, Param, Body, HttpCode } = require('@nestjs/common');
const { ApiTags, ApiBearerAuth } = require('@nestjs/swagger');
const { DataSource } = require('typeorm');
const { Secured, AuditService } = require('../../core/core.module');
const { v } = require('../../common/validate');
const { badRequest, notFound, forbidden } = require('../../common/errors');
const { RewardsModule, WalletService, ProgressionService, ThemesService } = require('../rewards');
const { STORE_ITEMS, DEFAULTS, PROFILE_FIELD, RARITIES } = require('./catalog');

const themeRarity = (t) => t.rarity || (t.price >= 1000 ? 'LEGENDARY' : t.price >= 600 ? 'EPIC' : t.price > 0 || t.minLevel > 1 ? 'RARE' : 'COMMON');
const itemJson = (r) => ({ key: r.key, type: r.type, name: r.name, description: r.description || '', price: r.price, minLevel: r.minLevel, rarity: r.rarity, active: !!r.active, sortOrder: r.sortOrder, config: r.config || {} });

@Injectable()
@Dependencies(DataSource, WalletService, ProgressionService, ThemesService)
class StoreService {
  constructor(ds, wallet, progression, themes) { Object.assign(this, { ds, wallet, progression, themes }); }

  async item(key, em) {
    const r = await (em || this.ds).getRepository('StoreItem').findOne({ where: { key } });
    if (r) return itemJson(r);
    const t = (await this.themes.all()).find((x) => x.key === key);
    if (t) return this.themeItem(t);
    throw notFound('Store item not found', 'ITEM_NOT_FOUND');
  }
  themeItem(t) {
    return { key: t.key, type: 'TABLE_THEME', name: t.name, description: t.description, price: t.access === 'COIN' ? t.price : 0, minLevel: t.minLevel || 1, rarity: themeRarity(t), active: t.active !== false, sortOrder: 1000, config: { felt: t.felt, rim: t.rim, cardBack: t.cardBack, accent: t.accent, ...(t.image ? { image: t.image } : {}), ...(t.badge ? { badge: t.badge } : {}) }, themeAccess: t.access };
  }
  isThemeOwned(t, level, owned) { return this.themes.isOwned(t, level, owned); }

  async catalog(userId) {
    const w = await this.wallet.get(userId);
    const p = await this.progression.profileTx(this.ds.manager, userId, false);
    const owned = new Set((await this.ds.getRepository('UserCosmetic').find({ where: { userId } })).map((r) => r.itemKey));
    const ownedThemes = new Set((await this.ds.getRepository('UserTheme').find({ where: { userId } })).map((r) => r.themeKey));
    const rows = (await this.ds.getRepository('StoreItem').find({ order: { sortOrder: 'ASC' } })).filter((r) => r.type !== 'TABLE_THEME');
    const selected = {
      CARD_BACK: p.cardBack || DEFAULTS.CARD_BACK, CARD_FACE: p.cardFace || DEFAULTS.CARD_FACE,
      SUIT_COLORS: p.suitColors || DEFAULTS.SUIT_COLORS, TABLE_THEME: p.selectedTheme || 'classic-green',
    };
    const out = [];
    for (const r of rows) {
      const it = itemJson(r);
      const isOwned = owned.has(it.key) || (it.price === 0 && p.level >= it.minLevel);
      if (!it.active && !isOwned) continue;
      out.push(this.decorate(it, { owned: isOwned, level: p.level, balance: w.balance, selected }));
    }
    for (const t of await this.themes.all()) {
      const it = this.themeItem(t);
      const isOwned = this.isThemeOwned(t, p.level, ownedThemes);
      if (!it.active && !isOwned) continue;
      out.push(this.decorate(it, { owned: isOwned, level: p.level, balance: w.balance, selected }));
    }
    return { balance: w.balance, level: p.level, selected, items: out };
  }
  decorate(it, { owned, level, balance, selected }) {
    const locked = level < it.minLevel;
    const purchasable = it.themeAccess ? it.themeAccess === 'COIN' : it.price > 0;
    return {
      ...it, owned, equipped: selected[it.type] === it.key && owned, locked,
      affordable: balance >= it.price, canBuy: !owned && !locked && purchasable && it.active && balance >= it.price,
    };
  }

  async buy(userId, key) {
    const it = await this.item(key);
    if (it.type === 'TABLE_THEME') {
      const r = await this.themes.buy(userId, key);
      return { ...r, type: it.type };
    }
    return this.wallet.run(userId, async (em, ctx) => {
      const fresh = await this.item(key, em);
      const p = await this.progression.profileTx(em, userId);
      const cos = em.getRepository('UserCosmetic');
      if (await cos.findOne({ where: { userId, itemKey: key } })) return { purchased: false, alreadyOwned: true, key, type: fresh.type };
      if (fresh.price === 0 && p.level >= fresh.minLevel) return { purchased: false, alreadyOwned: true, key, type: fresh.type };
      if (!fresh.active) throw badRequest('This item is not for sale', 'ITEM_INACTIVE');
      if (fresh.price === 0) throw forbidden(`Requires level ${fresh.minLevel}`, 'LEVEL_TOO_LOW');
      if (p.level < fresh.minLevel) throw forbidden(`Requires level ${fresh.minLevel}`, 'LEVEL_TOO_LOW');
      const r = await this.wallet.applyTx(em, ctx, userId, -fresh.price, 'STORE_PURCHASE', key, `Store: ${fresh.name}`);
      await cos.save({ userId, itemKey: key, purchasedAt: new Date() });
      return { purchased: r.applied, alreadyOwned: !r.applied, key, type: fresh.type, balance: r.balance };
    });
  }

  async equip(userId, key) {
    const it = await this.item(key);
    if (it.type === 'TABLE_THEME') {
      const r = await this.themes.select(userId, key);
      return { equipped: key, type: it.type, ...r };
    }
    return this.wallet.run(userId, async (em) => {
      const p = await this.progression.profileTx(em, userId);
      const own = !!(await em.getRepository('UserCosmetic').findOne({ where: { userId, itemKey: key } })) || (it.price === 0 && p.level >= it.minLevel);
      if (!own) throw forbidden('You do not own this item', 'ITEM_NOT_OWNED');
      await em.getRepository('UserProfile').update({ id: p.id }, { [PROFILE_FIELD[it.type]]: key });
      return { equipped: key, type: it.type };
    });
  }

  /** Real purchase totals from the coin ledger: per item key { purchases, coins } plus overall totals. */
  async adminStats() {
    const rows = await this.ds.getRepository('CoinTransaction').createQueryBuilder('c')
      .select('c.refId', 'key').addSelect('COUNT(*)', 'purchases').addSelect('COALESCE(SUM(-c.amount), 0)', 'coins')
      .where('c.type IN (:...types)', { types: ['STORE_PURCHASE', 'THEME_PURCHASE'] }).groupBy('c.refId').getRawMany();
    const items = {};
    let purchases = 0; let coins = 0;
    for (const r of rows) {
      items[r.key] = { purchases: Number(r.purchases), coins: Number(r.coins) };
      purchases += Number(r.purchases); coins += Number(r.coins);
    }
    return { purchases, coins, items };
  }

  async adminList() {
    const rows = await this.ds.getRepository('StoreItem').find({ order: { sortOrder: 'ASC' } });
    return rows.map(itemJson);
  }
  async adminUpdate(key, body) {
    const repo = this.ds.getRepository('StoreItem');
    const row = await repo.findOne({ where: { key } });
    if (!row) throw notFound('Store item not found', 'ITEM_NOT_FOUND');
    const before = itemJson(row);
    for (const f of ['name', 'description', 'price', 'minLevel', 'rarity', 'active']) if (body[f] !== undefined) row[f] = body[f];
    await repo.save(row);
    return { before, after: itemJson(row) };
  }
}

@ApiTags('store')
@ApiBearerAuth()
@Controller()
@Dependencies(StoreService)
class StoreController {
  constructor(store) { this.store = store; }
  @Get('store') @Secured({ type: 'user' }) @Bind(Req())
  list(req) { return this.store.catalog(req.auth.sub); }
  @Post('store/:key/buy') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req(), Param('key'))
  buy(req, key) { return this.store.buy(req.auth.sub, key); }
  @Post('store/:key/equip') @HttpCode(200) @Secured({ type: 'user' }) @Bind(Req(), Param('key'))
  equip(req, key) { return this.store.equip(req.auth.sub, key); }
}

const perm = (...perms) => Secured({ type: 'admin', perms });

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
@Dependencies(StoreService, AuditService)
class StoreAdminController {
  constructor(store, audit) { Object.assign(this, { store, audit }); }
  @Get('store/items') @perm('settings.view')
  list() { return this.store.adminList(); }
  @Get('store/stats') @perm('settings.view')
  stats() { return this.store.adminStats(); }
  @Put('store/items/:key') @perm('settings.edit')
  @Bind(Req(), Param('key'), Body(v({
    name: { type: 'string', min: 2, max: 60, required: false }, description: { type: 'string', min: 0, max: 255, required: false },
    price: { type: 'int', min: 0, max: 10000000, required: false }, minLevel: { type: 'int', min: 1, max: 1000, required: false },
    rarity: { type: 'string', min: 1, max: 12, required: false, enum: RARITIES }, active: { type: 'boolean', required: false },
  })))
  async update(req, key, body) {
    const { before, after } = await this.store.adminUpdate(key, body);
    await this.audit.admin(req, 'store.update', 'store_item', key, before, after);
    return after;
  }
}

async function seedStore(ds) {
  const repo = ds.getRepository('StoreItem');
  for (const it of STORE_ITEMS) if (!(await repo.findOne({ where: { key: it.key } }))) await repo.save(it);
  return { storeItems: STORE_ITEMS.length };
}

@Module({
  imports: [RewardsModule],
  controllers: [StoreController, StoreAdminController],
  providers: [StoreService],
  exports: [StoreService],
})
class StoreModule {}

module.exports = { StoreModule, StoreService, seedStore, STORE_ITEMS };
