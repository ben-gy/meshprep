// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/**
 * A demo model, generated rather than downloaded — a fetch for sample geometry
 * would undercut the promise that the tool makes no network calls.
 *
 * It is a sphere with a patch of triangles missing, so the report has something
 * real to fail on and the red open-edge ring has somewhere to appear. Encoded as
 * a binary STL so it travels the identical path as a dropped file, sniffing and
 * all — the sample exercises the real pipeline, not a shortcut into it.
 */

import { writeStlBinary } from './mesh/export';

export function buildSampleStl(): ArrayBuffer {
  const radius = 20;
  const stacks = 24;
  const slices = 48;
  const tris: number[] = [];

  const point = (i: number, j: number): [number, number, number] => {
    const theta = (i / stacks) * Math.PI;
    const phi = (j / slices) * Math.PI * 2;
    return [
      radius * Math.sin(theta) * Math.cos(phi),
      radius * Math.sin(theta) * Math.sin(phi),
      radius * Math.cos(theta),
    ];
  };

  for (let i = 0; i < stacks; i++) {
    for (let j = 0; j < slices; j++) {
      // The bite taken out of the upper shoulder.
      if (i >= 5 && i < 9 && j >= 6 && j < 12) continue;

      const a = point(i, j);
      const b = point(i + 1, j);
      const c = point(i + 1, j + 1);
      const d = point(i, j + 1);

      // The poles collapse to a point, so one triangle of each cap quad is
      // degenerate and is skipped rather than written out as a zero-area face.
      if (i < stacks - 1) tris.push(...a, ...b, ...c);
      if (i > 0) tris.push(...a, ...c, ...d);
    }
  }

  return writeStlBinary(Float32Array.from(tris));
}

export const SAMPLE_FILENAME = 'sample-sphere-with-hole.stl';
