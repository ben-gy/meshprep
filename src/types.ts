// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/** Shared types for the mesh pipeline. */

export type MeshFormat = 'stl' | 'stla' | 'obj' | 'ply' | '3mf';

/** Result of decoding a file into a flat triangle soup. */
export interface ParsedMesh {
  /** 9 floats per triangle: x,y,z per corner. Never indexed. */
  positions: Float32Array;
  format: MeshFormat;
  /**
   * Millimetres per file unit, when the format states it (3MF does; STL, OBJ
   * and PLY do not and report 0, meaning "unknown — ask the user").
   */
  declaredUnitMm: number;
}

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface BBox {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

/** Everything the report panel needs, computed once in the worker. */
export interface Analysis {
  triangles: number;
  /** Distinct corners after welding. */
  vertices: number;
  /** Corners before welding — 3 × triangles for a soup format. */
  rawVertices: number;
  bbox: BBox;
  /** Enclosed volume in file units³. Absolute value. */
  volume: number;
  /** Signed volume — negative means the surface normals point inward. */
  signedVolume: number;
  /** Total surface area in file units². */
  area: number;
  /** Edges used by exactly one triangle: the mesh has holes. */
  boundaryEdges: number;
  /** Edges used by three or more triangles. */
  nonManifoldEdges: number;
  /** Edges whose two triangles wind the same way — inconsistent orientation. */
  flippedEdges: number;
  /** Triangles with zero area or a repeated corner. */
  degenerate: number;
  /** Triangles repeating an existing corner triple. */
  duplicateTriangles: number;
  /** Connected components. More than one means separate loose bodies. */
  shells: number;
  watertight: boolean;
  inverted: boolean;
  /** Line-list vertex pairs (6 floats per edge) for the red overlay. */
  problemLines: Float32Array;
  /** True when problemLines was capped to keep the GPU buffer sane. */
  problemLinesTruncated: boolean;
}

export type WorkerRequest =
  | { kind: 'analyse'; id: number; buffer: ArrayBuffer; filename: string }
  | {
      kind: 'export';
      id: number;
      format: MeshFormat;
      transform: ExportTransform;
    };

export interface ExportTransform {
  /** Uniform scale applied to every vertex (unit conversion × user scale). */
  scale: number;
  center: boolean;
  dropToPlate: boolean;
  yUpToZUp: boolean;
}

export type WorkerResponse =
  | { kind: 'progress'; id: number; stage: string; ratio: number }
  | {
      kind: 'analysed';
      id: number;
      analysis: Analysis;
      positions: Float32Array;
      format: MeshFormat;
      declaredUnitMm: number;
    }
  | { kind: 'exported'; id: number; buffer: ArrayBuffer; mime: string; extension: string }
  | { kind: 'error'; id: number; message: string };
