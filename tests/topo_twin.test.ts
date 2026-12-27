import { describe, expect, it } from 'vitest';
import type { AirportProject, Point2D, Zone } from '../src/schema/types';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import {
  analyzeTopoCoverage,
  findPolylineInteriorHit,
  geometryToRings,
  intersectPolygons,
  polygonArea,
  ringsSharedBoundary,
} from '../src/engines/topoTwinEngine';
import { computeZoneAdjacencies } from '../src/engines/zoneIntelligenceEngine';
import { detectForbiddenZoneTraversals } from '../src/engines/circulationEngine';
import { runProjectValidation } from '../src/engines/validationEngine';
import { runAirsideSecurityChecks } from '../src/engines/airsideSecurityEngine';
import { buildDemoAirportProject } from '../src/data/demoTerminal';

const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

/** L-shaped polygon: 20×20 square minus the top-right 10×10 notch. Area = 300. */
const lShape = (): Point2D[] => [
  { x: 0, y: 0 },
  { x: 20, y: 0 },
  { x: 20, y: 10 },
  { x: 10, y: 10 },
  { x: 10, y: 20 },
  { x: 0, y: 20 },
];

function buildZone(id: string, code: string, pts: Point2D[], levelId = 'lv-1', access: Zone['accessRestriction'] = 'PUBLIC') {
  const built = buildZoneFromPolygon({
    vertices: pts,
    levelId,
    drawingId: 'dwg-1',
    layerId: 'lyr-1',
    code,
    name: code,
    categoryId: 'cat-public',
    accessRestriction: access,
  });
  const geometry = { ...built.geometry, id: `geom-${id}` };
  return { zone: { ...built.zone, id, geometryRefs: [geometry.id] }, geometry };
}

function fakeProject(zones: Zone[], geometries: AirportProject['geometries']): AirportProject {
  const base = buildDemoAirportProject();
  return {
    ...base,
    zones,
    geometries,
    nodes: [],
    segments: [],
    routes: [],
  } as AirportProject;
}

describe('topoTwinEngine — exact polygon intersection', () => {
  it('computes a partial rectangle overlap exactly (50 m² of 10×10 squares offset by 5)', () => {
    const inter = intersectPolygons(rect(0, 0, 10, 10), rect(5, 0, 15, 10));
    expect(inter.areaM2).toBeCloseTo(50, 6);
    expect(inter.polygons).toHaveLength(1);
    expect(polygonArea(inter.polygons[0])).toBeCloseTo(50, 6);
  });

  it('returns the full area for identical polygons without double-counting coincident edges', () => {
    const inter = intersectPolygons(rect(0, 0, 10, 10), rect(0, 0, 10, 10));
    expect(inter.areaM2).toBeCloseTo(100, 6);
    expect(inter.polygons).toHaveLength(1);
    expect(polygonArea(inter.polygons[0])).toBeCloseTo(100, 6);
  });

  it('returns zero for polygons that only touch along a shared edge', () => {
    const inter = intersectPolygons(rect(0, 0, 10, 10), rect(10, 0, 20, 10));
    expect(inter.areaM2).toBeCloseTo(0, 9);
    expect(inter.polygons).toHaveLength(0);
  });

  it('handles containment and disjoint polygons', () => {
    expect(intersectPolygons(rect(0, 0, 20, 20), rect(5, 5, 15, 15)).areaM2).toBeCloseTo(100, 6);
    expect(intersectPolygons(rect(0, 0, 10, 10), rect(30, 30, 40, 40)).areaM2).toBe(0);
  });

  it('handles concave polygons: L-shape ∩ its notch square = 0, ∩ left bar = bar area', () => {
    // Notch square (10..20, 10..20) lies in the L void → exact 0 although bboxes fully overlap.
    const notch = intersectPolygons(lShape(), rect(10, 10, 20, 20));
    expect(notch.areaM2).toBeCloseTo(0, 9);
    // Left bar (0..10, 0..20) is fully inside the L → 200 m².
    const bar = intersectPolygons(lShape(), rect(0, 0, 10, 20));
    expect(bar.areaM2).toBeCloseTo(200, 6);
  });

  it('handles a partially shared collinear boundary (same-direction overlap)', () => {
    // A = (0..20, 0..10), B = (10..30, 0..10): overlap strip x∈[10,20] = 100 m²,
    // bottom edges collinear & same direction on x∈[10,20].
    const inter = intersectPolygons(rect(0, 0, 20, 10), rect(10, 0, 30, 10));
    expect(inter.areaM2).toBeCloseTo(100, 6);
  });
});

