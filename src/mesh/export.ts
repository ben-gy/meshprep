// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/**
 * Re-encoding a triangle soup back out to disk, plus the scale/orientation
 * fix-ups that make a model printable.
 *
 * The indexed formats (OBJ, PLY, 3MF) are welded first. Writing a soup straight
 * out would triple the vertex count and produce a file that every downstream
 * tool then has to weld anyway — and for 3MF specifically an unwelded mesh is
 * not really a valid solid.
 */

import { zipSync, strToU8 } from 'fflate';
import type { ExportTransform, MeshFormat } from '../types';
import { computeBBox, diagonal, weld } from './analyse';

export interface ExportResult {
  buffer: ArrayBuffer;
  mime: string;
  extension: string;
}

const WELD_EPS_RATIO = 1e-5;

/**
 * Axis conversion, uniform scale, centring and plate-drop, in that order.
 *
 * Order matters: rotating after centring would move the model off the plate
 * again, and scaling after centring would push it off-centre proportionally.
 */
export function applyTransform(positions: Float32Array, t: ExportTransform): Float32Array {
  const out = new Float32Array(positions.length);
  const s = t.scale;

  if (t.yUpToZUp) {
    // Y-up (the convention in OBJ and most DCC tools) to Z-up (the convention
    // in every slicer): the old Y becomes the new Z, and the old Z becomes the
    // new -Y, which is a right-handed rotation about X.
    for (let i = 0; i < positions.length; i += 3) {
      out[i] = positions[i] * s;
      out[i + 1] = -positions[i + 2] * s;
      out[i + 2] = positions[i + 1] * s;
    }
  } else {
    for (let i = 0; i < positions.length; i++) out[i] = positions[i] * s;
  }

  if (!t.center && !t.dropToPlate) return out;

  const bbox = computeBBox(out);
  const dx = t.center ? -(bbox.min[0] + bbox.max[0]) / 2 : 0;
  const dy = t.center ? -(bbox.min[1] + bbox.max[1]) / 2 : 0;
  let dz = t.center ? -(bbox.min[2] + bbox.max[2]) / 2 : 0;
  if (t.dropToPlate) dz = -bbox.min[2];

  if (dx !== 0 || dy !== 0 || dz !== 0) {
    for (let i = 0; i < out.length; i += 3) {
      out[i] += dx;
      out[i + 1] += dy;
      out[i + 2] += dz;
    }
  }
  return out;
}

export function exportMesh(positions: Float32Array, format: MeshFormat): ExportResult {
  switch (format) {
    case 'stl':
      return { buffer: writeStlBinary(positions), mime: 'model/stl', extension: 'stl' };
    case 'stla':
      return { buffer: toBuffer(writeStlAscii(positions)), mime: 'model/stl', extension: 'stl' };
    case 'obj':
      return { buffer: toBuffer(writeObj(positions)), mime: 'model/obj', extension: 'obj' };
    case 'ply':
      return { buffer: toBuffer(writePly(positions)), mime: 'application/octet-stream', extension: 'ply' };
    case '3mf':
      return {
        buffer: write3mf(positions),
        mime: 'model/3mf',
        extension: '3mf',
      };
  }
}

function toBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Six decimals is a nanometre at print scale, and keeps ASCII files readable. */
function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? '0' : String(r);
}

function faceNormal(p: Float32Array, i: number): [number, number, number] {
  const ux = p[i + 3] - p[i];
  const uy = p[i + 4] - p[i + 1];
  const uz = p[i + 5] - p[i + 2];
  const vx = p[i + 6] - p[i];
  const vy = p[i + 7] - p[i + 1];
  const vz = p[i + 8] - p[i + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  return len > 0 ? [nx / len, ny / len, nz / len] : [0, 0, 0];
}

/* ─────────────────────────────── writers ────────────────────────────── */

export function writeStlBinary(positions: Float32Array): ArrayBuffer {
  const count = Math.floor(positions.length / 9);
  const buffer = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buffer);
  const header = 'Meshprep — meshprep.benrichardson.dev';
  for (let i = 0; i < Math.min(header.length, 79); i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, count, true);

  let o = 84;
  for (let t = 0; t < count; t++) {
    const i = t * 9;
    const [nx, ny, nz] = faceNormal(positions, i);
    dv.setFloat32(o, nx, true);
    dv.setFloat32(o + 4, ny, true);
    dv.setFloat32(o + 8, nz, true);
    o += 12;
    for (let k = 0; k < 9; k++) {
      dv.setFloat32(o, positions[i + k], true);
      o += 4;
    }
    dv.setUint16(o, 0, true);
    o += 2;
  }
  return buffer;
}

