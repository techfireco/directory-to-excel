import { centerX, centerY, labelComponents, median, unionBox, type Component } from './components';
import type { FieldKey, PageLayout, PixelBox, RowLayout } from './types';

/** A horizontal rule is an ink run at least this fraction of the page width. */
const RULE_MIN_WIDTH_FRACTION = 0.2;
/** Rules this close to the top/bottom edge separate the header/footer from the body. */
const EDGE_RULE_ZONE_FRACTION = 0.12;
const ROW_MIN_INK_PIXELS = 3;
const MIN_BAND_HEIGHT_RATIO = 0.4;
const SPLIT_BAND_HEIGHT_RATIO = 1.7;
/** A leader dot is no larger than this fraction of the row height, on the baseline half. */
const DOT_MAX_SIZE_RATIO = 0.2;
const DOT_MIN_AREA = 2;
const DOT_BASELINE_RATIO = 0.5;
/** Leader dots repeat at a steady pitch; allowed pitch range as fractions of row height. */
const LEADER_MIN_PITCH_RATIO = 0.15;
const LEADER_MAX_PITCH_RATIO = 0.4;
/** Dots of one leader sit on the same baseline (pixels). */
const LEADER_MAX_Y_SHIFT = 1;
const MIN_LEADER_DOTS = 3;
/** Two-dot leaders ("..9876543210") need two solid dots. */
const SHORT_LEADER_MIN_AREA = 3;
/** Run-end dots off the run's rhythm by more than this (px) are letter fragments. */
const LEADER_PITCH_TOLERANCE = 1.5;
/** A dot this close (fraction of row height) after a letter is punctuation, e.g. "CO." */
const PUNCTUATION_MAX_GAP_RATIO = 0.12;
/** Gaps wider than this (in row heights) always start a new segment. */
const BIG_GAP_RATIO = 2.5;
/** Search window for the empty column between Phone 1 and Phone 2. */
const GUTTER_SEARCH_FROM = 0.3;
const GUTTER_SEARCH_TO = 0.7;
const MIN_GUTTER_WIDTH = 3;
/** Columns covered by at most this fraction of rows still count as empty gutter. */
const GUTTER_MAX_COVERAGE = 0.03;
/** Width of the dense columns that must flank the gutter, in row heights. */
const GUTTER_FLANK_RATIO = 1.5;
/** Candidates scoring within this fraction of the best compete on closeness to the page centre. */
const GUTTER_SCORE_TOLERANCE = 0.6;
/** Segments wider than this many phone widths hold a phone plus touching text. */
const MERGED_PHONE_RATIO = 1.35;
/** Phone 2 must start within this many phone widths of the gutter. */
const PHONE2_START_RATIO = 0.5;
/** Name/location split search window around the location column, as page-width fractions. */
const LOCATION_SPLIT_BEFORE = 0.06;
const LOCATION_SPLIT_AFTER = 0.04;
/** A name/location gap must be at least this many row heights wide. */
const LOCATION_MIN_GAP_RATIO = 0.35;

export interface Segment extends PixelBox {
  comps: Component[];
}

interface ColumnGuide {
  gutterX: number;
  phoneWidth: number;
  /** Typical left edge of Office Location, or null when the page has no clear column. */
  locationStartX: number | null;
}

interface BandContent {
  band: PixelBox;
  text: Component[];
  leaders: PixelBox[];
}

export interface LayoutResult extends Omit<PageLayout, 'skewDegrees'> {
  /** Leader dot boxes, to be painted out before recognition. */
  leaderBoxes: PixelBox[];
}

