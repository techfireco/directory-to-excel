import type { ExtractedPageResult } from '@shared/types';

export interface WorkerRequest {
  requestId: string;
  file: Blob;
  imageId: string;
  imageName: string;
}

export type WorkerResponse =
  | { type: 'progress'; requestId: string; message: string; fraction: number }
  | { type: 'result'; requestId: string; result: ExtractedPageResult }
  | { type: 'error'; requestId: string; error: string };
