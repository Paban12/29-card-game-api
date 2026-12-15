'use strict';
const bcrypt = require('bcryptjs');
const { DEFAULT_RULE_PROFILE } = require('../game-engine');
const { PERMISSIONS } = require('../modules/permissions');
const { defaultSettings } = require('../modules/settings');
const { seedRewards } = require('../modules/rewards');
const { seedStore } = require('../modules/store');

const ALL = PERMISSIONS.map((p) => p[0]);
/** Staff levels: ADMIN (everything but editing roles), MODERATOR, SUPPORT. SUPER_ADMIN is the owner account. */
const ROLES = {
  SUPER_ADMIN: { name: 'Super Admin', description: 'Owner account, full access', perms: ALL },
  ADMIN: { name: 'Admin', description: 'Full operations access including staff, settings and money', perms: ALL.filter((k) => k !== 'roles.manage') },
  MODERATOR: {
    name: 'Moderator', description: 'Moderates players, rooms and live games',
    perms: ['dashboard.view', 'users.view', 'users.edit', 'users.block', 'rooms.view', 'rooms.manage', 'games.view', 'games.manage', 'reports.view', 'audit.view', 'broadcast.view'],
  },
  SUPPORT: {
    name: 'Support', description: 'Read-only help desk: players, wallets and history, no money or settings',
    perms: ['dashboard.view', 'users.view', 'rooms.view', 'games.view', 'reports.view'],
  },
};

const DEMO_USERS = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'];
const { ROBOT_AVATARS } = require('../modules/robot/avatars');
const ROBOTS = [
  ['Bot Arjun', 'EASY'], ['Bot Meera', 'MEDIUM'], ['Bot Ravi', 'MEDIUM'], ['Bot Sana', 'HARD'], ['Bot Dev', 'HARD'], ['Bot Isha', 'EXPERT'],
];

async function upsert(repo, where, values) {
  let row = await repo.findOne({ where });
  if (!row) row = await repo.save({ ...where, ...values });
  return row;
}

/** Idempotent seed: roles, permissions, super admin, demo users, default rule profile, settings, robot profiles. */
/** Insert missing permissions, roles and role-permission links (never removes what an admin changed). ds may be a DataSource or EntityManager. */
async function seedRoles(ds) {
  const perms = {};
  for (const [key, description] of PERMISSIONS) perms[key] = await upsert(ds.getRepository('Permission'), { key }, { description });
  const roles = {};
  for (const [key, def] of Object.entries(ROLES)) {
    roles[key] = await upsert(ds.getRepository('Role'), { key }, { name: def.name, description: def.description, isSystem: true });
    for (const pk of def.perms) await upsert(ds.getRepository('RolePermission'), { roleId: roles[key].id, permissionId: perms[pk].id }, {});
  }
  return roles;
}

async function runSeed(ds, { quiet = false, minimal = false } = {}) {
  const log = (m) => { if (!quiet) console.log(m); };
  const roles = await seedRoles(ds);
  // No default admin. Created only when both env vars are set.
  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  const adminPw = process.env.SEED_ADMIN_PASSWORD;
  let admin = null;
  if (adminEmail && adminPw) {
    admin = await upsert(ds.getRepository('Admin'), { email: adminEmail }, { name: 'Super Admin', passwordHash: await bcrypt.hash(adminPw, 10), status: 'ACTIVE', roleId: roles.SUPER_ADMIN.id });
    log(`admin: ${admin.email}`);
  } else {
    log('admin: skipped (set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to create one)');
  }

  const rules = ds.getRepository('GameRuleProfile');
  const std = await upsert(rules, { name: 'Standard 29' }, { isDefault: true, config: JSON.parse(JSON.stringify(DEFAULT_RULE_PROFILE)) });
  // upgrade a stored default profile that predates the 6-round rules
  if (!std.config || (std.config.profileVersion || 0) < DEFAULT_RULE_PROFILE.profileVersion) {
    await rules.update({ id: std.id }, { config: JSON.parse(JSON.stringify(DEFAULT_RULE_PROFILE)), isDefault: true });
  }
  const settings = ds.getRepository('AppSettings');
  for (const [key, value] of Object.entries(defaultSettings())) await upsert(settings, { key }, { value });
  if (minimal) { await seedRewards(ds); await seedStore(ds); return { admin: admin && admin.email }; }

  for (const [idx, [name, difficulty]] of ROBOTS.entries()) await upsert(ds.getRepository('RobotProfile'), { name }, { difficulty, enabled: true, avatar: ROBOT_AVATARS[idx % ROBOT_AVATARS.length] });
  const demoPw = await bcrypt.hash('Demo@12345', 10);
  for (const name of DEMO_USERS) {
    const user = await upsert(ds.getRepository('User'), { username: name }, { email: `${name}@29cards.local`, passwordHash: demoPw, status: 'ACTIVE', emailVerified: true });
    await upsert(ds.getRepository('UserProfile'), { userId: user.id }, { displayName: name[0].toUpperCase() + name.slice(1), avatar: `avatar-${(DEMO_USERS.indexOf(name) % 6) + 1}` });
  }
  log(`demo users: ${DEMO_USERS.join(', ')} (password Demo@12345)`);
  const rw = await seedRewards(ds);
  await seedStore(ds);
  log(`rewards: ${rw.achievements} achievements, ${rw.walletsCreated} wallets created`);
  return { admin: admin && admin.email, demoUsers: DEMO_USERS };
}

module.exports = { runSeed, seedRoles, ROLES, DEMO_USERS };


