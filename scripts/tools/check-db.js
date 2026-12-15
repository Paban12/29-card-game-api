'use strict';
// Read-only sanity check of roles, admins and migrations on the configured database.
require('reflect-metadata');
require('dotenv').config();
const { DataSource } = require('typeorm');
const { buildDbOptions } = require('../../dist/config/database');

(async () => {
  const ds = new DataSource(buildDbOptions({ synchronize: false, migrationsRun: false }));
  await ds.initialize();
  console.log(await ds.query('select name from migrations order by id desc limit 2'));
  console.log(await ds.query('select r.key, count(*) as perms from roles r join role_permissions rp on rp."roleId" = r.id group by r.key'));
  console.log(await ds.query('select a.email, r.key from admins a join roles r on r.id = a."roleId"'));
  console.log(await ds.query('select count(*) from broadcasts'));
  await ds.destroy();
})();
