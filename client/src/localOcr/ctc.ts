import type { RecognitionResult } from './types';

/**
 * PaddleOCR CTC layout: class 0 is the blank, classes 1..N map to dict[0..N-1],
 * and the last class (N + 1) is the space character.
 */
export function classToChar(classIndex: number, dict: readonly string[]): string {
  if (classIndex <= 0) return '';
  if (classIndex <= dict.length) return dict[classIndex - 1];
  return ' ';
}

/** Class indices for the digits 0-9 in a PaddleOCR dictionary. */
export function digitClassIndices(dict: readonly string[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < dict.length; i++) {
    if (/^[0-9]$/.test(dict[i])) indices.push(i + 1);
  }
  if (indices.length !== 10) {
    throw new Error(`Expected 10 digit classes in the dictionary, found ${indices.length}.`);
  }
  return indices;
}

/** Characters that can appear in a printed directory line. */
export const DIRECTORY_TEXT_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789,.&()-/'";

/** Class indices for the given characters, plus the trailing space class. */
export function charsetClassIndices(dict: readonly string[], charset: string): number[] {
  const wanted = new Set(charset);
  const indices: number[] = [];
  for (let i = 0; i < dict.length; i++) {
    if (wanted.has(dict[i])) indices.push(i + 1);
  }
  indices.push(dict.length + 1);
  return indices;
}

/**
 * Greedy CTC decode of per-timestep probabilities ([T, C] row-major).
 * With allowedClasses, only the blank and those classes compete at every step,
 * so a digits-only field can never read "8" as "B".
 */
export function ctcGreedyDecode(
  probs: Float32Array,
  timesteps: number,
  classes: number,
  dict: readonly string[],
  allowedClasses: readonly number[] | null = null
): RecognitionResult {
  const candidates = allowedClasses ? [0, ...allowedClasses] : null;
  let text = '';
  let confSum = 0;
  let minConf = 1;
  let emitted = 0;
  let prev = -1;

  for (let t = 0; t < timesteps; t++) {
    const base = t * classes;
    let best = 0;
    let bestProb = -1;
    if (candidates) {
      let mass = 0;
      for (const c of candidates) {
        mass += probs[base + c];
        if (probs[base + c] > bestProb) {
          bestProb = probs[base + c];
          best = c;
        }
      }
      bestProb = mass > 0 ? bestProb / mass : 0;
    } else {
      for (let c = 0; c < classes; c++) {
        if (probs[base + c] > bestProb) {
          bestProb = probs[base + c];
          best = c;
        }
      }
    }

    if (best !== 0 && best !== prev) {
      text += classToChar(best, dict);
      confSum += bestProb;
      minConf = Math.min(minConf, bestProb);
      emitted++;
    }
    prev = best;
  }

  return {
    text,
    confidence: emitted > 0 ? confSum / emitted : 0,
    minCharConfidence: emitted > 0 ? minConf : 1,
  };
}