export function analyzeLayout(mask: Uint8Array, width: number, height: number): LayoutResult {
  const rules = findHorizontalRules(mask, width, height);
  const { body, headerBand, footerBand } = splitPageZones(rules, width, height);
  const comps = labelComponents(mask, width, body).filter((c) => !isRuleLike(c, width));

  const bands = findRowBands(mask, width, body);
  const contents = bands.map((band) => splitBandContent(band, comps));
  const gutterX = findGutterX(contents, width);
  const segmented = contents.map((c) => ({ band: c.band, segments: segmentBand(c, gutterX) }));
  const phoneWidth = estimatePhoneWidth(segmented.map((s) => s.segments), gutterX);
  const columns: ColumnGuide = {
    gutterX,
    phoneWidth,
    locationStartX: estimateLocationStart(segmented.map((s) => s.segments), gutterX, phoneWidth),
  };

  const rows = segmented
    .map(({ band, segments }) => assignFields(band, segments, columns))
    .filter((r): r is RowLayout => r !== null);

  return {
    rows,
    headerBand,
    footerBand,
    gutterX,
    phoneWidth,
    leaderBoxes: contents.flatMap((c) => c.leaders),
  };
}

export function findHorizontalRules(mask: Uint8Array, width: number, height: number): PixelBox[] {
  const minRun = width * RULE_MIN_WIDTH_FRACTION;
  const rules: PixelBox[] = [];
  for (let y = 0; y < height; y++) {
    if (longestRun(mask, width, y) < minRun) continue;
    const last = rules[rules.length - 1];
    if (last && last.y1 === y) {
      rules[rules.length - 1] = { ...last, y1: y + 1 };
    } else {
      rules.push({ x0: 0, y0: y, x1: width, y1: y + 1 });
    }
  }
  return rules;
}

function longestRun(mask: Uint8Array, width: number, y: number): number {
  let best = 0;
  let run = 0;
  // Allow 1px breaks so slightly broken printed rules still count.
  let gap = 0;
  for (let x = 0; x < width; x++) {
    if (mask[y * width + x]) {
      run += 1 + gap;
      gap = 0;
    } else if (run > 0 && gap < 1) {
      gap++;
    } else {
      run = 0;
      gap = 0;
    }
    best = Math.max(best, run);
  }
  return best;
}

function splitPageZones(
  rules: PixelBox[],
  width: number,
  height: number
): { body: PixelBox; headerBand: PixelBox | null; footerBand: PixelBox | null } {
  const zone = height * EDGE_RULE_ZONE_FRACTION;
  const topRule = rules.filter((r) => r.y1 <= zone).pop();
  const bottomRule = rules.find((r) => r.y0 >= height - zone);
  const bodyTop = topRule ? topRule.y1 : 0;
  const bodyBottom = bottomRule ? bottomRule.y0 : height;
  return {
    body: { x0: 0, y0: bodyTop, x1: width, y1: bodyBottom },
    headerBand: topRule && topRule.y0 > 0 ? { x0: 0, y0: 0, x1: width, y1: topRule.y0 } : null,
    footerBand:
      bottomRule && bottomRule.y1 < height
        ? { x0: 0, y0: bottomRule.y1, x1: width, y1: height }
        : null,
  };
}

function isRuleLike(c: Component, width: number): boolean {
  const w = c.x1 - c.x0;
  const h = c.y1 - c.y0;
  return w > width * 0.25 && h < w * 0.05;
}

/** Text lines from the horizontal ink profile; merged lines are split at profile minima. */
export function findRowBands(mask: Uint8Array, width: number, body: PixelBox): PixelBox[] {
  const profile = horizontalProfile(mask, width, body);
  const raw: PixelBox[] = [];
  let start = -1;
  for (let i = 0; i <= profile.length; i++) {
    const inked = i < profile.length && profile[i] >= ROW_MIN_INK_PIXELS;
    if (inked && start < 0) start = i;
    if (!inked && start >= 0) {
      raw.push({ x0: body.x0, y0: body.y0 + start, x1: body.x1, y1: body.y0 + i });
      start = -1;
    }
  }

  const typical = median(raw.map((b) => b.y1 - b.y0));
  return raw
    .filter((b) => b.y1 - b.y0 >= typical * MIN_BAND_HEIGHT_RATIO)
    .flatMap((b) => splitTallBand(b, typical, profile, body.y0));
}

