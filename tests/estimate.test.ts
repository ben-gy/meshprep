import { describe, expect, it } from 'vitest';
import { DEFAULT_WALL_MM, MATERIALS, estimateMaterial, findMaterial } from '../src/estimate';

const PLA = findMaterial('pla');
const RESIN = findMaterial('resin');

/** A 100mm cube: 1,000,000 mm³ enclosed, 60,000 mm² of surface. */
const CUBE_VOLUME = 1e6;
const CUBE_AREA = 6e4;

describe('findMaterial', () => {
  it('returns the requested material', () => {
    expect(findMaterial('petg').name).toBe('PETG');
  });

  it('falls back to the first material for an unknown id', () => {
    expect(findMaterial('unobtainium')).toBe(MATERIALS[0]);
  });

  it('gives every material a plausible density', () => {
    for (const material of MATERIALS) {
      expect(material.density).toBeGreaterThan(0.8);
      expect(material.density).toBeLessThan(2);
    }
  });
});

describe('estimateMaterial', () => {
  it('charges only the walls plus the infill fraction of the interior', () => {
    const shell = CUBE_AREA * DEFAULT_WALL_MM; // 72,000 mm³
    const interior = CUBE_VOLUME - shell;
    const expectedMm3 = shell + interior * 0.2;
    const estimate = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 0.2, PLA);
    expect(estimate.materialCm3).toBeCloseTo(expectedMm3 / 1000, 4);
  });

  it('uses far less material than a solid print at low infill', () => {
    const sparse = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 0.1, PLA);
    const solid = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 1, PLA);
    expect(sparse.grams).toBeLessThan(solid.grams * 0.3);
    expect(solid.materialCm3).toBeCloseTo(CUBE_VOLUME / 1000, 5);
  });

  it('never exceeds the solid volume, even at 100% infill', () => {
    const estimate = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 1, PLA);
    expect(estimate.materialCm3).toBeLessThanOrEqual(estimate.solidCm3 + 1e-9);
  });

  it('clamps the shell for a thin part whose walls exceed its volume', () => {
    // A sheet 200×200×0.5mm: two faces alone are 80,000mm² but there are only
    // 20,000mm³ of material to give.
    const volume = 200 * 200 * 0.5;
    const area = 2 * 200 * 200 + 4 * 200 * 0.5;
    const estimate = estimateMaterial(volume, area, 0.2, PLA);
    expect(estimate.materialCm3).toBeCloseTo(volume / 1000, 6);
  });

  it('clamps out-of-range infill instead of producing nonsense', () => {
    const below = estimateMaterial(CUBE_VOLUME, CUBE_AREA, -3, PLA);
    const zero = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 0, PLA);
    const above = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 9, PLA);
    const full = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 1, PLA);
    expect(below.grams).toBeCloseTo(zero.grams, 6);
    expect(above.grams).toBeCloseTo(full.grams, 6);
  });

  it('prints resin solid and reports no filament length', () => {
    const estimate = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 0.15, RESIN);
    expect(estimate.materialCm3).toBeCloseTo(CUBE_VOLUME / 1000, 5);
    expect(estimate.metres).toBeNull();
  });

  it('derives weight from density and cost from price per kilo', () => {
    const estimate = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 1, PLA);
    expect(estimate.grams).toBeCloseTo(1000 * PLA.density, 3);
    expect(estimate.costUsd).toBeCloseTo((estimate.grams / 1000) * PLA.pricePerKg, 6);
  });

  it('computes filament length from the 1.75mm cross-section', () => {
    const estimate = estimateMaterial(CUBE_VOLUME, CUBE_AREA, 1, PLA);
    const expected = CUBE_VOLUME / (Math.PI * 0.875 * 0.875) / 1000;
    expect(estimate.metres).toBeCloseTo(expected, 4);
  });

  it('returns zeroes for an empty mesh rather than NaN', () => {
    const estimate = estimateMaterial(0, 0, 0.2, PLA);
    expect(estimate.grams).toBe(0);
    expect(estimate.costUsd).toBe(0);
    expect(estimate.metres).toBe(0);
  });
});
