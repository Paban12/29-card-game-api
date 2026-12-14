// Creates the Postgres database named in backend/.env if it does not exist.
require('dotenv').config();
const { Client } = require('pg');

(async () => {
  const name = process.env.DB_NAME || 'cards29_db';
  const c = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASS,
    database: 'postgres',
  });
  await c.connect();
  const r = await c.query('select 1 from pg_database where datname=$1', [name]);
  if (!r.rowCount) {
    await c.query('create database "' + name.replace(/"/g, '') + '"');
    console.log('created', name);
  } else {
    console.log('exists', name);
  }
  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
