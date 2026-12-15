'use strict';
/**
 * All TypeORM entities as plain-JS EntitySchemas (no decorators needed).
 * Column types adapt to Postgres (uuid/timestamptz/jsonb) or SQLite (varchar/datetime/simple-json).
 */
const { EntitySchema } = require('typeorm');

function isPg() {
  const t = (process.env.DB_TYPE || (process.env.DATABASE_URL || process.env.DB_HOST ? 'postgres' : 'sqlite')).toLowerCase();
  return t === 'postgres';
}
const PG = isPg();
const T = {
  id: PG ? 'uuid' : 'varchar',
  ts: PG ? 'timestamptz' : 'datetime',
  json: PG ? 'jsonb' : 'simple-json',
};

const s = (length = 255, extra = {}) => ({ type: 'varchar', length, ...extra });
const i = (extra = {}) => ({ type: 'int', default: 0, ...extra });
const b = (def = false, extra = {}) => ({ type: 'boolean', default: def, ...extra });
const j = (extra = {}) => ({ type: T.json, nullable: true, ...extra });
const d = (extra = {}) => ({ type: T.ts, nullable: true, ...extra });
const t = (extra = {}) => ({ type: 'text', nullable: true, ...extra });

/**
 * entity(name, table, columns, { fks, indices, uniques, noUpdated })
 * fks: { column: [TargetEntityName, { nullable, onDelete }] } -> uuid FK column + relation (real DB constraint)
 */
function entity(name, table, columns, opts = {}) {
  const cols = {
    id: { type: T.id, primary: true, generated: 'uuid' },
    ...columns,
    createdAt: { type: T.ts, createDate: true },
  };
  if (!opts.noUpdated) cols.updatedAt = { type: T.ts, updateDate: true };
  const relations = {};
  for (const [col, [target, o = {}]] of Object.entries(opts.fks || {})) {
    cols[col] = { type: T.id, nullable: !!o.nullable };
    relations[col.replace(/Id$/, '')] = {
      type: 'many-to-one',
      target,
      joinColumn: { name: col },
      nullable: !!o.nullable,
      onDelete: o.onDelete || (o.nullable ? 'SET NULL' : 'CASCADE'),
    };
  }
  const indices = (opts.indices || []).map((columnsList) => ({ columns: columnsList }));
  const uniques = (opts.uniques || []).map((columnsList) => ({ columns: columnsList }));
  return new EntitySchema({ name, tableName: table, columns: cols, relations, indices, uniques });
}

const E = {};
const add = (e) => { E[e.options.name] = e; return e; };

add(entity('User', 'users', {
  username: s(40, { unique: true }),
  email: s(160, { unique: true }),
  mobile: s(24, { unique: true, nullable: true }),
  passwordHash: s(100),
  status: s(16, { default: 'ACTIVE' }), // ACTIVE | INACTIVE | BLOCKED
  emailVerified: b(false),
  onlineStatus: s(12, { default: 'OFFLINE' }),
  lastLoginAt: d(),
  lastSeenAt: d(),
  blockedReason: s(255, { nullable: true }),
}, { indices: [['status'], ['createdAt']] }));

add(entity('UserProfile', 'user_profiles', {
  displayName: s(60, { nullable: true }),
  avatar: s(255, { nullable: true }),
  country: s(60, { nullable: true }),
  level: i({ default: 1 }),
  xp: i(),
  gamesPlayed: i(),
  gamesWon: i(),
  gamesLost: i(),
  totalPoints: i(),
  winStreak: i(),
  bestStreak: i(),
  selectedTheme: s(40, { default: 'classic-green' }),
  cardBack: s(40, { default: 'royal-red' }),
  cardFace: s(40, { default: 'classic' }),
  suitColors: s(40, { default: 'classic-2' }),
  lastPlayDay: s(10, { nullable: true }),
  playStreakDays: i(),
}, { fks: { userId: ['User'] }, uniques: [['userId']] }));

