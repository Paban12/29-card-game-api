'use strict';

const { thinkDelay, THINK_MAX_MS } = require('../../src/modules/robot');

describe('robot thinking delay', () => {
  const cfg = { thinkMinMs: 1000, thinkMaxMs: 5000 };

  test('stays within 1s..5s for every kind', () => {
    for (const kind of ['quick', 'normal', 'hard']) {
      for (let i = 0; i < 500; i++) {
        const d = thinkDelay(cfg, kind);
        expect(d).toBeGreaterThanOrEqual(1000);
        expect(d).toBeLessThanOrEqual(5000);
      }
    }
  });

  test('forced plays are quick (<= 2s), hard decisions slower (>= 2s)', () => {
    for (let i = 0; i < 300; i++) {
      expect(thinkDelay(cfg, 'quick')).toBeLessThanOrEqual(2000);
      expect(thinkDelay(cfg, 'hard')).toBeGreaterThanOrEqual(2000);
    }
  });

  test('a configured max above 5s is clamped', () => {
    expect(THINK_MAX_MS).toBe(5000);
    for (let i = 0; i < 300; i++) expect(thinkDelay({ thinkMinMs: 0, thinkMaxMs: 60000 }, 'hard')).toBeLessThanOrEqual(5000);
    expect(thinkDelay({ thinkMinMs: 9000, thinkMaxMs: 9000 }, 'normal')).toBe(5000);
  });

  test('tests can keep tiny delays through config', () => {
    for (let i = 0; i < 50; i++) expect(thinkDelay({ thinkMinMs: 0, thinkMaxMs: 5 }, 'hard')).toBeLessThanOrEqual(5);
  });
});
