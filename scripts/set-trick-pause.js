// Sets the stored trick-win pause (cards stay 5 s, then the points message 2 s).
// Usage: node scripts/set-trick-pause.js [ms]   (default 7000)
require('dotenv').config();
const { Client } = require('pg');

(async () => {
  const ms = Number(process.argv[2] || 7000);
  const c = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
  });
  await c.connect();
  const tables = (await c.query("select table_name from information_schema.tables where table_schema='public'")).rows.map((r) => r.table_name);
  const settings = tables.find((t) => /app_?settings/i.test(t));
  const r = settings ? await c.query(`select value from "${settings}" where key='game.settings'`) : { rowCount: 0 };
  if (r.rowCount) {
    const v = typeof r.rows[0].value === 'string' ? JSON.parse(r.rows[0].value) : r.rows[0].value;
    v.trickPauseMs = ms;
    await c.query(`update "${settings}" set value=$1 where key='game.settings'`, [JSON.stringify(v)]);
    console.log('game.settings.trickPauseMs ->', ms);
  } else console.log('no stored game.settings row; default applies');
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
