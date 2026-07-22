// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Ben Richardson — https://benrichardson.dev
// Additional terms under AGPL-3.0 section 7(b) apply; see ADDITIONAL-TERMS.md.
/**
 * First-party parsers for STL (binary + ASCII), OBJ, PLY (ASCII + binary) and
 * 3MF.
 *
 * These are hand-written rather than pulled from a library for one hard reason:
 * the whole pipeline runs inside a Web Worker, and a worker has no `DOMParser`.
 * Every off-the-shelf 3MF reader assumes one. Writing all four keeps the parsing
 * in the worker where it belongs, and keeps the bundle small enough that the
 * tool loads instantly.
 *
 * Every parser returns the same thing: a flat triangle soup, 9 floats per
 * triangle. Indexing is rebuilt later by the welder in `analyse.ts`, which has
 * to run anyway — the index arrays that OBJ/PLY/3MF ship with are not
 * trustworthy for topology, because a file can (and often does) repeat the same
 * coordinate under several different indices.
 */

import { unzipSync } from 'fflate';
import type { MeshFormat, ParsedMesh } from '../types';

/** Grow-as-you-go Float32Array; avoids `number[]` boxing on huge meshes. */
export class FloatBuffer {
  private data: Float32Array;
  private len = 0;

  constructor(initial = 4096) {
    this.data = new Float32Array(Math.max(initial, 16));
  }

  push3(x: number, y: number, z: number): void {
    if (this.len + 3 > this.data.length) this.grow(this.len + 3);
    this.data[this.len++] = x;
    this.data[this.len++] = y;
    this.data[this.len++] = z;
  }

  private grow(need: number): void {
    let cap = this.data.length * 2;
    while (cap < need) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.data.subarray(0, this.len));
    this.data = next;
  }

  get length(): number {
    return this.len;
  }

  /**
   * The live backing store, not a copy. Only safe for reads of indices below
   * `length`, and only until the next `push3` reallocates — which is exactly the
   * access pattern the OBJ face loop needs, where copying per lookup would turn
   * a linear parse quadratic.
   */
  ref(): Float32Array {
    return this.data;
  }

  toFloat32Array(): Float32Array {
    return this.data.slice(0, this.len);
  }
}

export class ParseError extends Error {}

/* ────────────────────────────── detection ───────────────────────────── */

/**
 * Work out the format from the bytes, falling back to the extension.
 *
 * Sniffing beats the extension here: a great many "ASCII STL" files in the wild
 * are actually binary, and binary STL is legally allowed to begin with the word
 * `solid`, which is precisely what an ASCII STL starts with. The only reliable
 * test is arithmetic — a binary STL's length is exactly 84 + 50 × triangles.
 */
export function detectFormat(bytes: Uint8Array, filename = ''): MeshFormat {
  const ext = filename.toLowerCase().split('.').pop() ?? '';

  if (isBinaryStl(bytes)) return 'stl';

  const head = asciiHead(bytes, 512).trimStart();
  if (head.startsWith('ply')) return 'ply';
  if (/^solid\b/i.test(head)) return 'stla';
  // ZIP local file header — 3MF is a ZIP container.
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return '3mf';
  if (/^(#|v\s|vn\s|vt\s|o\s|g\s|mtllib\b|usemtl\b)/m.test(head)) return 'obj';

  if (ext === 'stl') return 'stla';
  if (ext === 'obj') return 'obj';
  if (ext === 'ply') return 'ply';
  if (ext === '3mf') return '3mf';

  throw new ParseError(
    'That does not look like an STL, OBJ, PLY or 3MF file. Check the file opens in your slicer first.',
  );
}

function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(80, true);
  return count > 0 && 84 + count * 50 === bytes.length;
}

function asciiHead(bytes: Uint8Array, n: number): string {
  const slice = bytes.subarray(0, Math.min(n, bytes.length));
  let s = '';
  for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
  return s;
}

/* ──────────────────────────────── entry ─────────────────────────────── */

export function parseMesh(
  bytes: Uint8Array,
  filename = '',
  onProgress?: (ratio: number) => void,
): ParsedMesh {
  const format = detectFormat(bytes, filename);
  let positions: Float32Array;
  let declaredUnitMm = 0;

  switch (format) {
    case 'stl':
      positions = parseStlBinary(bytes, onProgress);
      break;
    case 'stla':
      positions = parseStlAscii(decodeText(bytes), onProgress);
      break;
    case 'obj':
      positions = parseObj(decodeText(bytes), onProgress);
      break;
    case 'ply':
      positions = parsePly(bytes, onProgress);
      break;
    case '3mf': {
      const result = parse3mf(bytes, onProgress);
      positions = result.positions;
      declaredUnitMm = result.unitMm;
      break;
    }
  }

  if (positions.length === 0) {
    throw new ParseError('That file parsed cleanly but contains no triangles.');
  }
  if (positions.length % 9 !== 0) {
    throw new ParseError('The triangle data in that file is truncated.');
  }
  return { positions, format, declaredUnitMm };
}

function decodeText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/* ───────────────────────────────── STL ──────────────────────────────── */

export function parseStlBinary(bytes: Uint8Array, onProgress?: (r: number) => void): Float32Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(80, true);
  if (84 + count * 50 !== bytes.length) {
    throw new ParseError('This binary STL is truncated — the triangle count does not match its size.');
  }

  const out = new Float32Array(count * 9);
  let offset = 84;
  let w = 0;
  const step = Math.max(1, Math.floor(count / 50));

  for (let i = 0; i < count; i++) {
    offset += 12; // the per-facet normal is advisory and frequently wrong; recomputed later
    for (let j = 0; j < 9; j++) {
      out[w++] = dv.getFloat32(offset, true);
      offset += 4;
    }
    offset += 2; // attribute byte count
    if (onProgress && i % step === 0) onProgress(i / count);
  }
  return out;
}