add(entity('UserDevice', 'user_devices', {
  deviceId: s(120),
  platform: s(40, { nullable: true }),
  userAgent: s(255, { nullable: true }),
  pushToken: s(255, { nullable: true }),
  ip: s(60, { nullable: true }),
  lastSeenAt: d(),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'deviceId']] }));

add(entity('Role', 'roles', {
  key: s(40, { unique: true }),
  name: s(80),
  description: s(255, { nullable: true }),
  isSystem: b(false),
}));

add(entity('Permission', 'permissions', {
  key: s(60, { unique: true }),
  description: s(255, { nullable: true }),
}));

add(entity('RolePermission', 'role_permissions', {}, {
  fks: { roleId: ['Role'], permissionId: ['Permission'] }, uniques: [['roleId', 'permissionId']], noUpdated: true,
}));

add(entity('Admin', 'admins', {
  email: s(160, { unique: true }),
  name: s(80),
  passwordHash: s(100),
  status: s(16, { default: 'ACTIVE' }),
  lastLoginAt: d(),
}, { fks: { roleId: ['Role', { onDelete: 'RESTRICT' }] } }));

add(entity('UserSession', 'user_sessions', {
  subjectType: s(8, { default: 'user' }), // user | admin
  subjectId: { type: T.id },
  refreshTokenHash: s(100, { unique: true }),
  familyId: s(64),
  expiresAt: { type: T.ts },
  revokedAt: d(),
  replacedByHash: s(100, { nullable: true }),
  ip: s(60, { nullable: true }),
  userAgent: s(255, { nullable: true }),
}, { indices: [['subjectId'], ['familyId']] }));

add(entity('GameRuleProfile', 'game_rule_profiles', {
  name: s(80, { unique: true }),
  isDefault: b(false),
  config: j(),
}));

add(entity('GameRoom', 'game_rooms', {
  code: s(10, { unique: true }),
  name: s(80),
  isPrivate: b(false),
  robotsAllowed: b(true),
  mode: s(10, { default: 'NORMAL' }), // NORMAL | QUICK
  status: s(12, { default: 'WAITING' }), // WAITING|STARTING|PLAYING|COMPLETED|CANCELLED
  waitingDeadline: d(),
  gameId: { type: T.id, nullable: true },
  maxPlayers: i({ default: 4 }),
  settings: j(),
}, { fks: { hostId: ['User', { nullable: true }] }, indices: [['status'], ['isPrivate']] }));

add(entity('RoomPlayer', 'room_players', {
  seat: i(),
  isRobot: b(false),
  robotDifficulty: s(10, { nullable: true }),
  robotName: s(60, { nullable: true }),
  robotAvatar: s(255, { nullable: true }),
  ready: b(false),
  connected: b(true),
  status: s(10, { default: 'ACTIVE' }),
  joinedAt: d(),
}, { fks: { roomId: ['GameRoom'], userId: ['User', { nullable: true }] }, uniques: [['roomId', 'seat']], indices: [['userId']] }));

add(entity('Game', 'games', {
  status: s(12, { default: 'PLAYING' }), // PLAYING|COMPLETED|CANCELLED
  phase: s(40),
  snapshot: j(),
  matchScore: j(),
  actionIds: j(),
  dealerSeat: i(),
  roundNumber: i({ default: 1 }),
  version: i(),
  startedAt: d(),
  endedAt: d(),
  turnDeadline: d(),
  variant: s(16, { default: 'STANDARD' }), // STANDARD | SEVENTH_CARD | JOKER
  seventhCardEnabled: b(false),
  jokerEnabled: b(false),
  jokerCount: i({ default: 1 }),
  jokerPoints: i(),
  jokerPriority: s(16, { nullable: true }),
  matchStatus: s(12, { default: 'IN_PROGRESS' }), // IN_PROGRESS | COMPLETED
  winnerTeam: s(1, { nullable: true }), // 'A' | 'B' (TEAM_A / TEAM_B)
  redBlack: j(), // { A: { red, black }, B: { red, black } } game points won / lost per team
  gameRulesConfig: j(), // profile snapshot taken when the match starts; later admin edits never touch it
}, { fks: { roomId: ['GameRoom', { nullable: true }], ruleProfileId: ['GameRuleProfile', { nullable: true }] }, indices: [['status'], ['roomId']] }));

