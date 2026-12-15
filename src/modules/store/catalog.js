'use strict';
/** Default cosmetic catalog (seeded into store_items once; admins edit price/rarity/active afterwards). */
const back = (key, name, rarity, price, minLevel, primary, secondary, pattern, description) => ({
  key, type: 'CARD_BACK', name, rarity, price, minLevel, description, config: { primary, secondary, pattern },
});
const face = (key, name, rarity, price, minLevel, style, description) => ({
  key, type: 'CARD_FACE', name, rarity, price, minLevel, description, config: style,
});

const CARD_BACKS = [
  back('royal-red', 'Royal Red', 'COMMON', 0, 1, '#9f1239', '#fcd34d', 'diamonds', 'The default crimson diamond lattice.'),
  back('ocean-blue', 'Ocean Blue', 'COMMON', 150, 1, '#0c4a6e', '#7dd3fc', 'waves', 'Deep sea waves.'),
  back('emerald', 'Emerald', 'COMMON', 150, 1, '#065f46', '#6ee7b7', 'stripes', 'Green stripes with a mint edge.'),
  back('midnight', 'Midnight', 'RARE', 300, 2, '#0f172a', '#a78bfa', 'stars', 'Starry night sky.'),
  back('gold-foil', 'Gold Foil', 'EPIC', 800, 4, '#78350f', '#fde68a', 'crest', 'Polished gold foil crest.'),
  back('mandala', 'Mandala', 'RARE', 400, 3, '#7c2d12', '#fdba74', 'mandala', 'Intricate temple mandala.'),
  back('peacock', 'Peacock', 'EPIC', 700, 5, '#134e4a', '#2dd4bf', 'feathers', 'Iridescent peacock feathers.'),
  back('neon-grid', 'Neon Grid', 'RARE', 450, 3, '#0b0b1e', '#22d3ee', 'grid', 'Synthwave neon grid.'),
  back('rose-lace', 'Rose Lace', 'RARE', 350, 2, '#831843', '#fbcfe8', 'lace', 'Soft rose lace.'),
  back('dragon', 'Dragon', 'LEGENDARY', 1500, 8, '#450a0a', '#f59e0b', 'dragon', 'Coiled golden dragon.'),
  back('violet-dusk', 'Violet Dusk', 'COMMON', 200, 1, '#3b0764', '#e9d5ff', 'diamonds', 'Twilight violet lattice.'),
  // premium designs (epic = purple glow, legendary = gold glow)
  back('royal-dragon', 'Royal Dragon', 'EPIC', 1200, 6, '#3b0a0a', '#f5c542', 'royal-dragon', 'A crimson dragon coiled in a gold frame.'),
  back('neon-samurai', 'Neon Samurai', 'EPIC', 1300, 7, '#12082e', '#f472b6', 'samurai', 'Neon kabuto crest over a night grid.'),
  back('ice-diamond', 'Ice Diamond', 'EPIC', 1400, 8, '#0b2a4a', '#7dd3fc', 'ice-diamond', 'Frozen blue facets with a diamond core.'),
  back('golden-crown', 'Golden Crown', 'LEGENDARY', 3000, 10, '#2a1a02', '#f5c542', 'golden-crown', 'A shining gold crown on black velvet.'),
  back('cosmic-galaxy', 'Cosmic Galaxy', 'LEGENDARY', 3200, 12, '#0a0626', '#a78bfa', 'galaxy', 'A spiral galaxy of gold and violet stars.'),
  back('phoenix-fire', 'Phoenix Fire', 'LEGENDARY', 3500, 14, '#3b0707', '#fbbf24', 'phoenix', 'A golden phoenix rising from flames.'),
];

