// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/**
 * Mesh topology and measurement.
 *
 * The whole printability verdict rests on one idea: in a solid object, every
 * edge is shared by exactly two triangles. An edge used once is a hole; an edge
 * used three or more times means the surface branches, which no slicer can
 * resolve into "inside" and "outside".
 *
 * That test is only meaningful after welding, because STL — the dominant format
 * in 3D printing — has no notion of a shared corner. It stores each triangle's
 * three corners independently, so a perfectly solid cube arrives as 36 loose
 * points and *every* edge looks like a boundary until coincident corners are
 * merged back together.
 */

import type { Analysis, BBox } from '../types';

/**
 * Welding tolerance as a fraction of the bounding-box diagonal. 1e-5 of a 100mm
 * part is a micron — far below any printer's resolution, so anything that close
 * is the same point, while genuinely distinct geometry is never merged.
 */
const WELD_EPS_RATIO = 1e-5;

/** Above this, the red overlay stops being informative and starts being a fog. */
const MAX_PROBLEM_EDGES = 120_000;

export interface WeldResult {
  /** Unique positions, 3 floats each. */
  positions: Float32Array;
  /** 3 indices per triangle, into `positions`. */
  indices: Uint32Array;
  count: number;
}

export function computeBBox(positions: Float32Array): BBox {
  if (positions.length === 0) {
    return { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}

export function diagonal(bbox: BBox): number {
  const [x, y, z] = bbox.size;
  return Math.sqrt(x * x + y * y + z * z);
}

/**
 * Merge coincident corners onto a spatial hash grid.
 *
 * The subtlety is cell boundaries: two corners a nanometre apart can still land
 * in different cells, which would leave a solid mesh looking full of holes. So a
 * corner sitting within a quarter-cell of a boundary also probes the neighbour
 * on that axis. Two corners that straddle a boundary are *both*, by definition,
 * near it, so they always find each other — while a corner comfortably inside
 * its cell (the overwhelming majority) still costs exactly one lookup.
 */
export function weld(positions: Float32Array, eps: number): WeldResult {
  const n = positions.length / 3;
  const indices = new Uint32Array(n);
  const out = new Float32Array(positions.length);
  const buckets = new Map<number, number[]>();
  const inv = 1 / eps;
  const epsSq = eps * eps;
  let count = 0;

  // Reused across iterations so the hot loop allocates nothing.
  const cells = new Int32Array(24); // up to 8 candidate cells × 3 axes
  const base = new Int32Array(3);
  const alt = new Int32Array(3);
  const hasAlt = new Uint8Array(3);

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    for (let a = 0; a < 3; a++) {
      const f = positions[i * 3 + a] * inv;
      const b = Math.round(f);
      base[a] = b;
      const d = f - b;
      if (d > 0.25) {
        alt[a] = b + 1;
        hasAlt[a] = 1;
      } else if (d < -0.25) {
        alt[a] = b - 1;
        hasAlt[a] = 1;
      } else {
        hasAlt[a] = 0;
      }
    }

    const combos = 1 << (hasAlt[0] + hasAlt[1] + hasAlt[2]);
    let cellCount = 0;
    for (let c = 0; c < combos; c++) {
      let bit = 0;
      for (let a = 0; a < 3; a++) {
        if (hasAlt[a]) {
          cells[cellCount * 3 + a] = (c >> bit) & 1 ? alt[a] : base[a];
          bit++;
        } else {
          cells[cellCount * 3 + a] = base[a];
        }
      }
      cellCount++;
    }

    let found = -1;
    for (let c = 0; c < cellCount && found < 0; c++) {
      const key = hashCell(cells[c * 3], cells[c * 3 + 1], cells[c * 3 + 2]);
      const bucket = buckets.get(key);
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const v = bucket[k];
        const dx = out[v * 3] - x;
        const dy = out[v * 3 + 1] - y;
        const dz = out[v * 3 + 2] - z;
        if (dx * dx + dy * dy + dz * dz <= epsSq) {
          found = v;
          break;
        }
      }
    }

    if (found < 0) {
      found = count++;
      out[found * 3] = x;
      out[found * 3 + 1] = y;
      out[found * 3 + 2] = z;
      const key = hashCell(base[0], base[1], base[2]);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(found);
      else buckets.set(key, [found]);
    }
    indices[i] = found;
  }

  return { positions: out.subarray(0, count * 3), indices, count };
}

function hashCell(ix: number, iy: number, iz: number): number {
  return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) | 0;
}

/**
 * Enclosed volume via the divergence theorem: each triangle forms a tetrahedron
 * with the origin, and the signed volumes cancel everywhere except the interior.
 * Correct regardless of where the origin sits relative to the mesh, and the sign
 * tells us whether the surface is wound outward or inward.
 */
export function signedVolume(positions: Float32Array): number {
  let total = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const ax = positions[i];
    const ay = positions[i + 1];
    const az = positions[i + 2];
    const bx = positions[i + 3];
    const by = positions[i + 4];
    const bz = positions[i + 5];
    const cx = positions[i + 6];
    const cy = positions[i + 7];
    const cz = positions[i + 8];
    total +=
      ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return total / 6;
}

export function surfaceArea(positions: Float32Array): number {
  let total = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const ux = positions[i + 3] - positions[i];
    const uy = positions[i + 4] - positions[i + 1];
    const uz = positions[i + 5] - positions[i + 2];
    const vx = positions[i + 6] - positions[i];
    const vy = positions[i + 7] - positions[i + 1];
    const vz = positions[i + 8] - positions[i + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    total += Math.sqrt(nx * nx + ny * ny + nz * nz);
  }
  return total / 2;
}

