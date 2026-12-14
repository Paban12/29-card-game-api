'use strict';
const fs = require('fs');
const path = require('path');
const { env } = require('./env');
const { ALL_ENTITIES } = require('../entities');

function hasBetterSqlite() {
  try {
    const Db = require('better-sqlite3');
    new Db(':memory:').close();
    return true;
  } catch (e) {
    return false;
  }
}

/** Build TypeORM DataSource options for postgres or sqlite (better-sqlite3, falling back to sql.js). */
function buildDbOptions(overrides = {}) {
  const c = env();
  const base = { entities: ALL_ENTITIES, logging: false };
  if (c.dbType === 'postgres') {
    const pg = c.databaseUrl
      ? { url: c.databaseUrl }
      : { host: c.dbHost, port: c.dbPort, username: c.dbUser, password: c.dbPass, database: c.dbName };
    return {
      ...base,
      type: 'postgres',
      ...pg,
      synchronize: c.synchronize,
      migrations: [path.join(__dirname, '..', 'database', 'migrations', '*.js')],
      migrationsRun: !c.synchronize,
      ...overrides,
    };
  }
  const memory = c.sqliteFile === ':memory:' || process.env.SQLITE_FILE === ':memory:';
  if (!memory) fs.mkdirSync(path.dirname(c.sqliteFile), { recursive: true });
  if (hasBetterSqlite()) {
    return { ...base, type: 'better-sqlite3', database: memory ? ':memory:' : c.sqliteFile, synchronize: true, ...overrides };
  }
  // Pure-JS/WASM fallback when the native better-sqlite3 binary is not available (e.g. no build tools).
  const sqljs = { ...base, type: 'sqljs', synchronize: true, ...overrides };
  if (!memory) Object.assign(sqljs, { location: c.sqliteFile, autoSave: true });
  return sqljs;
}

module.exports = { buildDbOptions };
