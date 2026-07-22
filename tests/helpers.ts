/** Shared fixtures. Kept out of the test files so importing one does not
 *  re-register another file's suites. */

/**
 * A unit cube as a triangle soup with outward-facing winding — 12 triangles, 36
 * loose corners, 8 distinct ones. The canonical watertight solid.
 */
export function cubeSoup(size = 1): Float32Array {
  const s = size;
  const v = [
    [0, 0, 0],
    [s, 0, 0],
    [s, s, 0],
    [0, s, 0],
    [0, 0, s],
    [s, 0, s],
    [s, s, s],
    [0, s, s],
  ];
  // Each face wound counter-clockwise seen from outside.
  const faces = [
    [0, 3, 2],
    [0, 2, 1], // bottom (z = 0), normal -Z
    [4, 5, 6],
    [4, 6, 7], // top (z = s), normal +Z
    [0, 1, 5],
    [0, 5, 4], // front (y = 0), normal -Y
    [2, 3, 7],
    [2, 7, 6], // back (y = s), normal +Y
    [1, 2, 6],
    [1, 6, 5], // right (x = s), normal +X
    [3, 0, 4],
    [3, 4, 7], // left (x = 0), normal -X
  ];
  const out: number[] = [];
  for (const face of faces) for (const i of face) out.push(...v[i]);
  return Float32Array.from(out);
}

/** Flip every triangle's winding — the same shape, inside out. */
export function invert(positions: Float32Array): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 9) {
    out.set(positions.subarray(i, i + 3), i);
    out.set(positions.subarray(i + 6, i + 9), i + 3);
    out.set(positions.subarray(i + 3, i + 6), i + 6);
  }
  return out;
}

/** Shift every x coordinate, to place a second body well clear of the first. */
export function shiftX(positions: Float32Array, dx: number): Float32Array {
  const out = Float32Array.from(positions);
  for (let i = 0; i < out.length; i += 3) out[i] += dx;
  return out;
}
