import { describe, expect, it } from 'vitest';
import type { Category, ClassificationRule, EntityGeometry, Layer, Zone } from '../src/schema/types';
import { analyzeRawGeometry } from '../src/engines/geometryEngine';
import {
  auditZones,
  autoNameZonesFromGeometries,
  bulkUpdateZones,
  splitZoneWithLine,
} from '../src/engines/zoneAuditEngine';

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
});