function horizontalProfile(mask: Uint8Array, width: number, body: PixelBox): Int32Array {
  const profile = new Int32Array(body.y1 - body.y0);
  for (let y = body.y0; y < body.y1; y++) {
    let sum = 0;
    for (let x = body.x0; x < body.x1; x++) sum += mask[y * width + x];
    profile[y - body.y0] = sum;
  }
  return profile;
}

function splitTallBand(band: PixelBox, typical: number, profile: Int32Array, offset: number): PixelBox[] {
  const h = band.y1 - band.y0;
  if (typical <= 0 || h < typical * SPLIT_BAND_HEIGHT_RATIO) return [band];
  const parts = Math.round(h / typical);
  const cuts: number[] = [];
  for (let k = 1; k < parts; k++) {
    const target = band.y0 + Math.round((h * k) / parts);
    cuts.push(lowestRowNear(profile, offset, target, Math.round(typical / 3)));
  }
  const edges = [band.y0, ...cuts, band.y1];
  return edges.slice(1).map((y1, i) => ({ ...band, y0: edges[i], y1 }));
}

function lowestRowNear(profile: Int32Array, offset: number, target: number, radius: number): number {
  let best = target;
  for (let y = target - radius; y <= target + radius; y++) {
    const i = y - offset;
    if (i >= 0 && i < profile.length && profile[i] < profile[best - offset]) best = y;
  }
  return best;
}

function splitBandContent(band: PixelBox, comps: Component[]): BandContent {
  const inBand = comps
    .filter((c) => centerY(c) >= band.y0 && centerY(c) < band.y1)
    .sort((a, b) => a.x0 - b.x0);
  const bandH = band.y1 - band.y0;
  const dots = inBand.filter((c) => isDotLike(c, band, bandH));
  const letters = inBand.filter((c) => !isDotSized(c, bandH));
  const runs = groupLeaderRuns(dots, letters, bandH)
    .map(trimRunToRhythm)
    .map((run) => releasePunctuation(run, letters, bandH))
    .filter(isLeaderRun);

  const leaderDots = new Set(runs.flat());
  const others = inBand.filter((c) => !leaderDots.has(c));
  const text = others.filter((c) => !isStrayDot(c, band, bandH, others));
  return { band, text, leaders: runs.map((run) => unionBox(run)) };
}

function isDotSized(c: Component, bandH: number): boolean {
  const maxSize = Math.max(2, Math.round(bandH * DOT_MAX_SIZE_RATIO));
  return c.x1 - c.x0 <= maxSize && c.y1 - c.y0 <= maxSize;
}

function isDotLike(c: Component, band: PixelBox, bandH: number): boolean {
  const onBaseline = centerY(c) >= band.y0 + bandH * DOT_BASELINE_RATIO;
  return isDotSized(c, bandH) && c.area >= DOT_MIN_AREA && onBaseline;
}

/**
 * Leader dots repeat with a steady pitch on one baseline, with nothing in between.
 * Fragments of thin italic letters are small too, but never that regular.
 */
function groupLeaderRuns(dots: Component[], letters: Component[], bandH: number): Component[][] {
  const minPitch = bandH * LEADER_MIN_PITCH_RATIO;
  const maxPitch = bandH * LEADER_MAX_PITCH_RATIO;
  const runs: Component[][] = [];
  let current: Component[] = [];

  for (const dot of dots) {
    const prev = current[current.length - 1];
    const joins =
      prev !== undefined &&
      dot.x0 - prev.x0 >= minPitch &&
      dot.x0 - prev.x0 <= maxPitch &&
      Math.abs(dot.y1 - prev.y1) <= LEADER_MAX_Y_SHIFT &&
      !letters.some((c) => centerX(c) > prev.x1 && centerX(c) < dot.x0);
    if (!joins && current.length > 0) {
      runs.push(current);
      current = [];
    }
    current.push(dot);
  }
  if (current.length > 0) runs.push(current);
  return runs.filter(isLeaderRun);
}