export function writeStlAscii(positions: Float32Array): string {
  const parts: string[] = ['solid meshprep\n'];
  for (let i = 0; i < positions.length; i += 9) {
    const [nx, ny, nz] = faceNormal(positions, i);
    parts.push(`facet normal ${fmt(nx)} ${fmt(ny)} ${fmt(nz)}\nouter loop\n`);
    for (let k = 0; k < 9; k += 3) {
      parts.push(`vertex ${fmt(positions[i + k])} ${fmt(positions[i + k + 1])} ${fmt(positions[i + k + 2])}\n`);
    }
    parts.push('endloop\nendfacet\n');
  }
  parts.push('endsolid meshprep\n');
  return parts.join('');
}

function weldForExport(positions: Float32Array) {
  const diag = diagonal(computeBBox(positions));
  return weld(positions, Math.max(diag * WELD_EPS_RATIO, 1e-9));
}

export function writeObj(positions: Float32Array): string {
  const { positions: verts, indices, count } = weldForExport(positions);
  const parts: string[] = ['# Generated by Meshprep — meshprep.benrichardson.dev\n'];
  for (let i = 0; i < count; i++) {
    parts.push(`v ${fmt(verts[i * 3])} ${fmt(verts[i * 3 + 1])} ${fmt(verts[i * 3 + 2])}\n`);
  }
  for (let i = 0; i < indices.length; i += 3) {
    parts.push(`f ${indices[i] + 1} ${indices[i + 1] + 1} ${indices[i + 2] + 1}\n`);
  }
  return parts.join('');
}

export function writePly(positions: Float32Array): string {
  const { positions: verts, indices, count } = weldForExport(positions);
  const faces = indices.length / 3;
  const parts: string[] = [
    'ply\nformat ascii 1.0\ncomment Generated by Meshprep\n',
    `element vertex ${count}\nproperty float x\nproperty float y\nproperty float z\n`,
    `element face ${faces}\nproperty list uchar int vertex_indices\nend_header\n`,
  ];
  for (let i = 0; i < count; i++) {
    parts.push(`${fmt(verts[i * 3])} ${fmt(verts[i * 3 + 1])} ${fmt(verts[i * 3 + 2])}\n`);
  }
  for (let i = 0; i < indices.length; i += 3) {
    parts.push(`3 ${indices[i]} ${indices[i + 1]} ${indices[i + 2]}\n`);
  }
  return parts.join('');
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

export function build3mfModel(positions: Float32Array): string {
  const { positions: verts, indices, count } = weldForExport(positions);
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    '<resources><object id="1" type="model"><mesh><vertices>',
  ];
  for (let i = 0; i < count; i++) {
    parts.push(
      `<vertex x="${fmt(verts[i * 3])}" y="${fmt(verts[i * 3 + 1])}" z="${fmt(verts[i * 3 + 2])}"/>`,
    );
  }
  parts.push('</vertices><triangles>');
  for (let i = 0; i < indices.length; i += 3) {
    parts.push(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>`);
  }
  parts.push('</triangles></mesh></object></resources><build><item objectid="1"/></build></model>');
  return parts.join('');
}

export function write3mf(positions: Float32Array): ArrayBuffer {
  const zipped = zipSync(
    {
      '[Content_Types].xml': strToU8(CONTENT_TYPES),
      '_rels/.rels': strToU8(RELS),
      '3D/3dmodel.model': strToU8(build3mfModel(positions)),
    },
    { level: 6 },
  );
  return zipped.buffer.slice(
    zipped.byteOffset,
    zipped.byteOffset + zipped.byteLength,
  ) as ArrayBuffer;
}
