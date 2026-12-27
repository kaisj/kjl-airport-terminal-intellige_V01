import { describe, expect, it } from 'vitest';
import {
  computeBulgeArc,
  computeContourMetrics,
  contourToSvgPath,
  segmentIntersection,
  SpatialIndex,
  UNIT_TO_METERS,
  wcsBBoxToSvgViewBox,
} from '../src/engines/geometryEngine';
import {
  firstImportedLevelId,
  importDxfFile,
  inspectDxfFile,
  sanitizeImportedLevels,
} from '../src/engines/dxfParser';

describe('geometryEngine', () => {
  it('converts AutoCAD drawing units accurately to meters', () => {
    expect(UNIT_TO_METERS.Millimeters).toBe(0.001);
    expect(UNIT_TO_METERS.Centimeters).toBe(0.01);
    expect(UNIT_TO_METERS.Meters).toBe(1);
    expect(UNIT_TO_METERS.Inches).toBeCloseTo(0.0254, 6);
    expect(UNIT_TO_METERS.Feet).toBeCloseTo(0.3048, 6);
  });

  it('computes exact semicircle bulge arc geometry and SVG Y-inverted sweep', () => {
    const arc = computeBulgeArc({ x: 0, y: 0 }, { x: 10, y: 0 }, 1);
    expect(arc).not.toBeNull();
    expect(arc!.radius).toBeCloseTo(5, 6);
    expect(arc!.arcLength).toBeCloseTo(5 * Math.PI, 5);
    expect(arc!.segmentSignedArea).toBeCloseTo(0.5 * Math.PI * 25, 5);
    expect(arc!.sweepFlagSvg).toBe(0);
    expect(arc!.largeArcFlag).toBe(0);

    const svgPath = contourToSvgPath({
      closed: true,
      vertices: [
        { x: 0, y: 0, bulge: 1 },
        { x: 10, y: 0, bulge: 0 },
      ],
    });
    expect(svgPath).toContain('A 5');
  });

  it('converts WCS bbox to SVG Y-inverted viewBox', () => {
    const vb = wcsBBoxToSvgViewBox({ minX: 0, minY: 10, maxX: 100, maxY: 60 }, 0);
    expect(vb.width).toBe(100);
    expect(vb.height).toBe(50);
    expect(vb.minY).toBe(-60);
  });

  it('computes closed rectangle contour area & perimeter', () => {
    const m = computeContourMetrics({
      closed: true,
      vertices: [
        { x: 0, y: 0, bulge: 0 },
        { x: 10, y: 0, bulge: 0 },
        { x: 10, y: 20, bulge: 0 },
        { x: 0, y: 20, bulge: 0 },
      ],
    });
    expect(m.area).toBeCloseTo(200, 4);
    expect(m.perimeter).toBeCloseTo(60, 4);
  });

  it('detects line segment intersection accurately', () => {
    const pt = segmentIntersection({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 });
    expect(pt).not.toBeNull();
    expect(pt!.x).toBeCloseTo(5, 6);
    expect(pt!.y).toBeCloseTo(5, 6);
  });

  it('indexes and queries spatial bounding boxes', () => {
    const idx = new SpatialIndex(10);
    idx.build([
      { id: 'a', bbox: { minX: 0, minY: 0, maxX: 5, maxY: 5 } },
      { id: 'b', bbox: { minX: 50, minY: 50, maxX: 60, maxY: 60 } },
    ]);
    const hits = idx.queryBBox({ minX: 2, minY: 2, maxX: 4, maxY: 4 });
    expect(hits.map((h) => h.id)).toEqual(['a']);
  });

  it('handles huge DXF/mm-scale, oversized, and non-finite bounding boxes safely', () => {
    const idx = new SpatialIndex(25);
    idx.build([
      { id: 'room', bbox: { minX: 1000, minY: 1000, maxX: 2000, maxY: 2000 } },
      { id: 'huge-site', bbox: { minX: -5_000_000, minY: -5_000_000, maxX: 5_000_000, maxY: 5_000_000 } },
      { id: 'nan-entity', bbox: { minX: NaN, minY: 0, maxX: 10, maxY: 10 } },
      { id: 'inf-entity', bbox: { minX: -Infinity, minY: 0, maxX: Infinity, maxY: 10 } },
    ]);
    const hits = idx.queryBBox({ minX: 1200, minY: 1200, maxX: 1300, maxY: 1300 });
    expect(hits.map((h) => h.id).sort()).toEqual(['huge-site', 'room']);
    const wideHits = idx.queryBBox({ minX: -10_000_000, minY: -10_000_000, maxX: 10_000_000, maxY: 10_000_000 });
    expect(wideHits.map((h) => h.id).sort()).toEqual(['huge-site', 'room']);
  });
});