/** Drops dots at either end of a run that break its steady pitch or baseline. */
function trimRunToRhythm(run: Component[]): Component[] {
  if (run.length < 4) return run;
  const pitches = run.slice(1).map((d, i) => d.x0 - run[i].x0);
  const pitch = median(pitches);
  const baseline = median(run.map((d) => d.y1));
  const area = median(run.map((d) => d.area));
  const fits = (i: number): boolean =>
    Math.abs(run[i].y1 - baseline) <= LEADER_MAX_Y_SHIFT &&
    run[i].area <= area * 2 &&
    run[i].area >= area / 2 &&
    (i === 0 || Math.abs(run[i].x0 - run[i - 1].x0 - pitch) <= LEADER_PITCH_TOLERANCE) &&
    (i === run.length - 1 || Math.abs(run[i + 1].x0 - run[i].x0 - pitch) <= LEADER_PITCH_TOLERANCE);
  let start = 0;
  let end = run.length - 1;
  while (start < end && !fits(start)) start++;
  while (end > start && !fits(end)) end--;
  return run.slice(start, end + 1);
}

/** A first dot that hugs the letter before it is a full stop ("CO."), not leader. */
function releasePunctuation(run: Component[], letters: Component[], bandH: number): Component[] {
  const first = run[0];
  if (!first) return run;
  const maxGap = Math.max(2, bandH * PUNCTUATION_MAX_GAP_RATIO);
  const hugs = letters.some((l) => l.x1 <= first.x0 && first.x0 - l.x1 <= maxGap && l.y1 >= first.y0);
  return hugs ? run.slice(1) : run;
}

/**
 * Leftover baseline dots with no ink within a punctuation gap on either side
 * (broken leader ends). Fragments of thin italic letters always have a neighbour.
 */
function isStrayDot(c: Component, band: PixelBox, bandH: number, others: Component[]): boolean {
  if (!isDotLike(c, band, bandH)) return false;
  const maxGap = Math.max(2, bandH * PUNCTUATION_MAX_GAP_RATIO);
  return !others.some((o) => o !== c && horizontalGap(c, o) <= maxGap);
}

function horizontalGap(a: PixelBox, b: PixelBox): number {
  if (a.x1 <= b.x0) return b.x0 - a.x1;
  if (b.x1 <= a.x0) return a.x0 - b.x1;
  return 0;
}

function isLeaderRun(run: Component[]): boolean {
  if (run.length >= MIN_LEADER_DOTS) return true;
  return run.length === 2 && run.every((d) => d.area >= SHORT_LEADER_MIN_AREA);
}

/**
 * The Phone 1 | Phone 2 gutter: a (nearly) empty column near the middle of the page
 * with dense columns on both sides, because almost every row prints both phones there.
 */
export function findGutterX(contents: BandContent[], width: number): number {
  const coverage = columnCoverage(contents, width);
  const rowCount = Math.max(1, contents.length);
  const bandH = median(contents.map((c) => c.band.y1 - c.band.y0));
  const flank = Math.max(10, Math.round(bandH * GUTTER_FLANK_RATIO));
  const maxCovered = Math.max(1, rowCount * GUTTER_MAX_COVERAGE);

  const runs = emptyRuns(coverage, maxCovered, Math.floor(width * GUTTER_SEARCH_FROM), Math.ceil(width * GUTTER_SEARCH_TO));
  const candidates = runs
    .filter((run) => run.x1 - run.x0 >= MIN_GUTTER_WIDTH)
    .map((run) => {
      const left = meanDensity(coverage, run.x0 - flank, run.x0) / rowCount;
      const right = meanDensity(coverage, run.x1, run.x1 + flank) / rowCount;
      return { x: Math.round((run.x0 + run.x1) / 2), score: Math.min(left, right) };
    });
  if (candidates.length === 0) return Math.round(width / 2);

  // The phone gutter sits mid-page; other well-flanked gaps (e.g. before Phone 1) lie further out.
  const bestScore = Math.max(...candidates.map((c) => c.score));
  const centre = width / 2;
  return candidates
    .filter((c) => c.score >= bestScore * GUTTER_SCORE_TOLERANCE)
    .reduce((a, b) => (Math.abs(b.x - centre) < Math.abs(a.x - centre) ? b : a)).x;
}