add(entity('GamePlayer', 'game_players', {
  seat: i(),
  team: s(1),
  username: s(60),
  avatar: s(255, { nullable: true }),
  isRobot: b(false),
  robotDifficulty: s(10, { nullable: true }),
  disconnectedAt: d(),
}, { fks: { gameId: ['Game'], userId: ['User', { nullable: true }] }, uniques: [['gameId', 'seat']], indices: [['userId']] }));

add(entity('GameTeam', 'game_teams', {
  team: s(1),
  score: i(),
  tricksWon: i(),
  isWinner: b(false),
}, { fks: { gameId: ['Game'] }, uniques: [['gameId', 'team']] }));

add(entity('GameRound', 'game_rounds', {
  roundNumber: i({ default: 1 }),
  dealerSeat: i(),
  status: s(12, { default: 'PLAYING' }),
  contractAmount: { type: 'int', nullable: true },
  contractTeam: s(1, { nullable: true }),
  contractSeat: { type: 'int', nullable: true },
  trumpSuit: s(1, { nullable: true }),
  trumpSelectionMode: s(12, { nullable: true }), // SUIT | SEVENTH_CARD
  seventhCardEnabled: b(false),
  selectedSeventhCard: j(), // { card, suit, status: HIDDEN|REVEALED, seat } (server side only while HIDDEN)
  jokerEnabled: b(false),
  jokerCount: i({ default: 1 }),
  pairInfo: j(), // trump K+Q pair { hasTrumpPair, pairOwnerTeam, trumpSuit, originalBid, pairAdjustment, adjustedBid, declaredBySeat }
  selectedJoker: j(), // { slot, hit, joker, swappedCard } (joker/swappedCard never sent to other players)
  jokerPoints: i(),
  jokerPriority: s(16, { nullable: true }),
  multiplier: i({ default: 1 }),
  success: { type: 'boolean', nullable: true },
  gamePointsDelta: j(),
  startedAt: d(),
  endedAt: d(),
}, { fks: { gameId: ['Game'] }, uniques: [['gameId', 'roundNumber']] }));

add(entity('GameCard', 'game_cards', {
  seat: i(),
  card: s(4),
  dealStage: s(8, { default: 'FIRST' }),
}, { fks: { gameId: ['Game'], roundId: ['GameRound'] }, uniques: [['roundId', 'card']], noUpdated: true }));

add(entity('Trick', 'tricks', {
  trickNumber: i(),
  leadSeat: i(),
  winnerSeat: { type: 'int', nullable: true },
  points: i(),
  completedAt: d(),
}, { fks: { gameId: ['Game'], roundId: ['GameRound'] }, uniques: [['roundId', 'trickNumber']] }));

add(entity('CardPlay', 'card_plays', {
  seat: i(),
  card: s(4),
  playOrder: i(),
  actionId: s(64, { nullable: true }),
  isRobot: b(false),
}, { fks: { gameId: ['Game'], roundId: ['GameRound'], trickId: ['Trick', { nullable: true }] }, uniques: [['roundId', 'card']], indices: [['gameId']], noUpdated: true }));

add(entity('BidHistory', 'bid_history', {
  seat: i(),
  action: s(8), // bid | pass
  amount: { type: 'int', nullable: true },
  seq: i(),
  actionId: s(64, { nullable: true }),
  isRobot: b(false),
}, { fks: { gameId: ['Game'], roundId: ['GameRound'] }, indices: [['gameId']], noUpdated: true }));

add(entity('TrumpSelection', 'trump_selections', {
  seat: i(),
  suit: s(1),
  revealed: b(false),
  revealedAt: d(),
  revealedBySeat: { type: 'int', nullable: true },
}, { fks: { gameId: ['Game'], roundId: ['GameRound'] }, uniques: [['roundId']] }));

