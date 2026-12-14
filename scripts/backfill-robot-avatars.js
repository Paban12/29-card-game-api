// Gives every robot profile without an avatar one from the catalog (robot-1..robot-12).
// Usage: node scripts/backfill-robot-avatars.js
require('dotenv').config();
const { Client } = require('pg');

const AVATARS = Array.from({ length: 12 }, (_, i) => `robot-${i + 1}`);

(async () => {
  const c = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
  });
  await c.connect();
  // Undo the test rename made while checking the API.
  await c.query("update robot_profiles set name='Bot Arjun', avatar=null where name='Bot Arjun X'");
  const rows = (await c.query('select id, name, avatar from robot_profiles order by "createdAt"')).rows;
  const used = new Set(rows.map((r) => r.avatar).filter(Boolean));
  let i = 0;
  for (const r of rows) {
    if (r.avatar) continue;
    let a = AVATARS.find((x) => !used.has(x)) || AVATARS[i++ % AVATARS.length];
    used.add(a);
    await c.query('update robot_profiles set avatar=$1 where id=$2', [a, r.id]);
    console.log(r.name, '->', a);
  }
  await c.end();
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