function columnCoverage(contents: BandContent[], width: number): Int32Array {
  const coverage = new Int32Array(width);
  for (const { text } of contents) {
    const covered = new Uint8Array(width);
    for (const c of text) covered.fill(1, c.x0, c.x1);
    for (let x = 0; x < width; x++) coverage[x] += covered[x];
  }
  return coverage;
}

function emptyRuns(coverage: Int32Array, maxCovered: number, from: number, to: number): { x0: number; x1: number }[] {
  const runs: { x0: number; x1: number }[] = [];
  let start = -1;
  for (let x = from; x <= to; x++) {
    const empty = x < to && coverage[x] <= maxCovered;
    if (empty && start < 0) start = x;
    if (!empty && start >= 0) {
      runs.push({ x0: start, x1: x });
      start = -1;
    }
  }
  return runs;
}

function meanDensity(coverage: Int32Array, from: number, to: number): number {
  const a = Math.max(0, from);
  const b = Math.min(coverage.length, to);
  if (b <= a) return 0;
  let sum = 0;
  for (let x = a; x < b; x++) sum += coverage[x];
  return sum / (b - a);
}

/** Groups a band's letters into fields: a new segment starts at every leader run, the gutter, or a very wide gap. */
export function segmentBand(content: BandContent, gutterX: number): Segment[] {
  const bandH = content.band.y1 - content.band.y0;
  const bigGap = bandH * BIG_GAP_RATIO;
  const segments: Component[][] = [];

  for (const comp of content.text) {
    const current = segments[segments.length - 1];
    const prev = current?.[current.length - 1];
    const prevRight = prev ? Math.max(...current.map((c) => c.x1)) : 0;
    const split =
      !prev ||
      comp.x0 - prevRight > bigGap ||
      (prevRight <= gutterX && comp.x0 >= gutterX) ||
      content.leaders.some((l) => l.x0 >= prevRight - 2 && l.x0 < comp.x0);
    if (split) segments.push([comp]);
    else current.push(comp);
  }
  return segments.map(toSegment);
}

function toSegment(comps: Component[]): Segment {
  return { ...unionBox(comps), comps };
}

function estimatePhoneWidth(rows: Segment[][], gutterX: number): number {
  const widths = rows
    .map((segs) => segs.filter((s) => centerX(s) < gutterX).pop())
    .filter((s): s is Segment => s !== undefined)
    .map((s) => s.x1 - s.x0);
  return median(widths);
}

/** Splits a segment at `cutX`: components centred left of it go left. */
function splitSegmentAt(seg: Segment, cutX: number): [Segment | null, Segment | null] {
  const left = seg.comps.filter((c) => centerX(c) < cutX);
  const right = seg.comps.filter((c) => centerX(c) >= cutX);
  return [left.length ? toSegment(left) : null, right.length ? toSegment(right) : null];
}

function estimateLocationStart(rows: Segment[][], gutterX: number, phoneWidth: number): number | null {
  const starts = rows
    .map((segs) => segs.filter((s) => centerX(s) < gutterX))
    .map((left) => takePhoneFromRight(left, phoneWidth).rest)
    .filter((text) => text.length >= 2)
    .map((text) => text[1].x0);
  return starts.length >= 3 ? median(starts) : null;
}