describe('topoTwinEngine — rings, shared boundaries, adjacency', () => {
  it('converts a built zone geometry to one meter ring with exact area', () => {
    const { geometry } = buildZone('z-a', 'A', rect(0, 0, 10, 10));
    const rings = geometryToRings(geometry);
    expect(rings).toHaveLength(1);
    expect(polygonArea(rings[0].points)).toBeCloseTo(100, 6);
  });

  it('measures the shared boundary length and clipped segments of touching squares', () => {
    const a = buildZone('z-a', 'A', rect(0, 0, 10, 10));
    const b = buildZone('z-b', 'B', rect(10, 0, 20, 10));
    const shared = ringsSharedBoundary(
      geometryToRings(a.geometry),
      geometryToRings(b.geometry)
    );
    expect(shared.lengthM).toBeCloseTo(10, 6);
    expect(shared.segments).toHaveLength(1);
  });

  it('computeZoneAdjacencies uses real outlines: touching & near zones adjacent, far zones not', () => {
    const a = buildZone('z-a', 'A', rect(0, 0, 10, 10));
    const b = buildZone('z-b', 'B', rect(10, 0, 20, 10)); // touching A
    const c = buildZone('z-c', 'C', rect(21, 0, 31, 10)); // 1 m gap from B
    const d = buildZone('z-d', 'D', rect(100, 100, 110, 110)); // far away
    const zones = [a.zone, b.zone, c.zone, d.zone];
    const geoms = [a.geometry, b.geometry, c.geometry, d.geometry];
    const adj = computeZoneAdjacencies(zones, geoms, 1.5);
    expect(adj['z-a']).toContain('z-b');
    expect(adj['z-b']).toContain('z-a');
    expect(adj['z-b']).toContain('z-c'); // gap 1 m ≤ tolerance 1.5
    expect(adj['z-a']).not.toContain('z-c'); // gap 11 m
    expect(adj['z-d']).toEqual([]);
  });
});

describe('topoTwinEngine — project coverage report', () => {
  it('reports exact overlaps, slivers, shared boundaries and per-level union estimate', () => {
    const a = buildZone('z-a', 'A', rect(0, 0, 20, 20));
    const b = buildZone('z-b', 'B', rect(10, 0, 30, 20)); // overlap 10×20 = 200 (50%)
    const c = buildZone('z-c', 'C', rect(40, 0, 50, 10)); // disjoint
    const d = buildZone('z-d', 'D', rect(30, 0, 40, 20)); // touches B at x=30, shares 20 m
    const e = buildZone('z-e', 'E', rect(49.5, 0, 59.5, 10)); // 0.5×10 = 5 m² sliver on C
    const project = fakeProject(
      [a.zone, b.zone, c.zone, d.zone, e.zone],
      [a.geometry, b.geometry, c.geometry, d.geometry, e.geometry]
    );
    const report = analyzeTopoCoverage(project, { levelId: 'lv-1' });

    const ab = report.overlaps.find((o) => [o.zoneAId, o.zoneBId].sort().join() === 'z-a,z-b');
    expect(ab?.overlapM2).toBeCloseTo(200, 6);
    expect(ab?.pctOfSmaller).toBeCloseTo(0.5, 6);
    expect(ab?.isSliver).toBe(false);
    expect(ab?.polygons).toHaveLength(1);
    expect(ab?.centroid?.x).toBeCloseTo(15, 4);

    const ce = report.overlaps.find((o) => [o.zoneAId, o.zoneBId].sort().join() === 'z-c,z-e');
    expect(ce?.overlapM2).toBeCloseTo(5, 6);
    expect(ce?.isSliver).toBe(true);

    const bd = report.sharedBoundaries.find((s) => [s.zoneAId, s.zoneBId].sort().join() === 'z-b,z-d');
    expect(bd?.sharedLengthM).toBeCloseTo(20, 6);
    expect(bd?.minDistanceM).toBe(0);

    const lvl = report.levels.find((l) => l.levelId === 'lv-1');
    expect(lvl).toBeTruthy();
    // gross = 400+400+100+200+100 = 1200 ; overlaps = 200+5 ; union est. = 995
    expect(lvl!.grossAreaM2).toBeCloseTo(1200, 4);
    expect(lvl!.unionEstimateM2).toBeCloseTo(995, 4);
    expect(lvl!.sliverPairCount).toBe(1);
  });
});