export function parseStlAscii(text: string, onProgress?: (r: number) => void): Float32Array {
  const buf = new FloatBuffer(4096);
  // Deliberately tolerant: some exporters emit `vertex 1,2,3` or extra
  // whitespace, and a few omit `outer loop` entirely.
  const re = /vertex\s+(-?[\d.eE+-]+)[\s,]+(-?[\d.eE+-]+)[\s,]+(-?[\d.eE+-]+)/g;
  let m: RegExpExecArray | null;
  let seen = 0;

  while ((m = re.exec(text)) !== null) {
    buf.push3(Number(m[1]), Number(m[2]), Number(m[3]));
    if (onProgress && ++seen % 30000 === 0) onProgress(m.index / text.length);
  }

  if (buf.length === 0) throw new ParseError('No vertices found in this ASCII STL.');
  if (buf.length % 9 !== 0) {
    throw new ParseError('This ASCII STL ends mid-triangle — the file is incomplete.');
  }
  return buf.toFloat32Array();
}

/* ───────────────────────────────── OBJ ──────────────────────────────── */

export function parseObj(text: string, onProgress?: (r: number) => void): Float32Array {
  const verts = new FloatBuffer(4096);
  const out = new FloatBuffer(4096);
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Cheap pre-check before the split: OBJ files are mostly `v` and `f` lines
    // and this loop runs millions of times.
    const c = line.charCodeAt(0);
    if (c !== 118 /* v */ && c !== 102 /* f */) continue;

    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'v') {
      verts.push3(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (parts[0] === 'f' && parts.length >= 4) {
      const total = verts.length / 3;
      const idx: number[] = [];
      for (let p = 1; p < parts.length; p++) {
        const token = parts[p].split('/')[0];
        if (!token) continue;
        let n = parseInt(token, 10);
        if (Number.isNaN(n)) continue;
        // OBJ indices are 1-based; negatives count back from the end.
        n = n < 0 ? total + n : n - 1;
        if (n >= 0 && n < total) idx.push(n);
      }
      // Fan-triangulate n-gons. Non-planar quads are the common case in OBJ
      // exports and a fan is what every consumer does with them.
      for (let k = 2; k < idx.length; k++) {
        pushVertex(out, verts, idx[0]);
        pushVertex(out, verts, idx[k - 1]);
        pushVertex(out, verts, idx[k]);
      }
    }

    if (onProgress && i % 50000 === 0) onProgress(i / lines.length);
  }

  if (out.length === 0) throw new ParseError('No faces found in this OBJ file.');
  return out.toFloat32Array();
}

function pushVertex(out: FloatBuffer, verts: FloatBuffer, index: number): void {
  const src = verts.ref();
  const o = index * 3;
  out.push3(src[o], src[o + 1], src[o + 2]);
}

/* ───────────────────────────────── PLY ──────────────────────────────── */

interface PlyProperty {
  name: string;
  type: string;
  isList: boolean;
  countType?: string;
}

interface PlyElement {
  name: string;
  count: number;
  properties: PlyProperty[];
}

