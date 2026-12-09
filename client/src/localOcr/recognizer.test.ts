import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareRecInput, REC_INPUT_HEIGHT, REC_MIN_INPUT_WIDTH } from './recognizer';

const page = { width: 40, height: 20, data: new Uint8Array(40 * 20).fill(255) };

test('prepareRecInput scales a crop to 48 px high and pads it to at least 320 wide', () => {
  const input = prepareRecInput(page, { x0: 5, y0: 5, x1: 25, y1: 15 });
  assert.equal(input.width, REC_MIN_INPUT_WIDTH);
  assert.equal(input.data.length, 3 * REC_INPUT_HEIGHT * input.width);
  assert.equal(input.data[0], 1, 'white paper normalises to 1');
});

test('prepareRecInput survives a degenerate box instead of failing the page', () => {
  const input = prepareRecInput(page, { x0: 39, y0: 19, x1: 39, y1: 19 });
  assert.ok(Number.isFinite(input.width) && input.width >= REC_MIN_INPUT_WIDTH);
  assert.ok(input.data.every(Number.isFinite));
});
