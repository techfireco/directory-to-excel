import type { PixelBox } from './types';

export interface Component extends PixelBox {
  area: number;
}

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1];
const NEIGHBOR_DY = [-1, -1, -1, 0, 0, 1, 1, 1];

/** 8-connected ink components inside region (x1/y1 exclusive). */
export function labelComponents(
  mask: Uint8Array,
  width: number,
  region: PixelBox
): Component[] {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  const components: Component[] = [];

  for (let y = region.y0; y < region.y1; y++) {
    for (let x = region.x0; x < region.x1; x++) {
      const start = y * width + x;
      if (!mask[start] || visited[start]) continue;
      components.push(floodComponent(mask, width, region, start, visited, queue));
    }
  }
  return components;
}

function floodComponent(
  mask: Uint8Array,
  width: number,
  region: PixelBox,
  start: number,
  visited: Uint8Array,
  queue: Int32Array
): Component {
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  visited[start] = 1;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;

  while (head < tail) {
    const idx = queue[head++];
    const cx = idx % width;
    const cy = (idx - cx) / width;
    x0 = Math.min(x0, cx);
    x1 = Math.max(x1, cx);
    y0 = Math.min(y0, cy);
    y1 = Math.max(y1, cy);

    for (let k = 0; k < 8; k++) {
      const nx = cx + NEIGHBOR_DX[k];
      const ny = cy + NEIGHBOR_DY[k];
      if (nx < region.x0 || nx >= region.x1 || ny < region.y0 || ny >= region.y1) continue;
      const n = ny * width + nx;
      if (mask[n] && !visited[n]) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
  }
  return { x0, y0, x1: x1 + 1, y1: y1 + 1, area: tail };
}

export function unionBox(boxes: readonly PixelBox[]): PixelBox {
  if (boxes.length === 0) throw new Error('unionBox needs at least one box.');
  return boxes.reduce((acc, b) => ({
    x0: Math.min(acc.x0, b.x0),
    y0: Math.min(acc.y0, b.y0),
    x1: Math.max(acc.x1, b.x1),
    y1: Math.max(acc.y1, b.y1),
  }));
}

export function centerX(b: PixelBox): number {
  return (b.x0 + b.x1) / 2;
}

export function centerY(b: PixelBox): number {
  return (b.y0 + b.y1) / 2;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