export function parsePly(bytes: Uint8Array, onProgress?: (r: number) => void): Float32Array {
  const headerText = asciiHead(bytes, Math.min(bytes.length, 65536));
  const endMatch = /end_header\s*?\r?\n/.exec(headerText);
  if (!endMatch) throw new ParseError('This PLY file has no readable header.');

  const bodyOffset = endMatch.index + endMatch[0].length;
  const headerLines = headerText.slice(0, endMatch.index).split(/\r?\n/);

  let format = '';
  const elements: PlyElement[] = [];
  for (const raw of headerLines) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === 'format') {
      format = parts[1];
    } else if (parts[0] === 'element') {
      elements.push({ name: parts[1], count: parseInt(parts[2], 10), properties: [] });
    } else if (parts[0] === 'property' && elements.length) {
      const el = elements[elements.length - 1];
      if (parts[1] === 'list') {
        el.properties.push({ name: parts[4], type: parts[3], isList: true, countType: parts[2] });
      } else {
        el.properties.push({ name: parts[2], type: parts[1], isList: false });
      }
    }
  }

  if (!elements.some((e) => e.name === 'vertex')) {
    throw new ParseError('This PLY file declares no vertex element.');
  }
  if (!elements.some((e) => e.name === 'face')) {
    throw new ParseError('This PLY file declares no faces — it is a point cloud, not a mesh.');
  }

  if (format === 'ascii') {
    return plyAscii(decodeText(bytes.subarray(bodyOffset)), elements, onProgress);
  }
  if (format === 'binary_little_endian' || format === 'binary_big_endian') {
    return plyBinary(bytes, bodyOffset, elements, format === 'binary_big_endian', onProgress);
  }
  throw new ParseError(`Unsupported PLY format "${format || 'unknown'}".`);
}

function plyAscii(
  body: string,
  elements: PlyElement[],
  onProgress?: (r: number) => void,
): Float32Array {
  const tokens = body.split(/\s+/).filter((t) => t.length > 0);
  let cursor = 0;
  const next = () => Number(tokens[cursor++]);

  let vertices = new Float32Array(0);
  const out = new FloatBuffer(4096);

  for (const el of elements) {
    if (el.name === 'vertex') {
      const xi = el.properties.findIndex((p) => p.name === 'x');
      const yi = el.properties.findIndex((p) => p.name === 'y');
      const zi = el.properties.findIndex((p) => p.name === 'z');
      if (xi < 0 || yi < 0 || zi < 0) throw new ParseError('PLY vertices are missing x/y/z.');
      vertices = new Float32Array(el.count * 3);
      for (let i = 0; i < el.count; i++) {
        const row: number[] = [];
        for (let p = 0; p < el.properties.length; p++) row.push(next());
        vertices[i * 3] = row[xi];
        vertices[i * 3 + 1] = row[yi];
        vertices[i * 3 + 2] = row[zi];
        if (onProgress && i % 50000 === 0) onProgress((i / el.count) * 0.5);
      }
    } else if (el.name === 'face') {
      for (let i = 0; i < el.count; i++) {
        for (const prop of el.properties) {
          if (!prop.isList) {
            next();
            continue;
          }
          const n = next();
          const idx: number[] = [];
          for (let k = 0; k < n; k++) idx.push(next());
          if (prop.name === 'vertex_indices' || prop.name === 'vertex_index') {
            emitFan(out, vertices, idx);
          }
        }
        if (onProgress && i % 50000 === 0) onProgress(0.5 + (i / el.count) * 0.5);
      }
    } else {
      // Skip an element we do not care about (e.g. `edge`, `material`).
      for (let i = 0; i < el.count; i++) {
        for (const prop of el.properties) {
          if (prop.isList) {
            const n = next();
            for (let k = 0; k < n; k++) next();
          } else {
            next();
          }
        }
      }
    }
  }

  if (out.length === 0) throw new ParseError('This PLY file contains no faces.');
  return out.toFloat32Array();
}

