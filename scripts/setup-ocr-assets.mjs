// Prepares everything the browser OCR needs under client/public (idempotent):
//  1. official PaddleOCR recognition models (Apache-2.0) from huggingface.co/PaddlePaddle
//  2. dict.json for each model, read from its inference.yml
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const publicDir = path.join(root, 'client/public');
const HF_BASE = 'https://huggingface.co/PaddlePaddle';
// Pinned to exact upstream commits and checksums, so a re-upload cannot change what ships.
const MODELS = [
  {
    dir: 'v6-small',
    repo: 'PP-OCRv6_small_rec_onnx',
    commit: 'b8f84f0b80c529de40b4fbb3544b84fa7233a513',
    sha256: {
      'inference.onnx': '5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634',
      'inference.yml': 'ab078671bb49f06228eadccd34f1bb501e157f7a047095ffb943ba81512c77d1',
    },
  },
  {
    dir: 'en-v5',
    repo: 'en_PP-OCRv5_mobile_rec_onnx',
    commit: '3fafbc3b5dcf93dd72add9f48368be8a3a2cd33b',
    sha256: {
      'inference.onnx': 'b5f833dfc5d0eb71da397b4efa06ebeee9b431b690a47d6af40d77d8eabc557f',
      'inference.yml': '27e91d0582f40168aa218303c76e184bc78fa7a5d105aad0cfbad8458b441067',
    },
  },
];
const DOWNLOAD_TIMEOUT_MS = 120_000;
const DOWNLOAD_ATTEMPTS = 3;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fetchVerified(url, expectedSha) {
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const got = sha256(buf);
      if (got !== expectedSha) throw new Error(`checksum mismatch (${got})`);
      return buf;
    } catch (err) {
      lastError = err;
      console.warn(`Attempt ${attempt}/${DOWNLOAD_ATTEMPTS} failed for ${url}: ${err.message}`);
    }
  }
  throw new Error(`Could not download ${url}: ${lastError?.message}`);
}

async function download(url, dest, expectedSha) {
  if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === expectedSha) return;
  const buf = await fetchVerified(url, expectedSha);
  fs.writeFileSync(dest, buf);
  console.log(`Downloaded ${path.relative(root, dest)} (${(buf.length / 1e6).toFixed(1)} MB)`);
}

function readCharacterDict(ymlPath) {
  const lines = fs.readFileSync(ymlPath, 'utf8').split('\n');
  const start = lines.findIndex((l) => l.trim() === 'character_dict:');
  if (start < 0) throw new Error(`character_dict not found in ${ymlPath}`);
  const chars = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*- (.*)$/);
    if (!m) break;
    let v = m[1];
    if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.startsWith('"') && v.endsWith('"')) v = JSON.parse(v);
    chars.push(v);
  }
  return chars;
}

async function setupModel({ dir, repo, commit, sha256: sums }) {
  const out = path.join(publicDir, 'models', dir);
  fs.mkdirSync(out, { recursive: true });
  for (const [file, sum] of Object.entries(sums)) {
    await download(`${HF_BASE}/${repo}/resolve/${commit}/${file}`, path.join(out, file), sum);
  }
  fs.writeFileSync(path.join(out, 'dict.json'), JSON.stringify(readCharacterDict(path.join(out, 'inference.yml'))));
}

try {
  for (const model of MODELS) await setupModel(model);
  console.log('Browser OCR assets ready.');
} catch (err) {
  console.error(`Browser OCR setup failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
