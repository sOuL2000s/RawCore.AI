import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reduce, nameTotal, parseDOB, parseName, analyze, formatAnalysis } from '../lib/numerology.js';

test('Pythagorean name numbers match the book (Harish Johari = 70 -> 7)', () => {
  assert.equal(nameTotal('HARISH JOHARI'), 70); assert.equal(reduce(70), 7);
});
test('psychic and destiny numbers are computed exactly', () => {
  const a = analyze('Born 12/03/1934, my name is Harish Johari.');
  assert.equal(a.psychic.single, 3);
  assert.equal(a.destiny.compound, 1 + 2 + 0 + 3 + 1 + 9 + 3 + 4); // 23 assert.equal(a.destiny.single, 5);
  assert.equal(a.name.compound, 70);
});
test('date formats and missing data', () => {
  assert.deepEqual(parseDOB('born on 5 March 1990'), { day: 5, month: 3, year: 1990 });
  assert.equal(parseDOB('no date here'), null);
  assert.equal(formatAnalysis(analyze('hello')), '');
  assert.match(formatAnalysis(analyze('1-1-2000')), /COMPUTED_BY_CODE/);
});
