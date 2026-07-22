import { describe, expect, it } from 'vitest';
import {
  applyTransform,
  build3mfModel,
  exportMesh,
  write3mf,
  writeObj,
  writePly,
  writeStlAscii,
  writeStlBinary,
} from '../src/mesh/export';
import { parseMesh, parseObj, parsePly, parseStlAscii, parseStlBinary } from '../src/mesh/parse';
import { analyse, computeBBox } from '../src/mesh/analyse';
import { cubeSoup } from './helpers';

describe('applyTransform', () => {
  const identity = { scale: 1, center: false, dropToPlate: false, yUpToZUp: false };

  it('leaves geometry untouched when nothing is asked for', () => {
    const cube = cubeSoup(10);
    expect(Array.from(applyTransform(cube, identity))).toEqual(Array.from(cube));
  });

  it('scales uniformly', () => {
    const out = applyTransform(cubeSoup(10), { ...identity, scale: 2.5 });
    expect(computeBBox(out).size).toEqual([25, 25, 25]);
  });

  it('centres on the origin', () => {
    const out = applyTransform(cubeSoup(10), { ...identity, center: true });
    const bbox = computeBBox(out);
    expect(bbox.min).toEqual([-5, -5, -5]);
    expect(bbox.max).toEqual([5, 5, 5]);
  });

  it('drops onto the plate, and that wins over centring on Z', () => {
    const raised = applyTransform(cubeSoup(10), identity).map((v, i) =>
      i % 3 === 2 ? v + 40 : v,
    ) as Float32Array;
    const out = applyTransform(raised, { ...identity, center: true, dropToPlate: true });
    const bbox = computeBBox(out);
    expect(bbox.min[2]).toBeCloseTo(0, 5);
    expect(bbox.min[0]).toBeCloseTo(-5, 5);
  });

  it('converts Y-up to Z-up without changing the shape', () => {
    // A box 1 wide, 2 tall (Y), 3 deep (Z) becomes 1 × 3 × 2 in Z-up.
    const box = applyTransform(cubeSoup(1), identity).map((v, i) => {
      if (i % 3 === 1) return v * 2;
      if (i % 3 === 2) return v * 3;
      return v;
    }) as Float32Array;
    const out = applyTransform(box, { ...identity, yUpToZUp: true });
    const size = computeBBox(out).size;
    expect(size[0]).toBeCloseTo(1, 5);
    expect(size[1]).toBeCloseTo(3, 5);
    expect(size[2]).toBeCloseTo(2, 5);
  });

  it('preserves volume through a scale, as the cube of the factor', () => {
    const out = applyTransform(cubeSoup(10), { ...identity, scale: 2 });
    expect(analyse(out).volume).toBeCloseTo(8000, 1);
  });
});

describe('writers round-trip through the parsers', () => {
  const cube = cubeSoup(12.5);

  it('binary STL', () => {
    const back = parseStlBinary(new Uint8Array(writeStlBinary(cube)));
    expect(Array.from(back)).toEqual(Array.from(cube));
  });

  it('ASCII STL', () => {
    const back = parseStlAscii(writeStlAscii(cube));
    expect(back.length).toBe(cube.length);
    expect(analyse(back).volume).toBeCloseTo(analyse(cube).volume, 3);
  });

  it('OBJ, welded down to 8 vertices', () => {
    const text = writeObj(cube);
    expect(text.split('\n').filter((l) => l.startsWith('v ')).length).toBe(8);
    expect(text.split('\n').filter((l) => l.startsWith('f ')).length).toBe(12);
    const back = parseObj(text);
    expect(analyse(back).watertight).toBe(true);
    expect(analyse(back).volume).toBeCloseTo(analyse(cube).volume, 3);
  });

  it('PLY', () => {
    const back = parsePly(new TextEncoder().encode(writePly(cube)));
    expect(back.length).toBe(cube.length);
    expect(analyse(back).watertight).toBe(true);
  });

  it('3MF', () => {
    const parsed = parseMesh(new Uint8Array(write3mf(cube)), 'out.3mf');
    expect(parsed.format).toBe('3mf');
    expect(parsed.declaredUnitMm).toBe(1);
    const a = analyse(parsed.positions);
    expect(a.watertight).toBe(true);
    expect(a.triangles).toBe(12);
    expect(a.volume).toBeCloseTo(analyse(cube).volume, 3);
  });

  it('emits well-formed 3MF markup with matching counts', () => {
    const xml = build3mfModel(cube);
    expect(xml).toContain('unit="millimeter"');
    expect((xml.match(/<vertex /g) ?? []).length).toBe(8);
    expect((xml.match(/<triangle /g) ?? []).length).toBe(12);
    expect(xml).toContain('<build><item objectid="1"/></build>');
  });
});

describe('exportMesh', () => {
  it('reports the right extension and MIME for each format', () => {
    const cube = cubeSoup(1);
    expect(exportMesh(cube, 'stl').extension).toBe('stl');
    expect(exportMesh(cube, 'stla').extension).toBe('stl');
    expect(exportMesh(cube, 'obj').extension).toBe('obj');
    expect(exportMesh(cube, 'ply').extension).toBe('ply');
    expect(exportMesh(cube, '3mf').extension).toBe('3mf');
    expect(exportMesh(cube, '3mf').mime).toBe('model/3mf');
  });

  it('produces a binary STL of exactly the specified size', () => {
    const result = exportMesh(cubeSoup(1), 'stl');
    expect(result.buffer.byteLength).toBe(84 + 12 * 50);
  });

  it('handles a single triangle without error', () => {
    const tri = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    for (const format of ['stl', 'stla', 'obj', 'ply', '3mf'] as const) {
      expect(exportMesh(tri, format).buffer.byteLength).toBeGreaterThan(0);
    }
  });

  it('writes unit-length normals into the binary STL', () => {
    const buffer = writeStlBinary(cubeSoup(4));
    const dv = new DataView(buffer);
    const nx = dv.getFloat32(84, true);
    const ny = dv.getFloat32(88, true);
    const nz = dv.getFloat32(92, true);
    expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 5);
  });
});
