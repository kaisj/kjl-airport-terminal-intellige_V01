import { describe, expect, it } from 'vitest';
import type { Category, ClassificationRule, EntityGeometry, Layer, Zone } from '../src/schema/types';
import { analyzeRawGeometry } from '../src/engines/geometryEngine';
import {
  auditZones,
  autoNameZonesFromGeometries,
  bulkUpdateZones,
  splitZoneWithLine,
  splitZoneWithPolyline,
} from '../src/engines/zoneAuditEngine';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';

function makeRectGeom(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: { layerId?: string; isHatch?: boolean; handle?: string } = {},
): EntityGeometry {
  const rawGeometry = {
    kind: 'Polyline' as const,
    closed: true,
    vertices: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
  const m = analyzeRawGeometry(rawGeometry);
  return {
    id,
    appUuid: `uuid-${id}`,
    dwgHandle: opts.handle ?? id,
    drawingId: 'dwg-1',
    levelId: 'lv-1',
    layerId: opts.layerId ?? 'layer-zone',
    entityType: 'Polyline',
    sourceCoordinateSystem: 'WCS',
    elevation: 0,
    normal: { x: 0, y: 0, z: 1 },
    aciColor: 4,
    trueColorHex: '#0284C7',
    isClosed: true,
    hasBulgeSegments: false,
    holeCount: 0,
    rawGeometry,
    svgPath: m.svgPath,
    fillRule: 'evenodd',
    bbox: m.bbox,
    centroid: m.centroid,
    nativeArea: m.area,
    nativePerimeter: m.perimeter,
    areaMeters2: m.area,
    perimeterMeters: m.perimeter,
    sourceHash: `hash-${id}`,
    syncStatus: 'ACTIVE',
    attributes: opts.isHatch ? { HATCH_PATTERN: 'SOLID' } : {},
  };
}

function makeZone(id: string, geom: EntityGeometry, overrides: Partial<Zone> = {}): Zone {
  return {
    id,
    code: id.toUpperCase(),
    name: `Zone A-AREA #${id}`,
    levelId: geom.levelId,
    geometryRefs: [geom.id],
    categoryId: 'cat-unclassified',
    lotId: 'lot-unassigned',
    accessRestriction: 'PUBLIC',
    areaMeters2: geom.areaMeters2,
    perimeterMeters: geom.perimeterMeters,
    theoreticalCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false, assumptions: [] },
    targetCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false, assumptions: [] },
    observations: '',
    identificationSource: 'LAYER_NAME',
    identificationConfidence: 0.4,
    identificationEvidence: '',
    verifiedByUser: false,
    adjacentZoneIds: [],
    connectedZoneIds: [],
    syncState: 'SYNCED',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const layers: Layer[] = [
  { id: 'layer-zone', drawingId: 'dwg-1', name: 'ZONE_TERMINAL', category: 'ZONING', colorHex: '#0284C7', aciColor: 4, visible: true, frozen: false, locked: false, entityCount: 5, isBackground: false },
  { id: 'layer-other', drawingId: 'dwg-1', name: 'A-ARCH-WALL', category: 'ARCH', colorHex: '#64748B', aciColor: 8, visible: true, frozen: false, locked: false, entityCount: 1, isBackground: true },
];

const categories: Category[] = [
  { id: 'cat-unclassified', code: 'UNC', name: 'Non classée', colorHex: '#94A3B8', domain: 'CUSTOM', defaultAccessLevel: 'PUBLIC' },
  { id: 'cat-checkin', code: 'CHK', name: 'Enregistrement', colorHex: '#0EA5E9', domain: 'LANDSIDE_PUBLIC', defaultAccessLevel: 'PUBLIC' },
  { id: 'cat-security', code: 'PIF', name: 'Sûreté / PIF', colorHex: '#8B5CF6', domain: 'AIRSIDE_CONTROLLED', defaultAccessLevel: 'SECURITY_RESTRICTED' },
];

const rules: ClassificationRule[] = [];

describe('zoneAuditEngine', () => {
  it('detects exact duplicates and hatch+contour same-room duplicates, keeping the best zone', () => {
    const gContour = makeRectGeom('g-contour', 0, 0, 20, 10, { layerId: 'layer-zone' });
    const gHatchInset = makeRectGeom('g-hatch', 0.4, 0.4, 19.6, 9.6, { layerId: 'layer-zone', isHatch: true });
    const gMicro = makeRectGeom('g-micro', 50, 50, 51, 51, { layerId: 'layer-other' }); // 1 m²
    const gUnique = makeRectGeom('g-uniq', 100, 100, 120, 120, { layerId: 'layer-zone' });

    const zContour = makeZone('z-contour', gContour, { name: 'Hall Départ', verifiedByUser: true, categoryId: 'cat-checkin' });
    const zHatch = makeZone('z-hatch', gHatchInset, { name: 'Zone auto hatch' });
    const zMicro = makeZone('z-micro', gMicro);
    const zUnique = makeZone('z-uniq', gUnique);

    const report = auditZones(
      [zContour, zHatch, zMicro, zUnique],
      [gContour, gHatchInset, gMicro, gUnique],
      layers,
      { minAreaM2: 2.0 },
    );

    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0].keepZoneId).toBe('z-contour');
    expect(report.duplicateGroups[0].duplicateZoneIds).toEqual(['z-hatch']);
    expect(report.microZoneIds).toEqual(['z-micro']);
    expect(report.unclassifiedZoneIds).toContain('z-uniq');
  });

  it('applies bulk updates only to targeted zones', () => {
    const g1 = makeRectGeom('g1', 0, 0, 10, 10);
    const g2 = makeRectGeom('g2', 20, 0, 30, 10);
    const z1 = makeZone('z1', g1);
    const z2 = makeZone('z2', g2);

    const res = bulkUpdateZones([z1, z2], ['z1'], {
      categoryId: 'cat-security',
      lotId: 'lot-02',
      accessRestriction: 'SECURITY_RESTRICTED',
      verifiedByUser: true,
    });
    expect(res.updatedCount).toBe(1);
    expect(res.zones[0].categoryId).toBe('cat-security');
    expect(res.zones[0].lotId).toBe('lot-02');
    expect(res.zones[0].accessRestriction).toBe('SECURITY_RESTRICTED');
    expect(res.zones[0].verifiedByUser).toBe(true);
    expect(res.zones[1].categoryId).toBe('cat-unclassified');
  });

  it('auto-names zones from CAD texts and skips verified zones unless forced', () => {
    const g1 = makeRectGeom('g1', 0, 0, 20, 10);
    const g2 = makeRectGeom('g2', 40, 0, 60, 10);
    const z1 = makeZone('z1', g1);
    const z2 = makeZone('z2', g2, { name: 'Mon Nom Manuel', verifiedByUser: true });

    const texts = [
      { handle: 'T1', text: '{\\fArial;Check-In Hall A}', position: { x: 10, y: 5 }, layer: 'TXT', levelId: 'lv-1' },
      { handle: 'T2', text: 'Security PIF', position: { x: 50, y: 5 }, layer: 'TXT', levelId: 'lv-1' },
    ];

    const res = autoNameZonesFromGeometries([z1, z2], [g1, g2], layers, texts, rules, categories);
    expect(res.renamedCount).toBe(1);
    expect(res.zones[0].name).toBe('Check-In Hall A');
    expect(res.zones[0].categoryId).toBe('cat-checkin');
    expect(res.zones[1].name).toBe('Mon Nom Manuel');

    const forced = autoNameZonesFromGeometries([z1, z2], [g1, g2], layers, texts, rules, categories, { overwriteVerified: true });
    expect(forced.zones[1].name).toBe('Security PIF');
    expect(forced.zones[1].categoryId).toBe('cat-security');
  });

  it('splits a rectangular zone cleanly along a cut line', () => {
    const g = makeRectGeom('g-rect', 0, 0, 20, 10); // 200 m²
    const z = makeZone('z-rect', g);
    const geomById = new Map([[g.id, g]]);

    const split = splitZoneWithLine(z, geomById, { x: 10, y: -5 }, { x: 10, y: 15 });
    expect(split).not.toBeNull();
    expect(split!.areaA).toBeCloseTo(100, 1);
    expect(split!.areaB).toBeCloseTo(100, 1);
    expect(split!.polyA.length).toBeGreaterThanOrEqual(4);
    expect(split!.polyB.length).toBeGreaterThanOrEqual(4);

    // Line missing polygon returns null
    expect(splitZoneWithLine(z, geomById, { x: 100, y: -5 }, { x: 100, y: 15 })).toBeNull();
  });

  it('splits concave L-shape and U-shape zones with a polygonal cut line', () => {
    const makePolyGeom = (id: string, verts: Array<{ x: number; y: number }>): EntityGeometry => {
      const rawGeometry = { kind: 'Polyline' as const, closed: true, vertices: verts };
      const m = analyzeRawGeometry(rawGeometry);
      return {
        ...makeRectGeom(id, 0, 0, 1, 1),
        rawGeometry,
        svgPath: m.svgPath,
        bbox: m.bbox,
        centroid: m.centroid,
        nativeArea: m.area,
        nativePerimeter: m.perimeter,
        areaMeters2: m.area,
        perimeterMeters: m.perimeter,
      };
    };

    // L-shape: 20x20 minus top-right 10x10 => 300 m²
    const gL = makePolyGeom('g-L', [
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 },
      { x: 10, y: 10 }, { x: 10, y: 20 }, { x: 0, y: 20 },
    ]);
    const zL = makeZone('z-L', gL);
    const lRes = splitZoneWithPolyline(zL, new Map([[gL.id, gL]]), [
      { x: -2, y: 5 },
      { x: 5, y: 5 },
      { x: 5, y: 22 },
    ]);
    expect(lRes).not.toBeNull();
    expect(lRes!.pieces).toHaveLength(2);
    const totalL = lRes!.pieces.reduce((s, p) => s + p.area, 0);
    expect(totalL).toBeCloseTo(300, 1);

    // U-shape: 30x20 minus top-center notch 10x12 => 600 - 120 = 480 m²
    const gU = makePolyGeom('g-U', [
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 },
      { x: 20, y: 20 }, { x: 20, y: 8 }, { x: 10, y: 8 },
      { x: 10, y: 20 }, { x: 0, y: 20 },
    ]);
    const zU = makeZone('z-U', gU);
    // Horizontal cut across both arms at y = 14 produces 3 distinct zones:
    // left arm top (10x6 = 60), right arm top (10x6 = 60), base U (360)
    const uRes = splitZoneWithPolyline(zU, new Map([[gU.id, gU]]), [
      { x: -5, y: 14 },
      { x: 35, y: 14 },
    ]);
    expect(uRes).not.toBeNull();
    expect(uRes!.pieces).toHaveLength(3);
    const areasU = uRes!.pieces.map((p) => p.area).sort((a, b) => a - b);
    expect(areasU[0]).toBeCloseTo(60, 1);
    expect(areasU[1]).toBeCloseTo(60, 1);
    expect(areasU[2]).toBeCloseTo(360, 1);
  });

  it('splits a rectangle into 3+ distinct entities with a zig-zag polyline and prunes dangling cuts', () => {
    const g = makeRectGeom('g-zz', 0, 0, 30, 10); // 300 m²
    const z = makeZone('z-zz', g);
    const geomById = new Map([[g.id, g]]);

    // Zig-zag crossing the top and bottom edges twice => 3 parts
    const res = splitZoneWithPolyline(z, geomById, [
      { x: 10, y: -2 },
      { x: 10, y: 12 },
      { x: 20, y: 12 },
      { x: 20, y: -2 },
    ]);
    expect(res).not.toBeNull();
    expect(res!.pieces).toHaveLength(3);
    expect(res!.pieces.reduce((s, p) => s + p.area, 0)).toBeCloseTo(300, 1);

    // Cut snapped directly to exact corner vertices (diagonal split)
    const diag = splitZoneWithPolyline(z, geomById, [
      { x: 0, y: 0 },
      { x: 30, y: 10 },
    ]);
    expect(diag).not.toBeNull();
    expect(diag!.pieces).toHaveLength(2);
    expect(diag!.pieces[0].area).toBeCloseTo(150, 1);
    expect(diag!.pieces[1].area).toBeCloseTo(150, 1);

    // Cut that only pokes inside without reaching another edge => null
    expect(splitZoneWithPolyline(z, geomById, [{ x: -5, y: 5 }, { x: 10, y: 5 }])).toBeNull();
    // Cut completely outside => null
    expect(splitZoneWithPolyline(z, geomById, [{ x: 40, y: 0 }, { x: 40, y: 10 }])).toBeNull();
  });

  it('handles a closed self-intersecting polygonal loop inside a zone', () => {
    const g = makeRectGeom('g-loop', 0, 0, 20, 20); // 400 m²
    const z = makeZone('z-loop', g);
    const geomById = new Map([[g.id, g]]);

    // Crosses from bottom edge, loops through middle, exits right edge
    const res = splitZoneWithPolyline(z, geomById, [
      { x: 5, y: -2 },
      { x: 5, y: 15 },
      { x: 15, y: 15 },
      { x: 15, y: 5 },
      { x: 2, y: 5 },
      { x: 2, y: 12 },
      { x: 22, y: 12 },
    ]);
    expect(res).not.toBeNull();
    expect(res!.pieces.length).toBeGreaterThanOrEqual(4);
    expect(res!.pieces.reduce((s, p) => s + p.area, 0)).toBeCloseTo(400, 1);
  });

  it('produces unique zone.id, geom.id and dwgHandle when building all split pieces synchronously', () => {
    const g = makeRectGeom('g-arl', 0, 0, 15, 28.6); // ~429 m² like ARL-01
    const z = makeZone('z-arl', g, { code: 'ARL-01', name: 'ARL-01' });
    const split = splitZoneWithPolyline(z, new Map([[g.id, g]]), [
      { x: -2, y: 21.7 },
      { x: 17, y: 21.7 },
    ]);
    expect(split).not.toBeNull();
    expect(split!.pieces).toHaveLength(2);

    const built = split!.pieces.map((pc, idx) =>
      buildZoneFromPolygon({
        vertices: pc.vertices.map((v) => ({ x: v.x, y: v.y })),
        code: `ARL-01-${idx === 0 ? 'A' : 'B'}`,
        name: `ARL-01 — ${idx === 0 ? 'A' : 'B'}`,
        categoryId: 'cat-unclassified',
        accessRestriction: 'PUBLIC',
        levelId: 'lv-1',
        drawingId: 'dwg-1',
        layerId: 'layer-zone',
        idSuffix: idx === 0 ? 'A' : 'B',
      }),
    );

    const zoneIds = new Set(built.map((b) => b.zone.id));
    const geomIds = new Set(built.map((b) => b.geometry.id));
    const handles = new Set(built.map((b) => b.geometry.dwgHandle));
    expect(zoneIds.size).toBe(2);
    expect(geomIds.size).toBe(2);
    expect(handles.size).toBe(2);
    expect(built[0].zone.areaMeters2 + built[1].zone.areaMeters2).toBeCloseTo(g.areaMeters2, 1);
  });
});
