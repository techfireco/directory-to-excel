import assert from 'node:assert/strict';
import test from 'node:test';
import { charsetClassIndices, classToChar, ctcGreedyDecode, digitClassIndices } from './ctc';

// dict: '0'..'9', 'B' -> classes: 0 blank, 1..10 digits, 11 'B', 12 space
const DICT = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'B'];
const CLASSES = DICT.length + 2;

function probsFor(steps: Array<Record<number, number>>): Float32Array {
  const probs = new Float32Array(steps.length * CLASSES);
  steps.forEach((step, t) => {
    for (const [cls, p] of Object.entries(step)) probs[t * CLASSES + Number(cls)] = p;
  });
  return probs;
}

test('classToChar maps blank, dictionary and trailing space classes', () => {
  assert.equal(classToChar(0, DICT), '');
  assert.equal(classToChar(1, DICT), '0');
  assert.equal(classToChar(11, DICT), 'B');
  assert.equal(classToChar(12, DICT), ' ');
});

test('greedy decode collapses repeats and splits them on blanks', () => {
  // "9", "9", blank, "9", "8" -> "998"
  const probs = probsFor([{ 10: 0.9 }, { 10: 0.8 }, { 0: 0.9 }, { 10: 0.7 }, { 9: 0.6 }]);

  const result = ctcGreedyDecode(probs, 5, CLASSES, DICT);

  assert.equal(result.text, '998');
  assert.ok(Math.abs(result.confidence - (0.9 + 0.7 + 0.6) / 3) < 1e-6);
  assert.ok(Math.abs(result.minCharConfidence - 0.6) < 1e-6);
});

test('digits-only decoding can never emit a letter that looks like a digit', () => {
  // The model prefers "B" (0.6) over "8" (0.35) at this step.
  const probs = probsFor([{ 11: 0.6, 9: 0.35, 0: 0.05 }]);

  const free = ctcGreedyDecode(probs, 1, CLASSES, DICT);
  const digitsOnly = ctcGreedyDecode(probs, 1, CLASSES, DICT, digitClassIndices(DICT));

  assert.equal(free.text, 'B');
  assert.equal(digitsOnly.text, '8');
  assert.ok(digitsOnly.confidence > 0.85, 'renormalised over blank + digits');
});

test('empty decode reports zero confidence and a neutral minimum', () => {
  const result = ctcGreedyDecode(probsFor([{ 0: 1 }, { 0: 1 }]), 2, CLASSES, DICT);
  assert.deepEqual(result, { text: '', confidence: 0, minCharConfidence: 1 });
});

test('charset classes include wanted characters and the space class only', () => {
  assert.deepEqual(charsetClassIndices(DICT, 'B1'), [2, 11, 12]);
});

test('digitClassIndices rejects a dictionary without all ten digits', () => {
  assert.throws(() => digitClassIndices(['0', '1', 'A']), /Expected 10 digit classes/);
});
