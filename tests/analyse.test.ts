import { describe, expect, it } from 'vitest';
import { analyse, computeBBox, signedVolume, surfaceArea, weld } from '../src/mesh/analyse';
import { cubeSoup, invert, shiftX } from './helpers';

describe('computeBBox', () => {
  it('measures a cube', () => {
    const bbox = computeBBox(cubeSoup(10));
    expect(bbox.min).toEqual([0, 0, 0]);
    expect(bbox.max).toEqual([10, 10, 10]);
    expect(bbox.size).toEqual([10, 10, 10]);
  });

  it('survives an empty mesh without producing Infinity', () => {
    expect(computeBBox(new Float32Array(0)).size).toEqual([0, 0, 0]);
  });
});

describe('weld', () => {
  it('merges the 36 loose corners of a cube down to 8', () => {
    const result = weld(cubeSoup(10), 1e-4);
    expect(result.count).toBe(8);
    expect(result.indices.length).toBe(36);
  });

  it('merges corners that straddle a grid cell boundary', () => {
    // Two points a hair apart, positioned so naive quantisation puts them in
    // different cells. They must still weld, or a solid mesh reads as full of
    // holes.
    const eps = 0.01;
    const positions = Float32Array.from([
      eps * 0.5,
      0,
      0, // exactly on the boundary between cell 0 and cell 1
      eps * 0.5 + eps * 0.01,
      0,
      0,
      5,
      5,
      5,
    ]);
    expect(weld(positions, eps).count).toBe(2);
  });

  it('keeps genuinely distinct vertices apart', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(weld(positions, 1e-6).count).toBe(3);
  });
});

describe('signedVolume and surfaceArea', () => {
  it('computes the volume of a cube', () => {
    expect(signedVolume(cubeSoup(2))).toBeCloseTo(8, 5);
  });

  it('returns a negative volume for an inside-out cube', () => {
    expect(signedVolume(invert(cubeSoup(2)))).toBeCloseTo(-8, 5);
  });

  it('is independent of where the origin sits', () => {
    expect(signedVolume(shiftX(cubeSoup(2), 1000))).toBeCloseTo(8, 2);
  });

  it('computes the surface area of a cube', () => {
    expect(surfaceArea(cubeSoup(3))).toBeCloseTo(54, 5);
  });
});

describe('analyse', () => {
  it('calls a closed cube watertight', () => {
    const a = analyse(cubeSoup(10));
    expect(a.triangles).toBe(12);
    expect(a.vertices).toBe(8);
    expect(a.rawVertices).toBe(36);
    expect(a.boundaryEdges).toBe(0);
    expect(a.nonManifoldEdges).toBe(0);
    expect(a.flippedEdges).toBe(0);
    expect(a.watertight).toBe(true);
    expect(a.inverted).toBe(false);
    expect(a.shells).toBe(1);
    expect(a.volume).toBeCloseTo(1000, 2);
    expect(a.problemLines.length).toBe(0);
  });

  it('finds the hole when a face is removed', () => {
    // Drop the last triangle: the three edges it used to close become open.
    const cube = cubeSoup(10);
    const open = cube.subarray(0, cube.length - 9);
    const a = analyse(open);
    expect(a.watertight).toBe(false);
    expect(a.boundaryEdges).toBe(3);
    // Every open edge is drawn, so there are two endpoints × 3 floats each.
    expect(a.problemLines.length).toBe(3 * 6);
  });

  it('detects inverted normals on a closed mesh', () => {
    const a = analyse(invert(cubeSoup(4)));
    expect(a.watertight).toBe(true);
    expect(a.inverted).toBe(true);
    expect(a.signedVolume).toBeLessThan(0);
    expect(a.volume).toBeCloseTo(64, 3);
  });

  it('detects a non-manifold edge', () => {
    // A third triangle glued onto one existing cube edge makes that edge
    // shared by three faces.
    const cube = Array.from(cubeSoup(10));
    cube.push(0, 0, 0, 10, 0, 0, 5, -5, 5);
    const a = analyse(Float32Array.from(cube));
    expect(a.nonManifoldEdges).toBe(1);
    expect(a.watertight).toBe(false);
  });

  it('counts two separate cubes as two shells', () => {
    const a = cubeSoup(5);
    const b = shiftX(cubeSoup(5), 100);
    const both = new Float32Array(a.length + b.length);
    both.set(a, 0);
    both.set(b, a.length);
    const result = analyse(both);
    expect(result.shells).toBe(2);
    expect(result.watertight).toBe(true);
  });

  it('counts degenerate and duplicate triangles', () => {
    const cube = Array.from(cubeSoup(10));
    cube.push(1, 1, 1, 1, 1, 1, 1, 1, 1); // all three corners identical
    cube.push(...cubeSoup(10).subarray(0, 9)); // an exact repeat of face one
    const a = analyse(Float32Array.from(cube));
    expect(a.degenerate).toBe(1);
    expect(a.duplicateTriangles).toBe(1);
  });

  it('flags inconsistent winding between neighbours', () => {
    // Two triangles sharing an edge, wound the same way rather than opposite.
    const positions = Float32Array.from([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0, 0, 0, 1, 0, 0, 0, -1, 0,
    ]);
    const a = analyse(positions);
    expect(a.flippedEdges).toBe(1);
  });

  it('reports progress stages in order', () => {
    const stages: number[] = [];
    analyse(cubeSoup(1), (_stage, ratio) => stages.push(ratio));
    expect(stages.length).toBeGreaterThan(0);
    expect(stages[stages.length - 1]).toBe(1);
    expect([...stages].sort((x, y) => x - y)).toEqual(stages);
  });
});