describe('dxfParser (multi-level)', () => {
  const sampleDxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '5', '1A', '8', 'L0_HALL', '70', '1',
    '10', '0', '20', '0',
    '10', '20', '20', '0',
    '10', '20', '20', '10',
    '10', '0', '20', '10',
    '0', 'LWPOLYLINE', '5', '2B', '8', 'L1_GATES', '70', '1',
    '10', '0', '20', '0',
    '10', '30', '20', '0',
    '10', '30', '20', '10',
    '10', '0', '20', '10',
    '0', 'TEXT', '5', '3C', '8', 'L0_HALL', '10', '10', '20', '5', '1', 'Hall Principal',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  it('inspects layers, texts and units before import', () => {
    const info = inspectDxfFile(sampleDxf, 'terminal.dxf');
    expect(info.detectedUnits).toBe('Meters');
    expect(info.closedContourCount).toBe(2);
    expect(info.textCount).toBe(1);
    expect(info.layers.map((l) => l.name)).toContain('L0_HALL');
    expect(info.layers.map((l) => l.name)).toContain('L1_GATES');
  });

  it('imports single DXF split across multiple levels by layer mapping with offset', () => {
    const res = importDxfFile(sampleDxf, 'terminal.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SPLIT_BY_LAYER_MAP',
      layerToLevelMap: { L0_HALL: 'lvl-0', L1_GATES: 'lvl-1' },
      excludedLayers: [],
      originOffset: { x: 5, y: 0 },
    });
    expect(res.geometries).toHaveLength(2);
    expect(res.geometries.find((g) => g.dwgHandle === '1A')?.levelId).toBe('lvl-0');
    expect(res.geometries.find((g) => g.dwgHandle === '2B')?.levelId).toBe('lvl-1');
    expect(res.geometries.find((g) => g.dwgHandle === '1A')?.areaMeters2).toBeCloseTo(200, 3);
    expect(res.geometries.find((g) => g.dwgHandle === '2B')?.areaMeters2).toBeCloseTo(300, 3);
    expect(res.geometries[0].bbox.minX).toBe(5);
  });

  it('remaps orphan imported levels to the fallback instead of losing the plan', () => {
    // Scénario du bug « interface vide après import vers un nouveau projet » :
    // l'assistant ciblait 'lvl-1' (ancien projet démo) alors que le nouveau
    // projet ne contient que 'lvl-l0'. Sans remap, le Canvas filtre par
    // niveau actif et n'affiche rien.
    const res = importDxfFile(sampleDxf, 'terminal.dxf', {
      targetLevelId: 'lvl-1',
      mode: 'SINGLE_LEVEL',
      excludedLayers: [],
      originOffset: { x: 0, y: 0 },
    });
    expect(firstImportedLevelId(res.geometries, res.layers)).toBe('lvl-1');

    const sanitized = sanitizeImportedLevels(res.geometries, res.layers, new Set(['lvl-l0']), 'lvl-l0');
    expect(sanitized.geometries.every((g) => g.levelId === 'lvl-l0')).toBe(true);
    expect(sanitized.layers.every((l) => l.levelId === 'lvl-l0')).toBe(true);
    // L'original n'est pas muté.
    expect(res.geometries[0].levelId).toBe('lvl-1');
  });

  it('keeps valid imported levels untouched', () => {
    const res = importDxfFile(sampleDxf, 'terminal.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SINGLE_LEVEL',
      excludedLayers: [],
      originOffset: { x: 0, y: 0 },
    });
    const sanitized = sanitizeImportedLevels(res.geometries, res.layers, ['lvl-0'], 'lvl-fallback');
    expect(sanitized.geometries).toEqual(res.geometries);
    expect(firstImportedLevelId([], [])).toBeNull();
  });
});
