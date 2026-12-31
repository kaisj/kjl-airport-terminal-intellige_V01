import { describe, expect, it } from 'vitest';
import {
  extractDxfClosedColorSummary,
  matchColorCategory,
  parseDxfRawAsync,
} from '../src/engines/dxfParser';
import {
  computeMeasureMetrics,
  computeSnapPoint,
  DEFAULT_SNAP_SETTINGS,
} from '../src/engines/cadDrawingEngine';
import { createEntityGeometry } from '../src/engines/geometryEngine';
import type { EntityGeometry } from '../src/schema/types';

const SAMPLE_DXF = [
  '0', 'SECTION',
  '2', 'HEADER',
  '9', '$INSUNITS',
  '70', '6',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'TABLES',
  '0', 'TABLE',
  '2', 'LAYER',
  '0', 'LAYER',
  '2', 'ZONES_A',
  '70', '0',
  '62', '3',
  '0', 'LAYER',
  '2', 'ZONES_B',
  '70', '0',
  '62', '5',
  '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  // Closed LWPOLYLINE inheriting layer color (ACI 3 = #22C55E)
  '0', 'LWPOLYLINE', '5', '10', '8', 'ZONES_A', '62', '256', '90', '4', '70', '1',
  '10', '0', '20', '0',
  '10', '10', '20', '0',
  '10', '10', '20', '10',
  '10', '0', '20', '10',
  // Second closed LWPOLYLINE with explicit true color (#FF5500)
  '0', 'LWPOLYLINE', '5', '11', '8', 'ZONES_A', '420', String(0xff5500), '90', '4', '70', '1',
  '10', '20', '20', '0',
  '10', '30', '20', '0',
  '10', '30', '20', '10',
  '10', '20', '20', '10',
  // Circle on ZONES_B with same true color (#FF5500)
  '0', 'CIRCLE', '5', '12', '8', 'ZONES_B', '420', String(0xff5500), '10', '50', '20', '50', '40', '4',
  // Open LINE (must be ignored by closed color summary)
  '0', 'LINE', '5', '13', '8', 'ZONES_B', '62', '1', '10', '0', '20', '0', '11', '5', '21', '5',
  '0', 'ENDSEC',
  '0', 'EOF',
].join('\n');

describe('extractDxfClosedColorSummary', () => {
  it('groups closed shapes by resolved hex color, ignores open lines, and sorts by count', async () => {
    const raw = await parseDxfRawAsync(SAMPLE_DXF);
    const summary = extractDxfClosedColorSummary(raw);
    expect(summary).toHaveLength(2);
    expect(summary[0]).toMatchObject({ colorHex: '#FF5500', count: 2 });
    expect(summary[1]).toMatchObject({ colorHex: '#22C55E', count: 1, sampleLayer: 'ZONES_A' });
  });

  it('respects excludedLayers', async () => {
    const raw = await parseDxfRawAsync(SAMPLE_DXF);
    const summary = extractDxfClosedColorSummary(raw, new Set(['ZONES_B']));
    expect(summary).toHaveLength(2);
    expect(summary.find((c) => c.colorHex === '#FF5500')?.count).toBe(1);
    expect(summary.find((c) => c.colorHex === '#22C55E')?.count).toBe(1);
  });
});

describe('matchColorCategory', () => {
  const map = { '#FF5500': 'cat-security', '#22C55E': 'cat-pax' };

  it('matches exact hex case-insensitively', () => {
    expect(matchColorCategory('#ff5500', map)).toEqual({
      categoryId: 'cat-security',
      matchedHex: '#FF5500',
    });
  });

  it('matches close RGB colors within tolerance and returns null for distant ones', () => {
    expect(matchColorCategory('#FE5602', map, 20)).toEqual({
      categoryId: 'cat-security',
      matchedHex: '#FF5500',
    });
    expect(matchColorCategory('#0000FF', map, 20)).toBeNull();
    expect(matchColorCategory('#FF5500', undefined)).toBeNull();
  });
});

describe('computeMeasureMetrics', () => {
  it('computes segments, cumulative length, perimeter, and area for a 10x5 rectangle', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 0, y: 5 },
    ];
    const open = computeMeasureMetrics(pts, null, false);
    expect(open.segmentLengths).toEqual([10, 5, 10]);
    expect(open.totalLength).toBeCloseTo(25, 4);
    expect(open.areaM2).toBeNull();

    const closed = computeMeasureMetrics(pts, null, true);
    expect(closed.perimeter).toBeCloseTo(30, 4);
    expect(closed.areaM2).toBeCloseTo(50, 4);
    expect(closed.closed).toBe(true);
  });

  it('includes live cursor rubber-band segment', () => {
    const m = computeMeasureMetrics([{ x: 0, y: 0 }], { x: 3, y: 4 }, false);
    expect(m.lastSegment).toBeCloseTo(5, 4);
    expect(m.totalLength).toBeCloseTo(5, 4);
  });
});

describe('computeSnapPoint optimizations and axis guides', () => {
  const makeSquare = (idx: number, ox: number, oy: number): EntityGeometry =>
    createEntityGeometry({
      dwgHandle: `H${idx}`,
      drawingId: 'd1',
      levelId: 'L0',
      layerId: 'l0',
      entityType: 'Polyline',
      rawGeometry: {
        kind: 'Contours',
        contours: [{
          closed: true,
          vertices: [
            { x: ox, y: oy, bulge: 0 },
            { x: ox + 4, y: oy, bulge: 0 },
            { x: ox + 4, y: oy + 4, bulge: 0 },
            { x: ox, y: oy + 4, bulge: 0 },
          ],
        }],
      },
      trueColorHex: '#38BDF8',
      lineWeight: 0.25,
    });

  it('pre-filters large geometry arrays and still snaps cleanly to nearby vertex', () => {
    const geoms = Array.from({ length: 120 }, (_, i) => makeSquare(i, i * 20, 0));
    const res = computeSnapPoint(
      { x: 100.3, y: 0.2 },
      { ...DEFAULT_SNAP_SETTINGS, toleranceMeters: 2, snapToGrid: false },
      { nodes: [], geometries: geoms, flowLines: [] },
    );
    expect(res.kind).toBe('VERTEX');
    expect(res.point).toEqual({ x: 100, y: 0 });
  });

  it('snaps to horizontal/vertical axis guide from anchor when snapToAxes is active', () => {
    const res = computeSnapPoint(
      { x: 18.4, y: 10.3 },
      {
        ...DEFAULT_SNAP_SETTINGS,
        toleranceMeters: 2,
        snapToGrid: false,
        snapToVertices: false,
        snapToMidpoints: false,
        snapToIntersections: false,
        snapToNearest: false,
        snapToAxes: true,
        ortho: false,
      },
      { anchor: { x: 0, y: 10 }, nodes: [], geometries: [], flowLines: [] },
    );
    expect(res.kind).toBe('AXIS');
    expect(res.guideH).toBe(10);
    expect(res.point.y).toBe(10);
  });
});