const CARD_FACES = [
  face('classic', 'Classic', 'COMMON', 0, 1, 'classic', 'Traditional playing card faces.'),
  face('bold-modern', 'Bold Modern', 'COMMON', 200, 1, 'bold', 'Heavy type and strong colour.'),
  face('minimal', 'Minimal', 'COMMON', 200, 1, 'minimal', 'Clean, flat and quiet.'),
  face('royal-gold', 'Royal Gold', 'EPIC', 900, 5, 'royal', 'Cream card with gold ink and ornate border.'),
  face('neon', 'Neon', 'RARE', 500, 3, 'neon', 'Dark card with glowing indices.'),
  face('large-index', 'Large Index', 'COMMON', 0, 1, 'large', 'Oversized corner indices for easy reading.'),
  face('gold-leaf', 'Gold Leaf', 'EPIC', 1500, 7, 'goldleaf', 'Gold-foil frame and indices on warm ivory.'),
  face('jewel-corner', 'Jewel Corner', 'EPIC', 1600, 9, 'jewel', 'Gem-set corners with deep colour indices.'),
  face('imperial-gold', 'Imperial Gold', 'LEGENDARY', 3600, 12, 'imperial', 'Solid gold card with a slow golden shine.'),
  face('royal-diamond', 'Royal Diamond', 'LEGENDARY', 3800, 15, 'diamondroyal', 'Black onyx card, gold ink and a gold sweep.'),
];

const theme = (key, name, rarity, price, minLevel, felt, rim, cardBack, accent, description) => ({
  key, type: 'TABLE_THEME', name, rarity, price, minLevel, description, config: { felt, rim, cardBack, accent },
});
/** Premium table themes live in store_items (admin editable) and are served together with the built-in themes. */
const TABLE_THEMES = [
  theme('royal-velvet', 'Royal Velvet', 'EPIC', 2000, 6, { base: '#6d28d9', mid: '#4c1d95', edge: '#1e0a47', pattern: 'velvet' }, { color: '#2e1065', highlight: '#e9b949', style: 'gold' }, { primary: '#2e1065', secondary: '#f5c542', pattern: 'crest' }, '#c4b5fd', 'Deep purple velvet with a gold-trimmed rim.'),
  theme('galaxy-night', 'Galaxy Night', 'EPIC', 2400, 8, { base: '#1e1b4b', mid: '#0f0c33', edge: '#04031a', pattern: 'stars' }, { color: '#0b0b24', highlight: '#818cf8', style: 'neon' }, { primary: '#0a0626', secondary: '#a78bfa', pattern: 'stars' }, '#818cf8', 'A starry midnight sky under indigo felt.'),
  theme('golden-sultan', 'Golden Sultan', 'LEGENDARY', 5000, 12, { base: '#ca8a04', mid: '#854d0e', edge: '#3f1d04', pattern: 'brocade' }, { color: '#92400e', highlight: '#fde047', style: 'gold' }, { primary: '#2a1a02', secondary: '#fde047', pattern: 'crest' }, '#fde047', 'Gleaming gold brocade fit for a sultan.'),
  theme('emerald-dragon', 'Emerald Dragon', 'LEGENDARY', 5500, 14, { base: '#059669', mid: '#065f46', edge: '#012a1f', pattern: 'weave' }, { color: '#052e22', highlight: '#fbbf24', style: 'gold' }, { primary: '#022c22', secondary: '#fbbf24', pattern: 'dragon' }, '#34d399', 'Emerald felt guarded by a golden dragon rim.'),
];

const SUIT_COLORS = [
  { key: 'classic-2', type: 'SUIT_COLORS', name: 'Classic 2-Colour', rarity: 'COMMON', price: 0, minLevel: 1, description: 'Red hearts and diamonds, black clubs and spades.', config: { hearts: '#dc2626', diamonds: '#dc2626', clubs: '#111827', spades: '#111827' } },
  { key: 'four-colour', type: 'SUIT_COLORS', name: '4-Colour', rarity: 'RARE', price: 250, minLevel: 1, description: 'Hearts red, diamonds blue, clubs green, spades black.', config: { hearts: '#dc2626', diamonds: '#2563eb', clubs: '#16a34a', spades: '#111827' } },
];

const STORE_ITEMS = [...CARD_BACKS, ...CARD_FACES, ...SUIT_COLORS, ...TABLE_THEMES].map((x, idx) => ({ ...x, active: true, sortOrder: idx }));
const DEFAULTS = { CARD_BACK: 'royal-red', CARD_FACE: 'classic', SUIT_COLORS: 'classic-2' };
const PROFILE_FIELD = { CARD_BACK: 'cardBack', CARD_FACE: 'cardFace', SUIT_COLORS: 'suitColors' };
const RARITIES = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'];

module.exports = { STORE_ITEMS, DEFAULTS, PROFILE_FIELD, RARITIES };
