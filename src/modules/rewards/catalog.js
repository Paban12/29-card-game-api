'use strict';
/** Static catalogs (themes, achievements), level curve and configurable reward defaults. */

const COIN_TYPES = ['DAILY_CLAIM', 'ACHIEVEMENT', 'GAME_WIN', 'GAME_ENTRY', 'THEME_PURCHASE', 'STORE_PURCHASE', 'ADMIN_ADJUST', 'SIGNUP_BONUS', 'LEVEL_UP', 'MISSION', 'SPIN'];

/** Defaults for AppSettings key `rewards.settings` (admin editable through PUT /admin/settings). */
const REWARD_DEFAULTS = {
  signupBonus: 500,
  winCoins: 50,
  roundWinCoins: 10,
  timezone: 'Asia/Kolkata',
  dailyRewards: [50, 75, 100, 125, 150, 200, 300],
  levelUpCoinsPerLevel: 50,
  xp: { gamePlayed: 20, gameWon: 30, roundWon: 5, contractMade: 10 },
};

/** Total XP needed to complete level n (i.e. to reach level n+1). */
const xpForLevel = (n) => (n <= 0 ? 0 : (100 * n * (n + 1)) / 2);

function levelFromXp(xp) {
  let level = 1;
  while (xpForLevel(level) <= xp) level += 1;
  return level;
}

function levelInfo(xp, level) {
  const lv = level || levelFromXp(xp);
  const floor = xpForLevel(lv - 1);
  const next = xpForLevel(lv);
  return { level: lv, xp, xpFloor: floor, xpNext: next, xpIntoLevel: xp - floor, xpForNext: next - floor, progress: Math.min(1, (xp - floor) / (next - floor)) };
}

const THEMES = [
  {
    key: 'classic-green', name: 'Classic Green Felt', description: 'The traditional card-room felt with a dark walnut rim.',
    access: 'FREE', price: 0, minLevel: 1,
    felt: { base: '#0f5132', mid: '#0b3d26', edge: '#062417', pattern: 'weave' },
    rim: { color: '#5b3a1e', highlight: '#8a5a2e', style: 'walnut' },
    cardBack: { primary: '#1e3a8a', secondary: '#c9a227', pattern: 'diamonds' },
    accent: '#f5c542',
  },
  {
    key: 'royal-blue', name: 'Royal Blue', description: 'Deep sapphire felt with a brushed silver rim.',
    access: 'COIN', price: 300, minLevel: 1,
    felt: { base: '#1d4ed8', mid: '#1e3a8a', edge: '#0f1f52', pattern: 'weave' },
    rim: { color: '#475569', highlight: '#cbd5e1', style: 'silver' },
    cardBack: { primary: '#0f172a', secondary: '#60a5fa', pattern: 'stripes' },
    accent: '#93c5fd',
  },
  {
    key: 'crimson-velvet', name: 'Crimson Velvet', description: 'Rich red velvet inside a dark mahogany frame.',
    access: 'COIN', price: 500, minLevel: 1,
    felt: { base: '#9f1239', mid: '#7f1230', edge: '#4c0519', pattern: 'velvet' },
    rim: { color: '#3b1d12', highlight: '#7c3f24', style: 'mahogany' },
    cardBack: { primary: '#7f1d1d', secondary: '#fcd34d', pattern: 'crest' },
    accent: '#fb7185',
  },
  {
    key: 'midnight-black', name: 'Midnight Black', description: 'Sleek charcoal table with neon violet trim. Unlocks at level 3.',
    access: 'LEVEL', price: 0, minLevel: 3,
    felt: { base: '#1f2937', mid: '#111827', edge: '#030712', pattern: 'carbon' },
    rim: { color: '#0b0f19', highlight: '#6d28d9', style: 'neon' },
    cardBack: { primary: '#111827', secondary: '#a78bfa', pattern: 'stars' },
    accent: '#a78bfa',
  },
  {
    key: 'ocean-teal', name: 'Ocean Teal', description: 'Calm teal water-silk felt with a driftwood rim.',
    access: 'COIN', price: 800, minLevel: 2,
    felt: { base: '#0f766e', mid: '#115e59', edge: '#042f2e', pattern: 'waves' },
    rim: { color: '#6b5b45', highlight: '#b9a58a', style: 'driftwood' },
    cardBack: { primary: '#0f766e', secondary: '#99f6e4', pattern: 'waves' },
    accent: '#2dd4bf',
  },
  {
    key: 'golden-palace', name: 'Golden Palace', description: 'Ivory-gold brocade felt with a gilded rim for high rollers.',
    access: 'COIN', price: 1500, minLevel: 5,
    felt: { base: '#a16207', mid: '#78350f', edge: '#451a03', pattern: 'brocade' },
    rim: { color: '#b8860b', highlight: '#fde68a', style: 'gold' },
    cardBack: { primary: '#451a03', secondary: '#fde047', pattern: 'crest' },
    accent: '#fde047',
  },
  {
    key: 'emerald-night', name: 'Emerald Night', description: 'Dark emerald felt with brass studs. Unlocks at level 10.',
    access: 'LEVEL', price: 0, minLevel: 10,
    felt: { base: '#047857', mid: '#064e3b', edge: '#022c22', pattern: 'weave' },
    rim: { color: '#1c1917', highlight: '#d6a756', style: 'brass' },
    cardBack: { primary: '#022c22', secondary: '#34d399', pattern: 'dots' },
    accent: '#34d399',
  },
];