function assignFields(band: PixelBox, segments: Segment[], columns: ColumnGuide): RowLayout | null {
  const { gutterX, phoneWidth } = columns;
  const left = segments.filter((s) => centerX(s) < gutterX);
  const right = segments.filter((s) => centerX(s) >= gutterX);
  if (left.length === 0) return null;

  const fields: Partial<Record<FieldKey, PixelBox>> = {};
  const { phone, rest } = takePhoneFromRight(left, phoneWidth);
  const leftText = rest.length === 1 ? splitNameFromLocation(rest[0], band, columns) : rest;
  if (phone) fields.phone1 = phone;
  if (leftText.length > 0) fields.companyName = leftText[0];
  if (leftText.length > 1) fields.officeLocation = unionBox(leftText.slice(1));

  const { phone: phone2, rest: routeSegs } = takePhoneFromLeft(right, gutterX, phoneWidth);
  if (phone2) fields.phone2 = phone2;
  if (routeSegs.length > 0) fields.routeArea = unionBox(routeSegs);

  return { band: bandFromFields(band, fields), fields };
}

/**
 * When no leader separated Company Name from Office Location, split at the
 * widest gap near the page's location column (ignoring stray dots).
 */
function splitNameFromLocation(seg: Segment, band: PixelBox, columns: ColumnGuide): Segment[] {
  const { locationStartX } = columns;
  if (locationStartX === null || seg.x1 <= locationStartX) return [seg];

  const bandH = band.y1 - band.y0;
  const pageWidth = columns.gutterX * 2;
  const from = locationStartX - pageWidth * LOCATION_SPLIT_BEFORE;
  const to = locationStartX + pageWidth * LOCATION_SPLIT_AFTER;
  const letters = seg.comps.filter((c) => !isDotLike(c, band, bandH));

  let best: { cut: number; gap: number } | null = null;
  for (let i = 1; i < letters.length; i++) {
    const prevRight = Math.max(...letters.slice(0, i).map((c) => c.x1));
    const gap = letters[i].x0 - prevRight;
    if (letters[i].x0 < from || letters[i].x0 > to) continue;
    if (!best || gap > best.gap) best = { cut: letters[i].x0, gap };
  }
  if (!best || best.gap < bandH * LOCATION_MIN_GAP_RATIO) return [seg];

  const [name, location] = splitSegmentAt(seg, best.cut);
  return [name, location].filter((s): s is Segment => s !== null);
}

function takePhoneFromRight(segs: Segment[], phoneWidth: number): { phone: Segment | null; rest: Segment[] } {
  const last = segs[segs.length - 1];
  const others = segs.slice(0, -1);
  if (phoneWidth <= 0 || last.x1 - last.x0 <= phoneWidth * MERGED_PHONE_RATIO) {
    return { phone: last, rest: others };
  }
  const [text, phone] = splitSegmentAt(last, last.x1 - phoneWidth * 1.05);
  return { phone, rest: text ? [...others, text] : others };
}

function takePhoneFromLeft(
  segs: Segment[],
  gutterX: number,
  phoneWidth: number
): { phone: Segment | null; rest: Segment[] } {
  const first = segs[0];
  if (!first || phoneWidth <= 0 || first.x0 - gutterX > phoneWidth * PHONE2_START_RATIO) {
    return { phone: null, rest: segs };
  }
  if (first.x1 - first.x0 <= phoneWidth * MERGED_PHONE_RATIO) {
    return { phone: first, rest: segs.slice(1) };
  }
  const [phone, text] = splitSegmentAt(first, first.x0 + phoneWidth * 1.05);
  return { phone, rest: text ? [text, ...segs.slice(1)] : segs.slice(1) };
}

function bandFromFields(band: PixelBox, fields: Partial<Record<FieldKey, PixelBox>>): PixelBox {
  const boxes = Object.values(fields).filter((b): b is PixelBox => b !== undefined);
  if (boxes.length === 0) return band;
  const u = unionBox(boxes);
  return { x0: u.x0, y0: Math.min(band.y0, u.y0), x1: u.x1, y1: Math.max(band.y1, u.y1) };
}
