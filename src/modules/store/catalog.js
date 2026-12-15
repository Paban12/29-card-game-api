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
  // collection 2: animal, nature and craft backs (legendary ones shimmer gold in the app)
  back('lava-flow', 'Lava Flow', 'COMMON', 250, 1, '#2b0a05', '#fb923c', 'lava-flow', 'Glowing magma veins in black rock.'),
  back('steampunk-gears', 'Steampunk Gears', 'RARE', 650, 4, '#2a1a0c', '#d6a24a', 'steampunk-gears', 'Interlocking brass gears.'),
  back('crystal-rose', 'Crystal Rose', 'EPIC', 1500, 7, '#3b0a2a', '#f9a8d4', 'crystal-rose', 'A faceted crystal rose in a gold frame.'),
  back('aurora-borealis', 'Aurora Borealis', 'EPIC', 1700, 9, '#04152a', '#5eead4', 'aurora', 'Northern lights over a snowy ridge.'),
  back('black-panther', 'Black Panther', 'LEGENDARY', 3400, 11, '#07070a', '#f5c542', 'panther', 'A gold-eyed panther on black velvet.'),
  back('samurai-sun', 'Samurai Sun', 'LEGENDARY', 3700, 13, '#3a0606', '#f5c542', 'samurai-sun', 'A golden rising sun behind a samurai crest.'),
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
  // collection 2: court-art faces (J/Q/K/A drawn as SVG)
  face('vintage-parchment', 'Vintage Parchment', 'COMMON', 250, 1, 'parchment', 'Aged paper with sepia court art.'),
  face('neon-cyber', 'Neon Cyber', 'RARE', 700, 4, 'cyber', 'Dark glass card with cyan and magenta circuitry.'),
  face('emerald-court', 'Emerald Court', 'EPIC', 1600, 7, 'emerald', 'Mint ivory with emerald and gold court art.'),
  face('ruby-luxe', 'Ruby Luxe', 'EPIC', 1700, 9, 'ruby', 'Rose ivory with a ruby border and gold court art.'),
  face('obsidian-gold', 'Obsidian Gold', 'LEGENDARY', 3900, 12, 'obsidian', 'Black obsidian with gold ink and a slow gold sweep.'),
  face('dragon-court', 'Dragon Court', 'LEGENDARY', 4200, 15, 'dragoncourt', 'Crimson-black card with a gold dragon court.'),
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
  // collection 2: scenic themes (legendary ones animate softly)
  theme('midnight-blue', 'Midnight Blue', 'COMMON', 600, 2, { base: '#1e3a8a', mid: '#172554', edge: '#0a1030', pattern: 'weave' }, { color: '#0f172a', highlight: '#93c5fd', style: 'silver' }, { primary: '#0f172a', secondary: '#93c5fd', pattern: 'stars' }, '#93c5fd', 'Deep midnight blue felt with a silver rim.'),
  theme('casino-royale', 'Casino Royale', 'RARE', 1400, 5, { base: '#0b6b3a', mid: '#064d2a', edge: '#032a17', pattern: 'weave' }, { color: '#3b0a0a', highlight: '#f5c542', style: 'gold' }, { primary: '#7f1d1d', secondary: '#f5c542', pattern: 'crest' }, '#f5c542', 'Classic casino green with a red and gold rail.'),
  theme('sakura-garden', 'Sakura Garden', 'RARE', 1500, 6, { base: '#9d3a64', mid: '#70264a', edge: '#3d1228', pattern: 'velvet' }, { color: '#4a2a1e', highlight: '#fbcfe8', style: 'walnut' }, { primary: '#831843', secondary: '#fbcfe8', pattern: 'lace' }, '#fbcfe8', 'Pink felt with drifting cherry blossoms.'),
  theme('arctic-ice', 'Arctic Ice', 'EPIC', 2700, 8, { base: '#1d6f9a', mid: '#0f4c75', edge: '#06263d', pattern: 'weave' }, { color: '#1e3a5f', highlight: '#7dd3fc', style: 'silver' }, { primary: '#0b2a4a', secondary: '#7dd3fc', pattern: 'stars' }, '#7dd3fc', 'Frosted blue felt with falling snow.'),
  theme('neon-city', 'Neon City', 'EPIC', 3000, 10, { base: '#2a0f5c', mid: '#170838', edge: '#080320', pattern: 'carbon' }, { color: '#0b0b24', highlight: '#22d3ee', style: 'neon' }, { primary: '#0b0b1e', secondary: '#f472b6', pattern: 'grid' }, '#22d3ee', 'Night skyline glow in cyan and magenta.'),
  theme('ruby-palace', 'Ruby Palace', 'LEGENDARY', 5800, 13, { base: '#b4123c', mid: '#7a0d2a', edge: '#3a0415', pattern: 'brocade' }, { color: '#4a0a14', highlight: '#fcd34d', style: 'gold' }, { primary: '#3b0707', secondary: '#fcd34d', pattern: 'crest' }, '#fcd34d', 'Ruby brocade under rays of gold light.'),
  theme('desert-gold', 'Desert Gold', 'LEGENDARY', 6000, 15, { base: '#c8872a', mid: '#8a5a17', edge: '#43290a', pattern: 'brocade' }, { color: '#6b3f12', highlight: '#fde047', style: 'gold' }, { primary: '#2a1a02', secondary: '#fde047', pattern: 'crest' }, '#fde047', 'Sunlit dunes with drifting golden sand.'),
  theme('volcano', 'Volcano', 'LEGENDARY', 6400, 17, { base: '#7c1d0c', mid: '#4a0f06', edge: '#1c0502', pattern: 'carbon' }, { color: '#1a0805', highlight: '#fb923c', style: 'neon' }, { primary: '#2b0a05', secondary: '#fb923c', pattern: 'dragon' }, '#fb923c', 'Black rock rim with rising embers.'),
];


