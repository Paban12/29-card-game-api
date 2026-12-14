// Sets the stored robot thinking delay to 1000..5000 ms in Postgres (settings + robot profiles).
// Usage: node scripts/set-robot-delay.js
require('dotenv').config();
const { Client } = require('pg');

(async () => {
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
  if (settings) {
    const r = await c.query(`select key, value from "${settings}" where key='robots.config'`);
    if (r.rowCount) {
      const v = typeof r.rows[0].value === 'string' ? JSON.parse(r.rows[0].value) : r.rows[0].value;
      v.thinkMinMs = 1000; v.thinkMaxMs = 5000;
      await c.query(`update "${settings}" set value=$1 where key='robots.config'`, [JSON.stringify(v)]);
      console.log('robots.config ->', v.thinkMinMs, v.thinkMaxMs);
    }
  }
  if (tables.includes('robot_profiles')) {
    const u = await c.query('update robot_profiles set "thinkMinMs"=1000, "thinkMaxMs"=5000');
    console.log('robot_profiles updated', u.rowCount);
  }
  await c.end();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
