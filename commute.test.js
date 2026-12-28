import test from 'node:test';
import assert from 'node:assert/strict';
import { commuteImpact } from './public/commute.js';

const car = { distance: 30, mileage: 15, fuel: 'petrol' };
const quarter = {
  today: '2026-01-09',
  defaults: {},
  entries: {
    '2026-01-05': { kind: 'office' },
    '2026-01-06': { kind: 'home', implicit: true },
    '2026-01-07': { kind: 'casual', other: 'office' },
    '2026-01-08': { kind: 'vacation', other: 'home' },
    '2026-01-09': { kind: 'home' },
    '2026-01-12': { kind: 'office', planned: true },
    '2026-01-13': { kind: 'home', implicit: true },
    '2026-01-14': { kind: 'holiday' },
    '2026-01-15': { kind: 'vacation' },
  },
};

test('one round trip per office visit, with half days and future plans separated', () => {
  const actual = commuteImpact(quarter, car, false);
  assert.equal(actual.trips, 2);
  assert.equal(actual.km, 60);
  assert.equal(actual.emitted, 9.4);
  assert.equal(actual.saved, 6);
  assert.ok(Math.abs(actual.avoided - 14.1) < 1e-9);
  const plan = commuteImpact(quarter, { ...car, fuel: 'diesel' }, true);
  assert.equal(plan.trips, 3);
  assert.equal(plan.home, 4);
  assert.equal(plan.used, 6);
  assert.equal(plan.emitted, 16.14);
  assert.equal(commuteImpact(quarter, { ...car, distance: 0 }, true).avoided, 0);
});

test('weekday model learns from actuals while preserving planned and default trips', () => {
  const future = {
    today: quarter.today,
    defaults: { '2026-05': 'office' },
    entries: {
      '2026-04-06': { kind: 'home', implicit: true },
      '2026-04-07': { kind: 'home', planned: true },
      '2026-05-01': { kind: 'office', implicit: true },
    },
  };
  const monday = commuteImpact(future, car, true, quarter);
  assert.equal(monday.open, 1);
  assert.equal(monday.forecast, 1.6);
  const tuesday = commuteImpact(
    { ...future, entries: { '2026-04-07': { kind: 'home', implicit: true } } },
    car,
    true,
    quarter,
  );
  assert.ok(tuesday.forecast < monday.forecast - 1);
  assert.equal(commuteImpact(future, car, true).forecast, null);
  assert.equal(commuteImpact(quarter, car, false, { ...quarter, today: '2026-01-08' }).forecast, null);
});