const ACHIEVEMENTS = [
  ['first_game', 'First Game', 'Finish your first match.', 'cards', 'MILESTONE', 1, 50, 20],
  ['first_win', 'First Win', 'Win your first match.', 'trophy', 'WINS', 1, 100, 40],
  ['win_10', 'Rising Star', 'Win 10 matches.', 'medal', 'WINS', 10, 200, 80],
  ['win_50', 'Seasoned Player', 'Win 50 matches.', 'medal-gold', 'WINS', 50, 600, 250],
  ['win_100', 'Table Legend', 'Win 100 matches.', 'crown', 'WINS', 100, 1500, 600],
  ['doubled_win', 'Double Trouble', 'Win a round that was doubled.', 'double', 'SKILL', 1, 100, 50],
  ['redoubled_win', 'Nerves of Steel', 'Win a round that was redoubled.', 'redouble', 'SKILL', 1, 250, 100],
  ['bid_28', 'High Roller', 'Make a contract with a bid of 28.', 'gem', 'SKILL', 1, 300, 120],
  ['win_streak_5', 'On Fire', 'Win 5 matches in a row.', 'flame', 'WINS', 5, 400, 150],
  ['play_7_days', 'Regular', 'Play on 7 days in a row.', 'calendar', 'STREAKS', 7, 350, 140],
  ['level_5', 'Level 5', 'Reach level 5.', 'shield', 'LEVELS', 5, 200, 0],
  ['level_10', 'Level 10', 'Reach level 10.', 'shield-gold', 'LEVELS', 10, 600, 0],
  ['four_jacks', 'Jack of All Trades', 'Win a round after playing all four jacks.', 'jacks', 'SKILL', 1, 300, 120],
  ['shutout', 'Clean Sweep', 'Win a match by winning every round.', 'broom', 'SKILL', 1, 500, 200],
  ['daily_7', 'Weekly Devotion', 'Claim your daily reward 7 days in a row.', 'chest', 'STREAKS', 7, 300, 100],
  ['private_room', 'Friends Table', 'Finish a match in a private room with another player.', 'friends', 'SOCIAL', 1, 150, 60],
].map(([key, title, description, icon, category, target, rewardCoins, rewardXp], i) => ({
  key, title, description, icon, category, target, rewardCoins, rewardXp, active: true, sortOrder: i + 1,
}));

module.exports = { COIN_TYPES, REWARD_DEFAULTS, xpForLevel, levelFromXp, levelInfo, THEMES, ACHIEVEMENTS };

