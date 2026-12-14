'use strict';

const { playRobotRound } = require('./helpers');

const DIFFS = ['EASY', 'MEDIUM', 'HARD', 'EXPERT'];

function simulate(diffs, rounds, seedBase) {
  let doubled = 0;
  let redoubled = 0;
  let withDoublingStage = 0;
  for (let i = 0; i < rounds; i++) {
    let sawDouble = false;
    let sawRedouble = false;
    let sawStage = false;
    playRobotRound(seedBase + i, diffs, { enableDouble: true }, (s, seat, view, a) => {
      if (view.phase !== 'DOUBLING') return;
      sawStage = true;
      if (a.type === 'double') sawDouble = true;
      if (a.type === 'redouble') sawRedouble = true;
    });
    if (sawStage) withDoublingStage++;
    if (sawDouble) doubled++;
    if (sawRedouble) redoubled++;
  }
  return { rounds, withDoublingStage, doubled, redoubled };
}

describe('robot doubling is selective', () => {
  test('mixed difficulties: double rate 5-45% of rounds, redouble rarer than double', () => {
    const r = simulate(DIFFS, 600, 90000);
    const doubleRate = r.doubled / r.rounds;
    const redoubleRate = r.redoubled / r.rounds;
    expect(r.withDoublingStage).toBeGreaterThan(r.rounds * 0.5);
    expect(doubleRate).toBeGreaterThanOrEqual(0.05);
    expect(doubleRate).toBeLessThanOrEqual(0.45);
    expect(redoubleRate).toBeLessThan(doubleRate);
  });

  test('EASY robots almost never double', () => {
    const r = simulate(['EASY', 'EASY', 'EASY', 'EASY'], 300, 70000);
    expect(r.doubled / r.rounds).toBeLessThanOrEqual(0.25);
  });
});


