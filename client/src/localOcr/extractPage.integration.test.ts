import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadColorImage, loadNodeRecognizer } from '../../../scripts/localOcrNode';
import { extractDirectoryPage } from './extractPage';
import { scoreEntries, type ExpectedRow } from './score';

const FIXTURES = path.join(import.meta.dirname, '__fixtures__');
const HAS_FIXTURE = fs.existsSync(path.join(FIXTURES, 'ahd-40.webp'));
const HAS_MODELS = fs.existsSync(path.join(import.meta.dirname, '../../public/models/v6-small/inference.onnx'));
const SKIP_REASON = !HAS_FIXTURE
  ? 'sample page not present (kept out of the public repo)'
  : !HAS_MODELS
    ? 'OCR models missing: run npm run setup:ocr'
    : false;

test('reads the AHD-40 sample page line by line on-device', { timeout: 120_000, skip: SKIP_REASON }, async () => {
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'ahd-40.expected.json'), 'utf8')) as {
    rows: ExpectedRow[];
  };
  const image = await loadColorImage(path.join(FIXTURES, 'ahd-40.webp'));
  const recognizer = await loadNodeRecognizer('v6-small+en-v5');

  const result = await extractDirectoryPage(image, recognizer, { imageId: 'p40', imageName: 'ahd-40.webp' });
  const report = scoreEntries(result.entries, expected.rows);
  const phones = report.byField.phone1.correct + report.byField.phone2.correct;
  const silentErrors = report.mismatches.filter((m) => !m.flagged).length;

  assert.equal(result.entries.length, 51, 'one entry per printed line');
  assert.equal(result.pageIdentifier, 'AHD - 40');
  assert.equal(result.entries[0].sourcePage, 'AHD - 40');
  assert.ok(phones >= 98, `phones correct: ${phones}/102`);
  assert.ok(report.byField.companyName.correct >= 46, `names: ${report.byField.companyName.correct}/51`);
  assert.ok(report.correct / report.total >= 0.8, `all fields: ${report.correct}/${report.total}`);
  assert.ok(silentErrors <= 12, `unflagged wrong cells: ${silentErrors}`);
});