/** Disjoint-set with path halving — counts loose bodies in one pass. */
class UnionFind {
  private parent: Uint32Array;

  constructor(size: number) {
    this.parent = new Uint32Array(size);
    for (let i = 0; i < size; i++) this.parent[i] = i;
  }

  find(a: number): number {
    let x = a;
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[rb] = ra;
  }
}

export function analyse(
  positions: Float32Array,
  onProgress?: (stage: string, ratio: number) => void,
): Analysis {
  const triangles = positions.length / 9;
  const bbox = computeBBox(positions);
  const diag = diagonal(bbox);
  const eps = Math.max(diag * WELD_EPS_RATIO, 1e-9);

  onProgress?.('Welding vertices', 0.35);
  const welded = weld(positions, eps);
  const idx = welded.indices;

  onProgress?.('Measuring volume', 0.55);
  const signed = signedVolume(positions);
  const area = surfaceArea(positions);

  onProgress?.('Building edge topology', 0.7);

  // Edge key packs two vertex indices into one number. 2^26 vertices is ~67
  // million — far beyond any mesh a browser can hold — and the product stays
  // inside the 2^53 integer range where JS numbers are exact.
  const KEY_SHIFT = 67_108_864; // 2^26
  const useNumericKeys = welded.count < KEY_SHIFT;
  if (!useNumericKeys) {
    throw new Error('This mesh has more unique vertices than Meshprep can index.');
  }

  const edgeCount = new Map<number, number>();
  const edgeBalance = new Map<number, number>();
  const uf = new UnionFind(welded.count);

  let degenerate = 0;
  // Keyed by the two lowest corner indices, holding the third. Exact (no
  // hashing) and numeric, so it stays cheap on multi-million-triangle meshes
  // where a string key per face would dominate the whole analysis.
  const triSeen = new Map<number, number[]>();
  let duplicateTriangles = 0;

  for (let t = 0; t < triangles; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];

    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }

    // Sorted corner triple identifies a repeated face regardless of winding.
    const s0 = Math.min(a, b, c);
    const s2 = Math.max(a, b, c);
    const s1 = a + b + c - s0 - s2;
    const triKey = s0 * KEY_SHIFT + s1;
    const seen = triSeen.get(triKey);
    if (!seen) triSeen.set(triKey, [s2]);
    else if (seen.includes(s2)) duplicateTriangles++;
    else seen.push(s2);

    uf.union(a, b);
    uf.union(b, c);

    addEdge(edgeCount, edgeBalance, a, b, KEY_SHIFT);
    addEdge(edgeCount, edgeBalance, b, c, KEY_SHIFT);
    addEdge(edgeCount, edgeBalance, c, a, KEY_SHIFT);

    if (onProgress && t % 200_000 === 0) onProgress('Building edge topology', 0.7 + (t / triangles) * 0.2);
  }

  onProgress?.('Counting shells', 0.92);

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let flippedEdges = 0;
  const problem: number[] = [];
  let truncated = false;

  for (const [key, count] of edgeCount) {
    const isBoundary = count === 1;
    const isNonManifold = count > 2;
    if (count === 2 && edgeBalance.get(key) !== 0) flippedEdges++;
    if (!isBoundary && !isNonManifold) continue;

    if (isBoundary) boundaryEdges++;
    else nonManifoldEdges++;

    if (problem.length < MAX_PROBLEM_EDGES * 6) {
      const a = Math.floor(key / KEY_SHIFT);
      const b = key - a * KEY_SHIFT;
      problem.push(
        welded.positions[a * 3],
        welded.positions[a * 3 + 1],
        welded.positions[a * 3 + 2],
        welded.positions[b * 3],
        welded.positions[b * 3 + 1],
        welded.positions[b * 3 + 2],
      );
    } else {
      truncated = true;
    }
  }

  // Only count components that actually carry a triangle; welding can leave
  // isolated points behind when a file contains degenerate faces.
  const roots = new Set<number>();
  for (let t = 0; t < triangles; t++) {
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    roots.add(uf.find(a));
  }

  const watertight = boundaryEdges === 0 && nonManifoldEdges === 0;
  onProgress?.('Done', 1);

  return {
    triangles,
    vertices: welded.count,
    rawVertices: positions.length / 3,
    bbox,
    volume: Math.abs(signed),
    signedVolume: signed,
    area,
    boundaryEdges,
    nonManifoldEdges,
    flippedEdges,
    degenerate,
    duplicateTriangles,
    shells: roots.size,
    watertight,
    inverted: watertight && signed < 0,
    problemLines: Float32Array.from(problem),
    problemLinesTruncated: truncated,
  };
}

function addEdge(
  counts: Map<number, number>,
  balance: Map<number, number>,
  u: number,
  v: number,
  shift: number,
): void {
  const lo = u < v ? u : v;
  const hi = u < v ? v : u;
  const key = lo * shift + hi;
  counts.set(key, (counts.get(key) ?? 0) + 1);
  // A consistently wound pair traverses the edge once in each direction, so the
  // two contributions cancel. A non-zero balance means neighbouring faces
  // disagree about which side is outside.
  balance.set(key, (balance.get(key) ?? 0) + (u < v ? 1 : -1));
}
