// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/**
 * The whole pipeline lives here: parse → analyse → export.
 *
 * The worker keeps the authoritative copy of the geometry for the session. The
 * main thread gets its own copy purely to feed the GPU, so an export never has
 * to ship hundreds of megabytes back across the boundary — it just re-encodes
 * what it already holds.
 */

import { ParseError, parseMesh } from './mesh/parse';
import { analyse } from './mesh/analyse';
import { applyTransform, exportMesh } from './mesh/export';
import type { WorkerRequest, WorkerResponse } from './types';

let positions: Float32Array | null = null;

function post(message: WorkerResponse, transfer: Transferable[] = []): void {
  (self as unknown as Worker).postMessage(message, transfer);
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  try {
    if (request.kind === 'analyse') {
      handleAnalyse(request.id, request.buffer, request.filename);
    } else if (request.kind === 'export') {
      handleExport(request);
    }
  } catch (error) {
    post({
      kind: 'error',
      id: request.id,
      message:
        error instanceof ParseError
          ? error.message
          : error instanceof Error
            ? error.message
            : 'Something went wrong reading that file.',
    });
  }
};

function handleAnalyse(id: number, buffer: ArrayBuffer, filename: string): void {
  post({ kind: 'progress', id, stage: 'Reading the file', ratio: 0.02 });

  const parsed = parseMesh(new Uint8Array(buffer), filename, (ratio) => {
    post({ kind: 'progress', id, stage: 'Decoding triangles', ratio: 0.02 + ratio * 0.28 });
  });

  const analysis = analyse(parsed.positions, (stage, ratio) => {
    post({ kind: 'progress', id, stage, ratio: 0.3 + ratio * 0.68 });
  });

  positions = parsed.positions;

  // A copy for the renderer; the worker keeps the original so exports do not
  // need a round trip.
  const forRender = parsed.positions.slice();
  post(
    {
      kind: 'analysed',
      id,
      analysis,
      positions: forRender,
      format: parsed.format,
      declaredUnitMm: parsed.declaredUnitMm,
    },
    [forRender.buffer, analysis.problemLines.buffer],
  );
}

function handleExport(request: Extract<WorkerRequest, { kind: 'export' }>): void {
  if (!positions) {
    post({ kind: 'error', id: request.id, message: 'No model is loaded.' });
    return;
  }
  post({ kind: 'progress', id: request.id, stage: 'Applying transform', ratio: 0.3 });
  const transformed = applyTransform(positions, request.transform);
  post({ kind: 'progress', id: request.id, stage: 'Encoding', ratio: 0.6 });
  const result = exportMesh(transformed, request.format);
  post(
    {
      kind: 'exported',
      id: request.id,
      buffer: result.buffer,
      mime: result.mime,
      extension: result.extension,
    },
    [result.buffer],
  );
}