function plyBinary(
  bytes: Uint8Array,
  offset: number,
  elements: PlyElement[],
  bigEndian: boolean,
  onProgress?: (r: number) => void,
): Float32Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = !bigEndian;
  let cursor = offset;

  const read = (type: string): number => {
    switch (type) {
      case 'char':
      case 'int8': {
        const v = dv.getInt8(cursor);
        cursor += 1;
        return v;
      }
      case 'uchar':
      case 'uint8': {
        const v = dv.getUint8(cursor);
        cursor += 1;
        return v;
      }
      case 'short':
      case 'int16': {
        const v = dv.getInt16(cursor, little);
        cursor += 2;
        return v;
      }
      case 'ushort':
      case 'uint16': {
        const v = dv.getUint16(cursor, little);
        cursor += 2;
        return v;
      }
      case 'int':
      case 'int32': {
        const v = dv.getInt32(cursor, little);
        cursor += 4;
        return v;
      }
      case 'uint':
      case 'uint32': {
        const v = dv.getUint32(cursor, little);
        cursor += 4;
        return v;
      }
      case 'float':
      case 'float32': {
        const v = dv.getFloat32(cursor, little);
        cursor += 4;
        return v;
      }
      case 'double':
      case 'float64': {
        const v = dv.getFloat64(cursor, little);
        cursor += 8;
        return v;
      }
      default:
        throw new ParseError(`Unsupported PLY property type "${type}".`);
    }
  };

  let vertices = new Float32Array(0);
  const out = new FloatBuffer(4096);

  for (const el of elements) {
    if (el.name === 'vertex') {
      const xi = el.properties.findIndex((p) => p.name === 'x');
      const yi = el.properties.findIndex((p) => p.name === 'y');
      const zi = el.properties.findIndex((p) => p.name === 'z');
      if (xi < 0 || yi < 0 || zi < 0) throw new ParseError('PLY vertices are missing x/y/z.');
      vertices = new Float32Array(el.count * 3);
      const row = new Array<number>(el.properties.length);
      for (let i = 0; i < el.count; i++) {
        if (cursor >= bytes.byteLength) throw new ParseError('This PLY file is truncated.');
        for (let p = 0; p < el.properties.length; p++) row[p] = read(el.properties[p].type);
        vertices[i * 3] = row[xi];
        vertices[i * 3 + 1] = row[yi];
        vertices[i * 3 + 2] = row[zi];
        if (onProgress && i % 50000 === 0) onProgress((i / el.count) * 0.5);
      }
    } else if (el.name === 'face') {
      for (let i = 0; i < el.count; i++) {
        if (cursor >= bytes.byteLength) throw new ParseError('This PLY file is truncated.');
        for (const prop of el.properties) {
          if (!prop.isList) {
            read(prop.type);
            continue;
          }
          const n = read(prop.countType ?? 'uchar');
          const idx: number[] = [];
          for (let k = 0; k < n; k++) idx.push(read(prop.type));
          if (prop.name === 'vertex_indices' || prop.name === 'vertex_index') {
            emitFan(out, vertices, idx);
          }
        }
        if (onProgress && i % 50000 === 0) onProgress(0.5 + (i / el.count) * 0.5);
      }
    } else {
      for (let i = 0; i < el.count; i++) {
        for (const prop of el.properties) {
          if (prop.isList) {
            const n = read(prop.countType ?? 'uchar');
            for (let k = 0; k < n; k++) read(prop.type);
          } else {
            read(prop.type);
          }
        }
      }
    }
  }

  if (out.length === 0) throw new ParseError('This PLY file contains no faces.');
  return out.toFloat32Array();
}

function emitFan(out: FloatBuffer, vertices: Float32Array, idx: number[]): void {
  const count = vertices.length / 3;
  for (let k = 2; k < idx.length; k++) {
    const a = idx[0];
    const b = idx[k - 1];
    const c = idx[k];
    if (a < 0 || b < 0 || c < 0 || a >= count || b >= count || c >= count) continue;
    out.push3(vertices[a * 3], vertices[a * 3 + 1], vertices[a * 3 + 2]);
    out.push3(vertices[b * 3], vertices[b * 3 + 1], vertices[b * 3 + 2]);
    out.push3(vertices[c * 3], vertices[c * 3 + 1], vertices[c * 3 + 2]);
  }
}

/* ───────────────────────────────── 3MF ──────────────────────────────── */

const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

type Mat43 = number[]; // 12 numbers, 3MF row-major 4×3

interface ThreeMfObject {
  vertices: Float32Array;
  triangles: Uint32Array;
  components: Array<{ objectid: string; transform: Mat43 | null }>;
}