add(entity('GameScore', 'game_scores', {
  team: s(1),
  points: i(),
  tricks: i(),
  lastTrickBonus: i(),
  contractMade: { type: 'boolean', nullable: true },
  roundNumber: i({ default: 1 }),
  multiplier: i({ default: 1 }),
  gamePointsDelta: i(),
  matchScoreAfter: i(),
}, { fks: { gameId: ['Game'], roundId: ['GameRound'] }, uniques: [['roundId', 'team']], noUpdated: true }));

add(entity('GameResult', 'game_results', {
  winnerTeam: s(1, { nullable: true }),
  scoreA: i(),
  scoreB: i(),
  rounds: i(),
  details: j(),
  endedAt: d(),
}, { fks: { gameId: ['Game'] }, uniques: [['gameId']], noUpdated: true }));

add(entity('GameHistory', 'game_history', {
  seq: i(),
  type: s(40),
  data: j(),
}, { fks: { gameId: ['Game'] }, indices: [['gameId', 'seq']], noUpdated: true }));

add(entity('RobotProfile', 'robot_profiles', {
  name: s(60, { unique: true }),
  difficulty: s(10, { default: 'MEDIUM' }),
  avatar: s(255, { nullable: true }),
  thinkMinMs: i({ default: 1000 }),
  thinkMaxMs: i({ default: 5000 }),
  enabled: b(true),
}));

add(entity('RobotActivityLog', 'robot_activity_logs', {
  seat: i(),
  robotName: s(60, { nullable: true }),
  difficulty: s(10, { nullable: true }),
  actionType: s(20),
  payload: j(),
  delayMs: i(),
  success: b(true),
  error: s(255, { nullable: true }),
}, { fks: { gameId: ['Game', { nullable: true }], roomId: ['GameRoom', { nullable: true }] }, indices: [['gameId'], ['createdAt']], noUpdated: true }));

add(entity('ChatMessage', 'chat_messages', {
  text: s(500),
  flagged: b(false),
  username: s(60, { nullable: true }),
}, { fks: { roomId: ['GameRoom', { nullable: true }], gameId: ['Game', { nullable: true }], userId: ['User', { nullable: true }] }, indices: [['roomId'], ['gameId']], noUpdated: true }));

add(entity('Notification', 'notifications', {
  type: s(30),
  title: s(120),
  body: s(500, { nullable: true }),
  data: j(),
  readAt: d(),
  broadcastId: s(64, { nullable: true }), // set for admin broadcasts so a broadcast can be recalled
}, { fks: { userId: ['User'] }, indices: [['userId', 'readAt'], ['broadcastId']], noUpdated: true }));

add(entity('Broadcast', 'broadcasts', {
  title: s(120),
  body: s(500, { nullable: true }),
  kind: s(12, { default: 'INFO' }), // INFO | PROMO | MAINTENANCE | REWARD
  coinReward: i(), // coins each recipient can claim once (0 = none)
  audience: j(), // the audience definition that was used (for resend / history)
  recipients: i(),
  claimed: i(),
  status: s(10, { default: 'SENT' }),
  sourceId: s(64, { nullable: true }), // set when this is a resend of another broadcast
}, { fks: { adminId: ['Admin', { nullable: true }] }, indices: [['createdAt']] }));

add(entity('UserActivityLog', 'user_activity_logs', {
  action: s(60),
  ip: s(60, { nullable: true }),
  meta: j(),
}, { fks: { userId: ['User', { nullable: true }] }, indices: [['userId'], ['action']], noUpdated: true }));

add(entity('AdminActivityLog', 'admin_activity_logs', {
  action: s(80),
  entityType: s(40, { nullable: true }),
  entityId: s(64, { nullable: true }),
  before: j(),
  after: j(),
  ip: s(60, { nullable: true }),
}, { fks: { adminId: ['Admin', { nullable: true }] }, indices: [['adminId'], ['createdAt']], noUpdated: true }));

add(entity('GameAuditLog', 'game_audit_logs', {
  actionId: s(64, { nullable: true }),
  seat: { type: 'int', nullable: true },
  action: s(30),
  accepted: b(true),
  reason: s(255, { nullable: true }),
  actor: s(10, { default: 'human' }),
  meta: j(),
}, { fks: { gameId: ['Game'], userId: ['User', { nullable: true }] }, indices: [['gameId'], ['actionId']], noUpdated: true }));

