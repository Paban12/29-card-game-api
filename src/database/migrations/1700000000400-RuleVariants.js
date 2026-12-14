'use strict';
/** Rule variants (7th card, jokers, joker pick): per-game rule snapshot and per-round selections. */
const GAME_COLS = [
  ['variant', "varchar(16) NOT NULL DEFAULT 'STANDARD'"],
  ['seventhCardEnabled', 'boolean NOT NULL DEFAULT false'],
  ['jokerEnabled', 'boolean NOT NULL DEFAULT false'],
  ['jokerCount', 'integer NOT NULL DEFAULT 1'],
  ['jokerPoints', 'integer NOT NULL DEFAULT 0'],
  ['jokerPriority', 'varchar(16)'],
  ['gameRulesConfig', 'jsonb'],
];
const ROUND_COLS = [
  ['trumpSelectionMode', 'varchar(12)'],
  ['seventhCardEnabled', 'boolean NOT NULL DEFAULT false'],
  ['selectedSeventhCard', 'jsonb'],
  ['jokerEnabled', 'boolean NOT NULL DEFAULT false'],
  ['jokerCount', 'integer NOT NULL DEFAULT 1'],
  ['selectedJoker', 'jsonb'],
  ['jokerPoints', 'integer NOT NULL DEFAULT 0'],
  ['jokerPriority', 'varchar(16)'],
];

module.exports = class RuleVariants1700000000400 {
  name = 'RuleVariants1700000000400';

  async up(queryRunner) {
    for (const [c, t] of GAME_COLS) await queryRunner.query(`ALTER TABLE "games" ADD COLUMN IF NOT EXISTS "${c}" ${t}`);
    for (const [c, t] of ROUND_COLS) await queryRunner.query(`ALTER TABLE "game_rounds" ADD COLUMN IF NOT EXISTS "${c}" ${t}`);
  }

  async down(queryRunner) {
    for (const [c] of [...ROUND_COLS].reverse()) await queryRunner.query(`ALTER TABLE "game_rounds" DROP COLUMN IF EXISTS "${c}"`);
    for (const [c] of [...GAME_COLS].reverse()) await queryRunner.query(`ALTER TABLE "games" DROP COLUMN IF EXISTS "${c}"`);
  }
};
