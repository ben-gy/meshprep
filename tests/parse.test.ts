import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  ParseError,
  detectFormat,
  parse3mf,
  parseMesh,
  parseObj,
  parsePly,
  parseStlAscii,
  parseStlBinary,
} from '../src/mesh/parse';
import { writeStlBinary } from '../src/mesh/export';

/** One triangle, used as the smallest possible valid mesh. */
const TRI = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);

function binaryStl(triangles: Float32Array): Uint8Array {
  return new Uint8Array(writeStlBinary(triangles));
}

describe('detectFormat', () => {
  it('recognises a binary STL by its exact length, not its header', () => {
    const bytes = binaryStl(TRI);
    // A binary STL is allowed to begin with the word "solid", which is exactly
    // what an ASCII STL starts with — only the arithmetic distinguishes them.
    for (let i = 0; i < 5; i++) bytes[i] = 'solid'.charCodeAt(i);
    expect(detectFormat(bytes, 'part.stl')).toBe('stl');
  });

  it('recognises an ASCII STL', () => {
    const text = 'solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nendloop\nendfacet\nendsolid x';
    expect(detectFormat(new TextEncoder().encode(text), 'part.stl')).toBe('stla');
  });

  it('recognises PLY and OBJ', () => {
    expect(detectFormat(new TextEncoder().encode('ply\nformat ascii 1.0\n'), 'a.ply')).toBe('ply');
    expect(detectFormat(new TextEncoder().encode('# blender\nv 0 0 0\n'), 'a.obj')).toBe('obj');
  });

  it('recognises a ZIP container as 3MF', () => {
    const zip = zipSync({ 'a.txt': strToU8('hello') });
    expect(detectFormat(zip, 'a.3mf')).toBe('3mf');
  });

  it('rejects something that is not a mesh at all', () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(() => detectFormat(bytes, 'photo.jpg')).toThrow(ParseError);
  });
});

describe('parseStlBinary', () => {
  it('round-trips coordinates exactly', () => {
    const source = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(Array.from(parseStlBinary(binaryStl(source)))).toEqual(Array.from(source));
  });

  it('reads a multi-triangle mesh', () => {
    const source = new Float32Array(9 * 20);
    for (let i = 0; i < source.length; i++) source[i] = i * 0.5;
    expect(parseStlBinary(binaryStl(source)).length).toBe(180);
  });

  it('rejects a truncated file', () => {
    const bytes = binaryStl(TRI);
    expect(() => parseStlBinary(bytes.subarray(0, bytes.length - 10))).toThrow(ParseError);
  });
});

describe('parseStlAscii', () => {
  const ascii = `solid demo
facet normal 0 0 1
  outer loop
    vertex 0 0 0
    vertex 10 0 0
    vertex 0 10 0
  endloop
endfacet
endsolid demo`;

  it('reads vertices', () => {
    const out = parseStlAscii(ascii);
    expect(out.length).toBe(9);
    expect(out[3]).toBe(10);
  });

  it('tolerates scientific notation and negatives', () => {
    const text = ascii.replace('vertex 10 0 0', 'vertex -1.5e1 0 0');
    expect(parseStlAscii(text)[3]).toBe(-15);
  });

  it('rejects a file that ends mid-triangle', () => {
    const truncated = ascii.replace('    vertex 0 10 0\n', '');
    expect(() => parseStlAscii(truncated)).toThrow(ParseError);
  });

  it('rejects a file with no vertices', () => {
    expect(() => parseStlAscii('solid empty\nendsolid empty')).toThrow(ParseError);
  });
});