add(entity('AppSettings', 'app_settings', {
  key: s(80, { unique: true }),
  value: j(),
}));

add(entity('Friendship', 'friendships', {
  status: s(10, { default: 'ACCEPTED' }),
}, { fks: { userId: ['User'], friendId: ['User'] }, uniques: [['userId', 'friendId']] }));

add(entity('UserWallet', 'user_wallets', {
  balance: i(),
  totalEarned: i(),
  totalSpent: i(),
  lastClaimDay: s(10, { nullable: true }),
  claimStreak: i(),
}, { fks: { userId: ['User'] }, uniques: [['userId']] }));

add(entity('CoinTransaction', 'coin_transactions', {
  amount: i(),
  type: s(20), // DAILY_CLAIM|ACHIEVEMENT|GAME_WIN|GAME_ENTRY|THEME_PURCHASE|STORE_PURCHASE|ADMIN_ADJUST|SIGNUP_BONUS|LEVEL_UP
  refId: s(120),
  balanceAfter: i(),
  note: s(255, { nullable: true }),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'type', 'refId']], indices: [['userId', 'createdAt']], noUpdated: true }));

add(entity('Achievement', 'achievements', {
  key: s(60, { unique: true }),
  title: s(80),
  description: s(255),
  icon: s(40),
  category: s(20),
  target: i({ default: 1 }),
  rewardCoins: i(),
  rewardXp: i(),
  active: b(true),
  sortOrder: i(),
}));

add(entity('UserAchievement', 'user_achievements', {
  achievementKey: s(60),
  progress: i(),
  completedAt: d(),
  claimedAt: d(),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'achievementKey']] }));

add(entity('MissionTemplate', 'mission_templates', {
  key: s(40, { unique: true }),
  title: s(80),
  description: s(255),
  icon: s(20, { default: 'target' }),
  metric: s(24), // GAMES_PLAYED|GAMES_WON|ROUNDS_WON|JACK_TRICKS|BID_20
  target: i({ default: 1 }),
  rewardCoins: i(),
  xpReward: i(),
  difficulty: s(10, { default: 'EASY' }), // EASY | MEDIUM | HARD
  startDate: s(10, { nullable: true }), // inclusive YYYY-MM-DD in the rewards timezone
  endDate: s(10, { nullable: true }),
  active: b(true),
  sortOrder: i(),
}));

add(entity('UserMission', 'user_missions', {
  templateKey: s(40),
  day: s(10),
  progress: i(),
  target: i({ default: 1 }),
  rewardCoins: i(),
  xpReward: i(),
  claimedAt: d(),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'day', 'templateKey']], indices: [['userId', 'day']] }));

add(entity('SpinReward', 'spin_rewards', {
  key: s(30, { unique: true }),
  kind: s(8), // COINS|XP
  amount: i(),
  weight: i({ default: 1 }),
  active: b(true),
  sortOrder: i(),
}));

add(entity('UserSpin', 'user_spins', {
  day: s(10),
  rewardKey: s(30),
  kind: s(8),
  amount: i(),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'day']], noUpdated: true }));

add(entity('UserTheme', 'user_themes', {
  themeKey: s(40),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'themeKey']], noUpdated: true }));

add(entity('StoreItem', 'store_items', {
  key: s(40, { unique: true }),
  type: s(16), // CARD_BACK|CARD_FACE|SUIT_COLORS
  name: s(60),
  description: s(255, { nullable: true }),
  price: i(),
  minLevel: i({ default: 1 }),
  rarity: s(12, { default: 'COMMON' }),
  active: b(true),
  sortOrder: i(),
  config: j(),
}));

add(entity('UserCosmetic', 'user_cosmetics', {
  itemKey: s(40),
  purchasedAt: d(),
}, { fks: { userId: ['User'] }, uniques: [['userId', 'itemKey']], noUpdated: true }));

module.exports = { ...E, ALL_ENTITIES: Object.values(E), T };


