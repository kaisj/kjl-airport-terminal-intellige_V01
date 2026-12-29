import { describe, expect, it } from 'vitest';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import {
  computeSyncPlan,
  defaultSyncLayerForOpening,
  exportSyncPlanCsv,
  openingSyncHash,
  openingSyncUuid,
  syncPlanOperations,
} from '../src/engines/syncOpsEngine';
import { snapOpeningToSharedBoundary } from '../src/engines/openingEngine';
import { evaluateHourlyPulse } from '../src/engines/pulseTimelineEngine';
import {
  applyIncrementalDiff,
  computeIncrementalDiff,
  type IncomingContourCandidate,
} from '../src/engines/incrementalImportEngine';
import { resolveTopoSlivers } from '../src/engines/zoneAuditEngine';
import { analyzeTopoCoverage } from '../src/engines/topoTwinEngine';
import type { AirportProject, Opening } from '../src/schema/types';

function makeTwoAdjacentZonesProject(): AirportProject {
  const base = buildDemoAirportProject();
  const levelId = base.levels[0].id;
  const layerId = base.layers[0].id;
  const drawingId = base.drawings[0].id;
  const catId = base.categories[0].id;

  const left = buildZoneFromPolygon({
    drawingId,
    levelId,
    layerId,
    vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    code: 'Z-A',
    name: 'Zone Alpha',
    categoryId: catId,
    accessRestriction: 'PUBLIC',
    idSuffix: 'TA',
  })!;
  const right = buildZoneFromPolygon({
    drawingId,
    levelId,
    layerId,
    vertices: [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }],
    code: 'Z-B',
    name: 'Zone Beta',
    categoryId: catId,
    accessRestriction: 'SECURITY_RESTRICTED',
    idSuffix: 'TB',
  })!;

  const opening: Opening = {
    id: 'op-test-1',
    code: 'OP-01',
    name: 'OP-01 · Z-A ↔ Z-B',
    levelId,
    zoneAId: left.zone.id,
    zoneBId: right.zone.id,
    kind: 'AIRLOCK_SAS',
    position: { x: 10, y: 5 },
    angleRad: Math.PI / 2,
    widthMeters: { value: 1.8, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    direction: 'BIDIRECTIONAL',
    state: 'CONTROLLED',
    source: 'MANUAL',
    confidence: 1,
    evidenceFr: 'Test',
    evidenceEn: 'Test',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  return {
    ...base,
    zones: [left.zone, right.zone],
    geometries: [left.geometry, right.geometry],
    openings: [opening],
  };
}

describe('SyncOps (Zones + Ouvertures)', () => {
  it('plans create, skip, update, and retire for openings alongside zones', () => {
    const project = makeTwoAdjacentZonesProject();
    const op = project.openings![0];

    const planAll = computeSyncPlan(project, [], { includeOpenings: true });
    expect(planAll.byKind?.ZONE.create).toBe(2);
    expect(planAll.byKind?.OPENING.create).toBe(1);

    const opsPayload = syncPlanOperations(planAll);
    const opPayload = opsPayload.find((p) => p.entityKind === 'OPENING');
    expect(opPayload).toBeDefined();
    expect(opPayload?.layer).toBe('KJL_OPENING_AIRLOCK_SAS');
    expect(opPayload?.closed).toBe(false);

    const csv = exportSyncPlanCsv(planAll, 'fr');
    expect(csv).toContain('OPENING');
    expect(csv).toContain('OP-01');

    // Already synced identically -> skip
    const layer = defaultSyncLayerForOpening(op);
    const planSkip = computeSyncPlan(project, [
      {
        handle: 'H-OP-1',
        layer,
        type: 'LWPOLYLINE',
        uuid: openingSyncUuid(op.id),
        zoneCode: op.code,
        hash: openingSyncHash(op, layer),
        closed: false,
        vertexCount: 2,
        colorIndex: 256,
        entityKind: 'OPENING',
      },
      {
        handle: 'H-ORPHAN',
        layer: 'KJL_OPENING_DOOR',
        type: 'LWPOLYLINE',
        uuid: 'orphan-opening-uuid',
        zoneCode: 'OP-99',
        hash: 'deadbeef',
        closed: false,
        vertexCount: 2,
        colorIndex: 256,
        entityKind: 'OPENING',
      },
    ]);
    const opSkip = planSkip.items.find((i) => i.openingId === op.id);
    const opRetire = planSkip.items.find((i) => i.uuid === 'orphan-opening-uuid');
    expect(opSkip?.action).toBe('skip');
    expect(opRetire?.action).toBe('retire');
    expect(opRetire?.entityKind).toBe('OPENING');
  });
});

describe('snapOpeningToSharedBoundary', () => {
  it('snaps a dragged point exactly onto the shared vertical wall', () => {
    const project = makeTwoAdjacentZonesProject();
    const op = project.openings![0];
    const snapped = snapOpeningToSharedBoundary(op, { x: 12.4, y: 7.5 }, project);
    expect(snapped.position.x).toBeCloseTo(10, 3);
    expect(snapped.position.y).toBeCloseTo(7.5, 3);
  });
});

describe('evaluateHourlyPulse', () => {
  it('distinguishes night lull from evening peak', () => {
    const night = evaluateHourlyPulse(2.0);
    const peak = evaluateHourlyPulse(18.0);
    expect(night.level).toBe('FLUIDE');
    expect(peak.loadPct).toBeGreaterThan(night.loadPct);
    expect(peak.level).toBe('CRITIQUE');
    expect(peak.label).toBe('18:00');
  });
});

describe('incrementalImportEngine', () => {
  it('preserves existing metadata on updated zones and keeps missing zones by default', () => {
    const project = makeTwoAdjacentZonesProject();
    const levelId = project.levels[0].id;
    const incoming: IncomingContourCandidate[] = [
      {
        key: 'inc-updated-a',
        layer: 'A-ZONE',
        // Slightly expanded Zone A (10 -> 11 m width)
        vertices: [{ x: 0, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 10 }, { x: 0, y: 10 }],
        centroid: { x: 5.5, y: 5 },
        areaM2: 110,
        bbox: { minX: 0, minY: 0, maxX: 11, maxY: 10 },
      },
      {
        key: 'inc-new-c',
        layer: 'A-NEW',
        vertices: [{ x: 40, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 10 }, { x: 40, y: 10 }],
        centroid: { x: 45, y: 5 },
        areaM2: 100,
        bbox: { minX: 40, minY: 0, maxX: 50, maxY: 10 },
      },
    ];

    const report = computeIncrementalDiff(project, levelId, incoming, 'rev2.dxf');
    expect(report.counts.updated).toBe(1);
    expect(report.counts.added).toBe(1);
    expect(report.counts.removed).toBe(1);

    const removedItem = report.items.find((i) => i.status === 'removed')!;
    expect(removedItem.defaultSelected).toBe(false);

    const defaultSel = new Set(report.items.filter((i) => i.defaultSelected).map((i) => i.id));
    const applied = applyIncrementalDiff(project, report, defaultSel);
    expect(applied.updatedCount).toBe(1);
    expect(applied.addedCount).toBe(1);
    expect(applied.removedCount).toBe(0);

    const updatedZoneA = applied.nextProject.zones.find((z) => z.code === 'Z-A')!;
    expect(updatedZoneA.name).toBe('Zone Alpha');
    expect(updatedZoneA.areaMeters2).toBeCloseTo(110, 1);
    expect(applied.nextProject.zones.find((z) => z.code === 'Z-B')).toBeDefined();
  });
});

describe('resolveTopoSlivers', () => {
  it('fixes a small sliver overlap without deleting either zone', () => {
    const base = buildDemoAirportProject();
    const levelId = base.levels[0].id;
    const layerId = base.layers[0].id;
    const drawingId = base.drawings[0].id;
    const catId = base.categories[0].id;

    // Large zone: 0..20 x 0..20 (400 m²). Smaller zone slightly overlaps by 0.2 m x 10 m = 2 m² (sliver <= 1% or thin < 0.75 m).
    const big = buildZoneFromPolygon({
      drawingId,
      levelId,
      layerId,
      vertices: [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }],
      code: 'BIG',
      name: 'Big',
      categoryId: catId,
      accessRestriction: 'PUBLIC',
      idSuffix: 'SL1',
    })!;
    const small = buildZoneFromPolygon({
      drawingId,
      levelId,
      layerId,
      vertices: [{ x: 19.8, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 19.8, y: 10 }],
      code: 'SML',
      name: 'Small',
      categoryId: catId,
      accessRestriction: 'PUBLIC',
      idSuffix: 'SL2',
    })!;

    const project: AirportProject = {
      ...base,
      zones: [big.zone, small.zone],
      geometries: [big.geometry, small.geometry],
    };

    const before = analyzeTopoCoverage(project, { levelId });
    expect(before.overlaps.length).toBe(1);
    expect(before.overlaps[0].isSliver).toBe(true);

    const fixed = resolveTopoSlivers(project, { levelId });
    expect(fixed.resolvedCount).toBe(1);
    expect(fixed.nextZones.length).toBe(2);

    const after = analyzeTopoCoverage({ ...project, zones: fixed.nextZones, geometries: fixed.nextGeometries }, { levelId });
    expect(after.overlaps.length).toBe(0);
  });
});