describe('parseObj', () => {
  it('reads triangles with 1-based indices', () => {
    const out = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    expect(Array.from(out)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('fan-triangulates a quad', () => {
    const out = parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n');
    expect(out.length / 9).toBe(2);
  });

  it('handles negative (relative) indices', () => {
    const out = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n');
    expect(Array.from(out)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('ignores texture and normal components of a face token', () => {
    const out = parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\nf 1/1/1 2/1/1 3/1/1\n');
    expect(out.length).toBe(9);
  });

  it('throws when there are no faces', () => {
    expect(() => parseObj('v 0 0 0\nv 1 0 0\n')).toThrow(ParseError);
  });
});

describe('parsePly', () => {
  const asciiPly = `ply
format ascii 1.0
element vertex 3
property float x
property float y
property float z
element face 1
property list uchar int vertex_indices
end_header
0 0 0
1 0 0
0 1 0
3 0 1 2
`;

  it('reads an ASCII PLY', () => {
    const out = parsePly(new TextEncoder().encode(asciiPly));
    expect(Array.from(out)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('skips vertex properties it does not need', () => {
    const withColour = asciiPly
      .replace('property float z\n', 'property float z\nproperty uchar red\n')
      .replace('0 0 0\n1 0 0\n0 1 0', '0 0 0 255\n1 0 0 128\n0 1 0 0');
    expect(parsePly(new TextEncoder().encode(withColour)).length).toBe(9);
  });

  it('reads a little-endian binary PLY', () => {
    const header = `ply
format binary_little_endian 1.0
element vertex 3
property float x
property float y
property float z
element face 1
property list uchar int vertex_indices
end_header
`;
    const headerBytes = new TextEncoder().encode(header);
    const body = new ArrayBuffer(3 * 12 + 1 + 12);
    const dv = new DataView(body);
    const coords = [0, 0, 0, 1, 0, 0, 0, 1, 0];
    coords.forEach((v, i) => dv.setFloat32(i * 4, v, true));
    dv.setUint8(36, 3);
    [0, 1, 2].forEach((v, i) => dv.setInt32(37 + i * 4, v, true));

    const bytes = new Uint8Array(headerBytes.length + body.byteLength);
    bytes.set(headerBytes, 0);
    bytes.set(new Uint8Array(body), headerBytes.length);

    expect(Array.from(parsePly(bytes))).toEqual(coords);
  });

  it('rejects a point cloud with no faces', () => {
    const cloud = `ply
format ascii 1.0
element vertex 1
property float x
property float y
property float z
end_header
0 0 0
`;
    expect(() => parsePly(new TextEncoder().encode(cloud))).toThrow(ParseError);
  });

  it('rejects a header it cannot terminate', () => {
    expect(() => parsePly(new TextEncoder().encode('ply\nformat ascii 1.0\n'))).toThrow(ParseError);
  });
});

describe('parse3mf', () => {
  function make3mf(modelXml: string): Uint8Array {
    return zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      '_rels/.rels': strToU8('<Relationships/>'),
      '3D/3dmodel.model': strToU8(modelXml),
    });
  }

  const simple = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources><object id="1" type="model"><mesh>
<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
<triangles><triangle v1="0" v2="1" v3="2"/></triangles>
</mesh></object></resources>
<build><item objectid="1"/></build></model>`;

  it('reads vertices and triangles', () => {
    const { positions, unitMm } = parse3mf(make3mf(simple));
    expect(Array.from(positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(unitMm).toBe(1);
  });

  it('honours the declared unit', () => {
    const inches = simple.replace('unit="millimeter"', 'unit="inch"');
    expect(parse3mf(make3mf(inches)).unitMm).toBe(25.4);
  });

  it('applies a build item transform', () => {
    const shifted = simple.replace(
      '<item objectid="1"/>',
      '<item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 0 0"/>',
    );
    const { positions } = parse3mf(make3mf(shifted));
    expect(positions[0]).toBe(5);
    expect(positions[3]).toBe(6);
  });

  it('falls back to every mesh when there is no build section', () => {
    const noBuild = simple.replace('<build><item objectid="1"/></build>', '');
    expect(parse3mf(make3mf(noBuild)).positions.length).toBe(9);
  });

  it('rejects an archive with no model part', () => {
    const zip = zipSync({ 'readme.txt': strToU8('nope') });
    expect(() => parse3mf(zip)).toThrow(ParseError);
  });
});

describe('parseMesh', () => {
  it('dispatches on sniffed format and reports it', () => {
    const parsed = parseMesh(binaryStl(TRI), 'thing.stl');
    expect(parsed.format).toBe('stl');
    expect(parsed.positions.length).toBe(9);
    expect(parsed.declaredUnitMm).toBe(0);
  });

  it('reports a declared unit for 3MF only', () => {
    const zip = zipSync({
      '3D/3dmodel.model': strToU8(
        '<model unit="centimeter"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>',
      ),
    });
    expect(parseMesh(zip, 'x.3mf').declaredUnitMm).toBe(10);
  });

  it('reports an empty file rather than returning nothing', () => {
    const empty = binaryStl(new Float32Array(0));
    // A zero-triangle binary STL fails the length sniff, so it lands in the
    // ASCII branch and must still produce a clear message.
    expect(() => parseMesh(empty, 'empty.stl')).toThrow(ParseError);
  });
});
