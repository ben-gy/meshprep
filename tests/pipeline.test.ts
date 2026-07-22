/**
 * End-to-end checks over the path a real file takes: bytes in, verdict out,
 * bytes back out again. These are the tests that would catch a regression the
 * unit tests each individually pass.
 */

import { describe, expect, it } from 'vitest';
import { parseMesh } from '../src/mesh/parse';
import { analyse } from '../src/mesh/analyse';
import { applyTransform, exportMesh } from '../src/mesh/export';
import { SAMPLE_FILENAME, buildSampleStl } from '../src/sample';
import { niceStep } from '../src/viewer';
import { cubeSoup } from './helpers';

describe('the built-in sample', () => {
  const parsed = parseMesh(new Uint8Array(buildSampleStl()), SAMPLE_FILENAME);
  const report = analyse(parsed.positions);

  it('is a binary STL the sniffer recognises', () => {
    expect(parsed.format).toBe('stl');
    expect(SAMPLE_FILENAME.endsWith('.stl')).toBe(true);
  });

  it('has the deliberate hole the demo promises', () => {
    expect(report.watertight).toBe(false);
    expect(report.boundaryEdges).toBeGreaterThan(0);
    expect(report.problemLines.length).toBe(report.boundaryEdges * 6);
  });

  it('is otherwise a clean single-shell mesh', () => {
    expect(report.shells).toBe(1);
    expect(report.nonManifoldEdges).toBe(0);
    expect(report.degenerate).toBe(0);
    expect(report.duplicateTriangles).toBe(0);
  });

  it('is wound outward, so the sphere is not inside-out', () => {
    expect(report.signedVolume).toBeGreaterThan(0);
  });

  it('is roughly the volume of a 20mm-radius sphere, less the missing cap', () => {
    const sphere = (4 / 3) * Math.PI * 20 ** 3;
    expect(report.volume).toBeGreaterThan(sphere * 0.75);
    expect(report.volume).toBeLessThan(sphere * 1.02);
  });
});

describe('load → analyse → transform → export → reload', () => {
  it('keeps a cube watertight through every output format', () => {
    const original = cubeSoup(20);
    for (const format of ['stl', 'stla', 'obj', 'ply', '3mf'] as const) {
      const encoded = exportMesh(original, format);
      const reparsed = parseMesh(new Uint8Array(encoded.buffer), `x.${encoded.extension}`);
      const report = analyse(reparsed.positions);
      expect(report.watertight, `${format} should survive a round trip`).toBe(true);
      expect(report.triangles).toBe(12);
      expect(report.volume).toBeCloseTo(8000, 0);
    }
  });

  it('applies unit conversion so an inch-scale model exports at millimetre scale', () => {
    const inchCube = cubeSoup(1);
    const transformed = applyTransform(inchCube, {
      scale: 25.4,
      center: false,
      dropToPlate: true,
      yUpToZUp: false,
    });
    const report = analyse(transformed);
    expect(report.bbox.size[0]).toBeCloseTo(25.4, 3);
    expect(report.bbox.min[2]).toBeCloseTo(0, 5);
    expect(report.volume).toBeCloseTo(25.4 ** 3, 0);
  });

  it('survives a mesh that is a single degenerate triangle', () => {
    const degenerate = Float32Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const report = analyse(degenerate);
    expect(report.degenerate).toBe(1);
    expect(report.triangles).toBe(1);
    expect(report.shells).toBe(0);
    expect(report.volume).toBeCloseTo(0, 6);
  });

  it('rejects a file of pure noise with a readable message', () => {
    const noise = new Uint8Array(256);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 37 + 11) % 251;
    expect(() => parseMesh(noise, 'junk.bin')).toThrow(/STL, OBJ, PLY or 3MF/);
  });
});

describe('niceStep', () => {
  it('lands on ruler-friendly increments', () => {
    expect(niceStep(100)).toBe(10);
    expect(niceStep(30)).toBe(2);
    expect(niceStep(1000)).toBe(100);
  });

  it('never returns zero for a tiny model', () => {
    expect(niceStep(0)).toBeGreaterThan(0);
    expect(niceStep(0.001)).toBeGreaterThan(0);
  });
});
