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
];

const CARD_FACES = [
  face('classic', 'Classic', 'COMMON', 0, 1, 'classic', 'Traditional playing card faces.'),
  face('bold-modern', 'Bold Modern', 'COMMON', 200, 1, 'bold', 'Heavy type and strong colour.'),
  face('minimal', 'Minimal', 'COMMON', 200, 1, 'minimal', 'Clean, flat and quiet.'),
  face('royal-gold', 'Royal Gold', 'EPIC', 900, 5, 'royal', 'Cream card with gold ink and ornate border.'),
  face('neon', 'Neon', 'RARE', 500, 3, 'neon', 'Dark card with glowing indices.'),
  face('large-index', 'Large Index', 'COMMON', 0, 1, 'large', 'Oversized corner indices for easy reading.'),
];

const SUIT_COLORS = [
  { key: 'classic-2', type: 'SUIT_COLORS', name: 'Classic 2-Colour', rarity: 'COMMON', price: 0, minLevel: 1, description: 'Red hearts and diamonds, black clubs and spades.', config: { hearts: '#dc2626', diamonds: '#dc2626', clubs: '#111827', spades: '#111827' } },
  { key: 'four-colour', type: 'SUIT_COLORS', name: '4-Colour', rarity: 'RARE', price: 250, minLevel: 1, description: 'Hearts red, diamonds blue, clubs green, spades black.', config: { hearts: '#dc2626', diamonds: '#2563eb', clubs: '#16a34a', spades: '#111827' } },
];

const STORE_ITEMS = [...CARD_BACKS, ...CARD_FACES, ...SUIT_COLORS].map((x, idx) => ({ ...x, active: true, sortOrder: idx }));
const DEFAULTS = { CARD_BACK: 'royal-red', CARD_FACE: 'classic', SUIT_COLORS: 'classic-2' };
const PROFILE_FIELD = { CARD_BACK: 'cardBack', CARD_FACE: 'cardFace', SUIT_COLORS: 'suitColors' };
const RARITIES = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'];

module.exports = { STORE_ITEMS, DEFAULTS, PROFILE_FIELD, RARITIES };
