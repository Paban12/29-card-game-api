// Removes an admin row from Postgres. Usage: node scripts/delete-admin.js admin@29cards.local
require('dotenv').config();
const { Client } = require('pg');
const email = process.argv[2];
if (!email) { console.error('usage: node scripts/delete-admin.js <email>'); process.exit(1); }
const c = new Client({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER || 'postgres', password: process.env.DB_PASS, database: process.env.DB_NAME });
c.connect()
  .then(() => c.query('delete from admins where email=$1', [email]))
  .then((r) => { console.log('deleted', r.rowCount); return c.end(); })
  .catch((e) => { console.error('ERR', e.message); process.exit(1); });
