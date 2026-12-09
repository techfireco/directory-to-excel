import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateSkewDegrees, rotateGray } from './deskew';
import { analyzeLayout } from './layout';
import { toCleanGray, toInkMask } from './preprocess';
import type { GrayImage } from './types';

const W = 1000;
const ROW_PITCH = 26;
const CAP = 14;

function blankPage(height: number): GrayImage {
  return { width: W, height, data: new Uint8Array(W * height).fill(255) };
}

function fillRect(page: GrayImage, x: number, y: number, w: number, h: number): void {
  for (let yy = y; yy < y + h; yy++) page.data.fill(0, yy * W + x, yy * W + x + w);
}

/** A "word": letter-sized blocks with 2px gaps. */
function word(page: GrayImage, x: number, baseline: number, letters: number, letterW = 8): number {
  for (let i = 0; i < letters; i++) fillRect(page, x + i * (letterW + 2), baseline - CAP, letterW, CAP);
  return x + letters * (letterW + 2);
}

/** A dotted leader from x0 to x1 on the baseline: 2px dots every 4px, as printed. */
function leader(page: GrayImage, x0: number, x1: number, baseline: number): void {
  for (let x = x0; x + 2 <= x1; x += 4) fillRect(page, x, baseline - 2, 2, 2);
}

/** NAME ..... LOCATION ..... PHONE1 | PHONE2 ..... ROUTE, like a directory line. */
function directoryRow(page: GrayImage, baseline: number, withPhone2: boolean): void {
  const nameEnd = word(page, 30, baseline, 12);
  leader(page, nameEnd + 6, 316, baseline);
  const locEnd = word(page, 320, baseline, 5);
  leader(page, locEnd + 6, 416, baseline);
  word(page, 420, baseline, 10); // phone 1 ends at 520; gutter 520-550
  if (withPhone2) word(page, 550, baseline, 10);
  leader(page, withPhone2 ? 656 : 556, 846, baseline);
  word(page, 850, baseline, 12);
}

function syntheticPage(rows: number): GrayImage {
  const page = blankPage(60 + rows * ROW_PITCH + 60);
  fillRect(page, 0, 30, W, 3); // header rule
  for (let r = 0; r < rows; r++) directoryRow(page, 60 + r * ROW_PITCH + CAP, r % 3 !== 1);
  fillRect(page, 0, page.height - 40, W, 3); // footer rule
  return page;
}

test('toCleanGray keeps printed ink and drops the light pink watermark from the ink mask', () => {
  // printed ink, thin italic ink, watermark, paper (colours sampled from a real page)
  const pixels = new Uint8Array([147, 90, 104, 157, 114, 126, 240, 171, 176, 255, 255, 255]);
  const gray = toCleanGray({ width: 4, height: 1, channels: 3, data: pixels });
  assert.deepEqual(Array.from(toInkMask(gray)), [1, 1, 0, 0]);
  assert.equal(gray.data[0], 0, 'printed ink is black');
  assert.equal(gray.data[3], 255, 'paper is white');
});

test('analyzeLayout finds every row line by line, with all five columns', () => {
  const page = syntheticPage(12);

  const layout = analyzeLayout(toInkMask(page), page.width, page.height);

  assert.equal(layout.rows.length, 12);
  assert.ok(layout.headerBand && layout.footerBand, 'header and footer split at the rules');
  assert.ok(layout.gutterX > 520 && layout.gutterX < 550, `gutter at ${layout.gutterX}`);
  assert.ok(Math.abs(layout.phoneWidth - 98) <= 2, `phone width ${layout.phoneWidth}`);
  for (const [i, row] of layout.rows.entries()) {
    const f = row.fields;
    assert.ok(f.companyName && f.officeLocation && f.phone1 && f.routeArea, `row ${i + 1} fields`);
    assert.equal(f.companyName.x0, 30);
    assert.equal(f.officeLocation?.x0, 320);
    assert.equal(f.phone1.x0, 420);
    assert.equal(Boolean(f.phone2), i % 3 !== 1, `row ${i + 1} phone 2 presence`);
    assert.equal(f.routeArea.x0, 850);
  }
});

test('leader dots are reported for painting out and never end up inside a field', () => {
  const page = syntheticPage(3);

  const layout = analyzeLayout(toInkMask(page), page.width, page.height);

  assert.ok(layout.leaderBoxes.length >= 9);
  const name = layout.rows[0].fields.companyName!;
  assert.ok(name.x1 <= 150, `name ends at ${name.x1}, before its leader`);
});

test('a phone printed touching the route text is split off by phone width', () => {
  const page = syntheticPage(6);
  const baseline = 60 + 5 * ROW_PITCH + CAP;
  page.data.fill(255, (baseline - CAP) * W, (baseline + 4) * W);
  word(page, 30, baseline, 12);
  leader(page, 156, 416, baseline);
  word(page, 420, baseline, 10);
  word(page, 550, baseline, 20); // phone 2 + route with no gap

  const layout = analyzeLayout(toInkMask(page), page.width, page.height);
  const row = layout.rows[5].fields;

  assert.equal(row.phone2?.x0, 550);
  assert.ok(row.phone2 && row.phone2.x1 <= 650, `phone 2 ends at ${row.phone2?.x1}`);
  assert.ok(row.routeArea && row.routeArea.x0 >= 650);
});

test('estimateSkewDegrees measures a tilted page and rotateGray straightens it', () => {
  const page = syntheticPage(10);
  const tilted = rotateGray(page, -1.5);

  const skew = estimateSkewDegrees(toInkMask(tilted), W, tilted.height);
  const straightened = rotateGray(tilted, skew);

  assert.ok(Math.abs(skew - 1.5) <= 0.2, `measured ${skew}`);
  assert.ok(Math.abs(estimateSkewDegrees(toInkMask(straightened), W, page.height)) <= 0.2);
});