// collection 3: artwork supplied by the user (PNG files in player-app/public/store and admin-app/public/store).
// New keys only; existing items are never renamed. Keys end in -back / -table where the name already exists as another item type.
const pngBack = (key, name, rarity, price, minLevel, primary, secondary, description) => ({
  key, type: 'CARD_BACK', name, rarity, price, minLevel, description,
  config: { primary, secondary, pattern: 'image', image: `/store/backs/${key}.png` },
});
const IMAGE_BACKS = [
  pngBack('jewel-corner-back', 'Jewel Corner', 'EPIC', 1600, 9, '#4c1d95', '#fcd34d', 'Violet card with gem-set gold corners.'),
  pngBack('imperial-gold-back', 'Imperial Gold', 'LEGENDARY', 3600, 12, '#92400e', '#fde047', 'Solid gold back with a sunburst medallion.'),
  pngBack('royal-diamond-back', 'Royal Diamond', 'LEGENDARY', 3800, 15, '#0b1026', '#f5c542', 'A golden diamond on midnight blue.'),
  pngBack('royal-velvet-back', 'Royal Velvet', 'EPIC', 2000, 8, '#3b0764', '#f5c542', 'A golden fleur-de-lis on purple velvet.'),
  pngBack('galaxy-night-back', 'Galaxy Night', 'EPIC', 2400, 10, '#1e1b4b', '#a78bfa', 'A comet crossing a violet galaxy.'),
  pngBack('golden-sultan-back', 'Golden Sultan', 'LEGENDARY', 5000, 13, '#451a03', '#fde047', 'Gold filigree rosette.'),
  pngBack('emerald-dragon-back', 'Emerald Dragon', 'LEGENDARY', 5500, 14, '#064e3b', '#bef264', 'A coiled jade dragon on emerald.'),
  pngBack('vintage-parchment-back', 'Vintage Parchment', 'COMMON', 250, 1, '#f3e6c4', '#b45309', 'Cream parchment with a gold flourish.'),
  pngBack('neon-wave', 'Neon Wave', 'RARE', 500, 3, '#2e1065', '#22d3ee', 'Glowing neon waves on violet.'),
];
const pngFace = (key, name, rarity, price, minLevel, style, description) => ({
  key, type: 'CARD_FACE', name, rarity, price, minLevel, description,
  config: { style, image: `/store/faces/${key}-hero.png`, strip: `/store/faces/${key}-strip.png`, art: `/store/faces/${key}-`, badge: 'NEW' },
});
const IMAGE_FACES = [
  pngFace('royal-castle', 'Royal Castle', 'LEGENDARY', 3800, 14, 'castle', 'Gold and ivory heraldic set with a castle, lion and throne.'),
  pngFace('neon-cyber-court', 'Neon Cyber Court', 'EPIC', 2200, 9, 'cybercourt', 'Glowing neon set with a cyber court.'),
  pngFace('samurai-sakura', 'Samurai Sakura', 'EPIC', 2400, 10, 'sakura', 'Japanese ink and cherry blossom set with a samurai court.'),
  pngFace('ocean-kingdom', 'Ocean Kingdom', 'LEGENDARY', 4000, 15, 'oceank', 'Undersea set with a sea-king court.'),
];
const pngTheme = (key, name, rarity, price, minLevel, felt, rim, accent, description, badge) => ({
  key, type: 'TABLE_THEME', name, rarity, price, minLevel, description,
  config: { felt, rim, cardBack: { primary: felt.edge, secondary: rim.highlight, pattern: 'crest' }, accent, image: `/store/themes/${key}.png`, ...(badge ? { badge } : {}) },
});
const IMAGE_THEMES = [
  pngTheme('royal-red-table', 'Royal Red', 'EPIC', 1500, 6, { base: '#b91c1c', mid: '#7f1d1d', edge: '#3b0a0a', pattern: 'velvet' }, { color: '#4a2a05', highlight: '#f5c542', style: 'gold' }, '#fbbf24', 'Red velvet with a golden crown.', 'NEW'),
  pngTheme('galaxy-blue', 'Galaxy Blue', 'EPIC', 2000, 8, { base: '#1e40af', mid: '#172554', edge: '#0a1030', pattern: 'stars' }, { color: '#0f172a', highlight: '#60a5fa', style: 'neon' }, '#60a5fa', 'Blue felt lit by lightning.', 'HOT'),
  pngTheme('royal-purple', 'Royal Purple', 'LEGENDARY', 5000, 13, { base: '#7e22ce', mid: '#581c87', edge: '#2e1065', pattern: 'velvet' }, { color: '#3b1a05', highlight: '#fcd34d', style: 'gold' }, '#e9d5ff', 'Purple velvet with a golden crown.'),
  pngTheme('wooden-classic', 'Wooden Classic', 'COMMON', 300, 2, { base: '#8a5a2e', mid: '#5b3a1e', edge: '#2e1a0a', pattern: 'weave' }, { color: '#3b2312', highlight: '#a16a38', style: 'walnut' }, '#fcd34d', 'Warm wooden planks.'),
  pngTheme('tropical-beach', 'Tropical Beach', 'RARE', 800, 3, { base: '#0891b2', mid: '#0e7490', edge: '#164e63', pattern: 'waves' }, { color: '#6b5b45', highlight: '#fde68a', style: 'driftwood' }, '#67e8f9', 'Turquoise water and hibiscus flowers.'),
  pngTheme('marble-gold', 'Marble Gold', 'LEGENDARY', 4500, 12, { base: '#27272a', mid: '#111113', edge: '#030303', pattern: 'carbon' }, { color: '#3b2a05', highlight: '#f5c542', style: 'gold' }, '#f5c542', 'Black marble veined with gold.'),
  pngTheme('ice-crystal', 'Ice Crystal', 'EPIC', 2200, 9, { base: '#38bdf8', mid: '#0369a1', edge: '#0c4a6e', pattern: 'weave' }, { color: '#1e3a5f', highlight: '#e0f2fe', style: 'silver' }, '#bae6fd', 'Frozen crystals on blue ice.'),
  pngTheme('cyber-neon', 'Cyber Neon', 'EPIC', 1800, 7, { base: '#1e2a78', mid: '#0a0f33', edge: '#04051a', pattern: 'carbon' }, { color: '#0b0b24', highlight: '#e879f9', style: 'neon' }, '#22d3ee', 'Magenta and cyan neon trim.', 'NEW'),
  pngTheme('dragon-throne', 'Dragon Throne', 'LEGENDARY', 5500, 14, { base: '#b91c1c', mid: '#7a1010', edge: '#2a0505', pattern: 'brocade' }, { color: '#4a2a05', highlight: '#fbbf24', style: 'gold' }, '#fbbf24', 'Golden dragons guard a red throne.'),
  pngTheme('mystic-night', 'Mystic Night', 'RARE', 1200, 5, { base: '#312e81', mid: '#1e1b4b', edge: '#0b0a2a', pattern: 'stars' }, { color: '#1e1b4b', highlight: '#fbbf24', style: 'gold' }, '#fde68a', 'A crescent moon over a lantern city.'),
  pngTheme('forest-garden', 'Forest Garden', 'RARE', 900, 4, { base: '#15803d', mid: '#14532d', edge: '#052e16', pattern: 'weave' }, { color: '#3b2312', highlight: '#bef264', style: 'walnut' }, '#bef264', 'Green leaves and pink blossoms.'),
  pngTheme('royal-purple-crown', 'Royal Purple Crown', 'LEGENDARY', 6000, 15, { base: '#8000a8', mid: '#3b075e', edge: '#170326', pattern: 'velvet' }, { color: '#4a2a05', highlight: '#ffd700', style: 'gold' }, '#e9d5ff', 'Royal purple velvet with an ornate golden crown and spade.'),
  pngTheme('royal-red-throne', 'Royal Red Throne', 'LEGENDARY', 5200, 14, { base: '#b91c1c', mid: '#7f1d1d', edge: '#3b0a0a', pattern: 'velvet' }, { color: '#4a2a05', highlight: '#ffd700', style: 'gold' }, '#fbbf24', 'Premium red velvet table with ornate golden borders and royal spade.'),
];
const IMAGE_ITEMS = [...IMAGE_BACKS, ...IMAGE_FACES, ...IMAGE_THEMES];
const NEW_KEYS_IMAGES = IMAGE_ITEMS.map((x) => x.key);
const SUIT_COLORS = [
  { key: 'classic-2', type: 'SUIT_COLORS', name: 'Classic 2-Colour', rarity: 'COMMON', price: 0, minLevel: 1, description: 'Red hearts and diamonds, black clubs and spades.', config: { hearts: '#dc2626', diamonds: '#dc2626', clubs: '#111827', spades: '#111827' } },
  { key: 'four-colour', type: 'SUIT_COLORS', name: '4-Colour', rarity: 'RARE', price: 250, minLevel: 1, description: 'Hearts red, diamonds blue, clubs green, spades black.', config: { hearts: '#dc2626', diamonds: '#2563eb', clubs: '#16a34a', spades: '#111827' } },
];

const STORE_ITEMS = [...CARD_BACKS, ...CARD_FACES, ...SUIT_COLORS, ...TABLE_THEMES, ...IMAGE_ITEMS].map((x, idx) => ({ ...x, active: true, sortOrder: idx }));
/** Keys added in migration 1700000001000 (newest items; the apps show a NEW badge on them). */
const NEW_KEYS = [...CARD_BACKS.slice(-6), ...CARD_FACES.slice(-6), ...TABLE_THEMES.slice(-8)].map((x) => x.key);
const DEFAULTS = { CARD_BACK: 'royal-red', CARD_FACE: 'classic', SUIT_COLORS: 'classic-2' };
const PROFILE_FIELD = { CARD_BACK: 'cardBack', CARD_FACE: 'cardFace', SUIT_COLORS: 'suitColors' };
const RARITIES = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY'];

module.exports = { STORE_ITEMS, NEW_KEYS, NEW_KEYS_IMAGES, DEFAULTS, PROFILE_FIELD, RARITIES };
