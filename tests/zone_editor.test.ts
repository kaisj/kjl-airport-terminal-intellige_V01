import { describe, expect, it } from 'vitest';
import {
  buildEditedRawGeometry,
  edgeMidpoint,
  getEditableZoneContour,
  insertVertexOnEdge,
  moveVertex,
  removeVertex,
  vertexHandleHalfSize,
} from '../src/engines/zoneEditor';
import { createEntityGeometry } from '../src/engines/geometryEngine';
import type { EntityGeometry, Zone } from '../src/schema/types';

function polyGeom(id: string, closed: boolean, pts: Array<[number, number]>): EntityGeometry {
  return createEntityGeometry({
    id,
    dwgHandle: id,
    drawingId: 'd1',
    levelId: 'lvl-0',
    layerId: 'layer-1',
    entityType: 'LightweightPolyline',
    rawGeometry: { kind: 'Polyline', closed, vertices: pts.map(([x, y]) => ({ x, y })) },
  });
}

const zoneOf = (refs: string[]): Zone => ({ geometryRefs: refs }) as Zone;
const byId = (geoms: EntityGeometry[]) => new Map(geoms.map((g) => [g.id, g]));

describe('zoneEditor — éligibilité à l’édition de sommets', () => {
  it('accepts a single closed polyline geometry (drawn / security zones)', () => {
    const g = polyGeom('g1', true, [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const info = getEditableZoneContour(zoneOf(['g1']), byId([g]));
    expect(info?.geometry.id).toBe('g1');
    expect(info?.contourIndex).toBe(-1);
    expect(info?.vertices).toHaveLength(4);
  });

  it('rejects multi-ref zones, open polylines, holes and unknown refs', () => {
    const closed = polyGeom('g1', true, [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const open = polyGeom('g2', false, [[0, 0], [10, 0], [10, 10]]);
    expect(getEditableZoneContour(zoneOf(['g1', 'g2']), byId([closed, open]))).toBeNull();
    expect(getEditableZoneContour(zoneOf(['g2']), byId([open]))).toBeNull();
    expect(getEditableZoneContour(zoneOf(['missing']), byId([closed]))).toBeNull();

    const withHole = createEntityGeometry({
      id: 'g3',
      dwgHandle: 'g3',
      drawingId: 'd1',
      levelId: 'lvl-0',
      layerId: 'layer-1',
      entityType: 'Region',
      rawGeometry: {
        kind: 'Contours',
        contours: [
          { closed: true, vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }] },
          { closed: true, isHole: true, vertices: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }] },
        ],
      },
    });
    expect(getEditableZoneContour(zoneOf(['g3']), byId([withHole]))).toBeNull();
  });
});

describe('zoneEditor — taille des poignées en pixels écran', () => {
  it('keeps handles at constant screen size across zoom levels and coordinate scales', () => {
    // Vue plan entier sur terminal métrique (viewBox 800 m sur 1600 px) :
    // demi-taille 8 px => 4 m dans le plan, toujours ~16 px à l'écran.
    const metric = vertexHandleHalfSize(800, 500, 1600, 1000);
    expect(metric).toBeCloseTo(4, 6);
    expect((metric * 2) / 800 * 1600).toBeCloseTo(16, 6);

    // Même plan importé en unités mm (viewBox 800 000 sur 1600 px).
    const mm = vertexHandleHalfSize(800_000, 500_000, 1600, 1000);
    expect(mm).toBeCloseTo(4000, 6);
    expect((mm * 2) / 800_000 * 1600).toBeCloseTo(16, 6);

    // Zoom avant sur une zone (viewBox 40 m) : toujours 16 px.
    const zoomed = vertexHandleHalfSize(40, 25, 1600, 1000);
    expect((zoomed * 2) / 40 * 1600).toBeCloseTo(16, 6);
  });

  it('falls back to a viewBox-relative size when the SVG rect is unknown', () => {
    expect(vertexHandleHalfSize(200, 100, 0, 0)).toBeCloseTo(1.5, 6);
    expect(vertexHandleHalfSize(100_000, 100_000, 0, 0)).toBe(2.4); // plafond du repli
  });
});

describe('zoneEditor — opérations sur les sommets', () => {
  const square = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];

  it('moves a vertex while preserving its bulge', () => {
    const bulged = [{ x: 0, y: 0, bulge: 0.5 }, ...square.slice(1)];
    const moved = moveVertex(bulged, 0, { x: -2, y: 3 });
    expect(moved[0]).toEqual({ x: -2, y: 3, bulge: 0.5 });
    expect(moved[1]).toEqual(bulged[1]);
    expect(bulged[0].x).toBe(0); // original inchangé
  });

  it('inserts a vertex at the edge midpoint (wrap-around included)', () => {
    expect(edgeMidpoint({ x: 0, y: 0 }, { x: 10, y: 4 })).toEqual({ x: 5, y: 2 });
    const ins = insertVertexOnEdge(square, 1);
    expect(ins.index).toBe(2);
    expect(ins.vertices).toHaveLength(5);
    expect(ins.vertices[2]).toEqual({ x: 10, y: 5 });
    const wrap = insertVertexOnEdge(square, 3);
    expect(wrap.vertices[4]).toEqual({ x: 0, y: 5 });
    expect(insertVertexOnEdge(square, 99).index).toBe(-1);
  });

  it('removes a vertex but never below a triangle', () => {
    expect(removeVertex(square, 0)).toHaveLength(3);
    expect(removeVertex(square.slice(0, 3), 0)).toBeNull();
    expect(removeVertex(square, 42)).toBeNull();
  });

  it('rebuilds edited raw geometry for Polyline and Contours', () => {
    const g = polyGeom('g1', true, [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const raw = buildEditedRawGeometry(g, -1, moveVertex(square, 0, { x: -3, y: -3 }));
    expect(raw.kind).toBe('Polyline');
    if (raw.kind === 'Polyline') {
      expect(raw.closed).toBe(true);
      expect(raw.vertices[0]).toEqual({ x: -3, y: -3 });
    }
  });
});
