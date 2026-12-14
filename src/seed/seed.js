'use strict';
require('reflect-metadata');
const { DataSource } = require('typeorm');
const { buildDbOptions } = require('../config/database');
const { runSeed } = require('./seed-data');

async function main() {
  const opts = buildDbOptions();
  const ds = new DataSource(opts);
  await ds.initialize();
  if (opts.type === 'postgres' && !opts.synchronize) await ds.runMigrations();
  await runSeed(ds);
  if (ds.options.type === 'sqljs' && ds.sqljsManager) await ds.sqljsManager.saveDatabase();
  await ds.destroy();
  console.log('seed complete');
}
main().catch((e) => { console.error(e); process.exit(1); });
