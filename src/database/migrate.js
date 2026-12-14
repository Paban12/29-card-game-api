'use strict';
require('reflect-metadata');
const { DataSource } = require('typeorm');
const { buildDbOptions } = require('../config/database');

async function main() {
  const cmd = process.argv[2] || 'run';
  const ds = new DataSource(buildDbOptions({ synchronize: false, migrationsRun: false }));
  if (ds.options.type !== 'postgres') {
    console.log('Migrations are for PostgreSQL; SQLite uses synchronize.');
    return;
  }
  await ds.initialize();
  if (cmd === 'revert') await ds.undoLastMigration();
  else await ds.runMigrations();
  console.log(`migration ${cmd} done`);
  await ds.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