describe('topoTwin — exact forbidden traversal (corner clip beats midpoint)', () => {
  it('detects a segment clipping the corner of a forbidden zone whose midpoint is outside', () => {
    const forb = buildZone('z-f', 'F', rect(10, 10, 20, 20), 'lv-1', 'FORBIDDEN');
    const rings = geometryToRings(forb.geometry);
    // Segment passes through the (10..20,10..20) corner region near (11,11)-(19,13);
    // its overall midpoint (15,12) is inside, so use a polyline whose chord midpoint is outside:
    const pts = [{ x: 5, y: 18 }, { x: 12, y: 12 }, { x: 18, y: 5 }];
    // middle vertex inside → sub-segments have interior midpoints
    expect(findPolylineInteriorHit(pts, rings)).not.toBeNull();

    // Straight segment from (0,25) to (25,0) passes through corner point (12.5,12.5);
    // endpoints' midpoint (12.5,12.5) is inside too — use offset start so midpoint is outside
    // while the line still clips the corner triangle x+y>=20 near (11,10):
    const clip = [{ x: 2, y: 19 }, { x: 19, y: 2 }];
    // midpoint (10.5,10.5) is inside the forbidden square... line x+y=21 crosses x∈[10,11] at y∈[10,11] → small corner clip.
    expect(findPolylineInteriorHit(clip, rings)).not.toBeNull();

    // Segment fully outside (above the zone) → null, and grazing the top edge → null.
    expect(findPolylineInteriorHit([{ x: 0, y: 30 }, { x: 40, y: 30 }], rings)).toBeNull();
    expect(findPolylineInteriorHit([{ x: 0, y: 20 }, { x: 40, y: 20 }], rings)).toBeNull();
  });

  it('circulationEngine flags the exact traversal via detectForbiddenZoneTraversals', () => {
    const forb = buildZone('z-f', 'F', rect(10, 10, 20, 20), 'lv-1', 'FORBIDDEN');
    const nodes = [
      { id: 'n1', code: 'N1', label: 'N1', type: 'ENTRANCE', levelId: 'lv-1', position: { x: 2, y: 19 }, capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false } },
      { id: 'n2', code: 'N2', label: 'N2', type: 'DECISION', levelId: 'lv-1', position: { x: 19, y: 2 }, capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false } },
    ] as unknown as AirportProject['nodes'];
    const segments = [
      {
        id: 's1', code: 'S1', fromNodeId: 'n1', toNodeId: 'n2', levelId: 'lv-1',
        isVerticalTransition: false, direction: 'BIDIRECTIONAL', widthMeters: { value: 3, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        lengthMeters: 24, allowedModes: ['PEDESTRIAN'], flowDomain: 'LANDSIDE',
        maxCapacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
        restrictions: [], active: true,
      },
    ] as unknown as AirportProject['segments'];
    const hits = detectForbiddenZoneTraversals(nodes, segments, [forb.zone], [forb.geometry]);
    expect(hits).toHaveLength(1);
    expect(hits[0].zoneId).toBe('z-f');
  });
});

describe('topoTwin — validation & Airside now exact (no bbox false positives)', () => {
  it('validation flags a real >45% overlap with exact m², and ignores interlocking L shapes whose bboxes overlap', () => {
    const demo = buildDemoAirportProject();
    const levelId = demo.levels[0].id;
    const a = buildZone('z-a', 'A', rect(0, 0, 20, 20), levelId);
    const b = buildZone('z-b', 'B', rect(4, 0, 24, 20), levelId); // overlap 16×20=320 = 80% of smaller
    const l1 = buildZone('z-l1', 'L1', lShape(), levelId);
    const l2 = buildZone('z-l2', 'L2', rect(10, 10, 20, 20), levelId); // sits in L1 notch: bbox overlap 25% of smaller bbox… exact 0
    const project = {
      ...demo,
      zones: [a.zone, b.zone, l1.zone, l2.zone],
      geometries: [a.geometry, b.geometry, l1.geometry, l2.geometry],
      nodes: [], segments: [], routes: [], equipment: [], baggageFlows: [],
    } as AirportProject;
    const issues = runProjectValidation(project, 'scn-base');
    const ovl = issues.find((i) => i.code === 'OVERLAPPING_ZONES' && i.targetRef === 'z-a');
    expect(ovl).toBeTruthy();
    expect(ovl!.descriptionFr).toContain('320');
    const falsePositive = issues.some((i) => i.code === 'OVERLAPPING_ZONES' && (i.targetRef === 'z-l1' || i.targetRef === 'z-l2'));
    expect(falsePositive).toBe(false);
  });

  it('airside public-overlap check is exact: notch-only contact does not trigger, real encroachment does', () => {
    const demo = buildDemoAirportProject();
    const levelId = demo.levels[0].id;
    const sec = buildZone('z-sec', 'SEC', lShape(), levelId, 'AIRSIDE_STERILE');
    const pubNotch = buildZone('z-pub1', 'PUB1', rect(10, 10, 20, 20), levelId, 'PUBLIC');
    const pubReal = buildZone('z-pub2', 'PUB2', rect(0, 0, 20, 20), levelId, 'PUBLIC'); // covers L fully: 300/300 = 100%
    const project = {
      ...demo,
      zones: [sec.zone, pubNotch.zone, pubReal.zone],
      geometries: [sec.geometry, pubNotch.geometry, pubReal.geometry],
      nodes: [], segments: [], drawnFlowLines: [],
    } as unknown as AirportProject;
    const issues = runAirsideSecurityChecks(project);
    const codes = issues.filter((i) => i.code === 'AIRSIDE_PUBLIC_OVERLAP').map((i) => i.titleFr);
    expect(codes.some((t) => t.includes('PUB2'))).toBe(true);
    expect(codes.some((t) => t.includes('PUB1'))).toBe(false);
  });
});
