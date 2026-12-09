// Measures the browser OCR engine against a hand transcription.
// Usage: npx tsx scripts/eval-local-ocr.ts [modelName=en-v5] [image] [expected.json]
import fs from 'node:fs';
import { extractDirectoryPage } from '../client/src/localOcr/extractPage';
import { scoreEntries } from '../client/src/localOcr/score';
import { loadColorImage, loadNodeRecognizer } from './localOcrNode';

const [modelName = 'en-v5', imagePath = 'client/src/localOcr/__fixtures__/ahd-40.webp', expectedPath = 'client/src/localOcr/__fixtures__/ahd-40.expected.json'] =
  process.argv.slice(2);

const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
const recognizer = await loadNodeRecognizer(modelName);
const image = await loadColorImage(imagePath);
const started = performance.now();
const result = await extractDirectoryPage(image, recognizer, { imageId: 'eval', imageName: imagePath });
const seconds = ((performance.now() - started) / 1000).toFixed(1);
const report = scoreEntries(result.entries, expected.rows);

console.log(`model ${modelName}: ${result.entries.length}/${expected.rows.length} rows in ${seconds}s, page "${result.pageIdentifier}", heading "${result.pageHeading}"`);
for (const [field, s] of Object.entries(report.byField)) {
  console.log(`  ${field.padEnd(15)} ${s.correct}/${s.total}  flagged-when-wrong ${s.wrongFlagged}/${s.total - s.correct}  flagged-when-right ${s.rightFlagged}`);
}
console.log(`  ALL FIELDS      ${report.correct}/${report.total} (${((100 * report.correct) / report.total).toFixed(1)}%)`);
for (const m of report.mismatches) {
  console.log(`  row ${m.row} ${m.field}: got "${m.got}" want "${m.want}"${m.flagged ? ' [flagged]' : ''}`);
}