export function parse3mf(
  bytes: Uint8Array,
  onProgress?: (r: number) => void,
): { positions: Float32Array; unitMm: number } {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new ParseError('This 3MF file is not a readable ZIP container.');
  }

  const key = Object.keys(files).find((k) => /3dmodel\.model$/i.test(k));
  if (!key) throw new ParseError('This 3MF archive has no 3D/3dmodel.model part.');
  const xml = decodeText(files[key]);
  onProgress?.(0.2);

  const unitAttr = attr(/<model\b[^>]*>/.exec(xml)?.[0] ?? '', 'unit') ?? 'millimeter';
  const unitMm = UNIT_MM[unitAttr] ?? 1;

  // Collect every <object> that carries a mesh or a component list.
  const objects = new Map<string, ThreeMfObject>();
  const objectRe = /<object\b([^>]*?)(?:\/>|>([\s\S]*?)<\/object>)/g;
  let m: RegExpExecArray | null;
  while ((m = objectRe.exec(xml)) !== null) {
    const id = attr(m[1], 'id');
    if (!id) continue;
    objects.set(id, readObject(m[2] ?? ''));
  }
  onProgress?.(0.6);

  const out = new FloatBuffer(4096);
  const buildBlock = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(xml)?.[1] ?? '';
  const itemRe = /<item\b([^>]*)\/?>/g;
  let emitted = false;
  while ((m = itemRe.exec(buildBlock)) !== null) {
    const objectid = attr(m[1], 'objectid');
    if (!objectid) continue;
    emitObject(out, objects, objectid, parseMatrix(attr(m[1], 'transform')), 0);
    emitted = true;
  }

  // A few exporters omit <build> entirely; fall back to every mesh present.
  if (!emitted) {
    for (const [id, obj] of objects) {
      if (obj.triangles.length) emitObject(out, objects, id, null, 0);
    }
  }
  onProgress?.(1);

  if (out.length === 0) throw new ParseError('This 3MF file contains no mesh geometry.');
  return { positions: out.toFloat32Array(), unitMm };
}

function readObject(inner: string): ThreeMfObject {
  const vertexRe = /<vertex\b([^>]*)\/?>/g;
  const vbuf = new FloatBuffer(1024);
  let m: RegExpExecArray | null;
  while ((m = vertexRe.exec(inner)) !== null) {
    vbuf.push3(num(attr(m[1], 'x')), num(attr(m[1], 'y')), num(attr(m[1], 'z')));
  }

  const triRe = /<triangle\b([^>]*)\/?>/g;
  const tris: number[] = [];
  while ((m = triRe.exec(inner)) !== null) {
    tris.push(num(attr(m[1], 'v1')), num(attr(m[1], 'v2')), num(attr(m[1], 'v3')));
  }

  const components: ThreeMfObject['components'] = [];
  const compRe = /<component\b([^>]*)\/?>/g;
  while ((m = compRe.exec(inner)) !== null) {
    const objectid = attr(m[1], 'objectid');
    if (objectid) components.push({ objectid, transform: parseMatrix(attr(m[1], 'transform')) });
  }

  return { vertices: vbuf.toFloat32Array(), triangles: Uint32Array.from(tris), components };
}

/** Depth-guarded so a malformed file with a component cycle cannot hang the worker. */
function emitObject(
  out: FloatBuffer,
  objects: Map<string, ThreeMfObject>,
  id: string,
  transform: Mat43 | null,
  depth: number,
): void {
  if (depth > 8) return;
  const obj = objects.get(id);
  if (!obj) return;

  const v = obj.vertices;
  const count = v.length / 3;
  for (let i = 0; i < obj.triangles.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const vi = obj.triangles[i + k];
      if (vi >= count) return;
      const o = vi * 3;
      const p = applyMatrix(transform, v[o], v[o + 1], v[o + 2]);
      out.push3(p[0], p[1], p[2]);
    }
  }

  for (const comp of obj.components) {
    emitObject(out, objects, comp.objectid, composeMatrix(transform, comp.transform), depth + 1);
  }
}

function attr(source: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(source);
  return m ? m[1] : null;
}

function num(value: string | null): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseMatrix(value: string | null): Mat43 | null {
  if (!value) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  return parts.length === 12 && parts.every(Number.isFinite) ? parts : null;
}

function applyMatrix(m: Mat43 | null, x: number, y: number, z: number): [number, number, number] {
  if (!m) return [x, y, z];
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

/** parent ∘ child, both in 3MF's 4×3 row-major layout. */
function composeMatrix(parent: Mat43 | null, child: Mat43 | null): Mat43 | null {
  if (!parent) return child;
  if (!child) return parent;
  const out = new Array<number>(12).fill(0);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += child[r * 3 + k] * parent[k * 3 + c];
      if (r === 3) sum += parent[9 + c];
      out[r * 3 + c] = sum;
    }
  }
  return out;
}
