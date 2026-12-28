import { describe, expect, it } from 'vitest';
import type { AirportProject, Point2D, Zone } from '../src/schema/types';
import type { BridgeProxyResult } from '../src/services/bridgeClient';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import {
  computeSyncPlan,
  defaultSyncLayerForZone,
  syncPlanOperations,
  zoneOuterRingMeters,
  zoneSyncHash,
  zoneSyncUuid,
  type ScannedSyncEntity,
} from '../src/engines/syncOpsEngine';
import { applySyncOps, planToOperations, rollbackSyncOps, scanSyncOps } from '../src/services/syncOps';
import type { BridgeCallFn } from '../src/services/drawingImport';

const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

function buildZone(id: string, code: string, pts: Point2D[]) {
  const built = buildZoneFromPolygon({
    vertices: pts,
    levelId: 'lv-1',
    drawingId: 'dwg-1',
    layerId: 'lyr-1',
    code,
    name: code,
    categoryId: 'cat-public-hall',
    accessRestriction: 'PUBLIC',
  });
  const geometry = { ...built.geometry, id: `geom-${id}` };
  return { zone: { ...built.zone, id, geometryRefs: [geometry.id] } as Zone, geometry };
}

function fakeProject(zones: Zone[], geometries: AirportProject['geometries']): AirportProject {
  const base = buildDemoAirportProject();
  return { ...base, zones, geometries, nodes: [], segments: [], routes: [], openings: [] } as AirportProject;
}

function twoZoneProject() {
  const a = buildZone('z-a', 'A01', rect(0, 0, 20, 10));
  const b = buildZone('z-b', 'B02', rect(20, 0, 40, 10));
  return { project: fakeProject([a.zone, b.zone], [a.geometry, b.geometry]), a, b };
}

describe('syncOpsEngine — identities & hash', () => {
  it('zoneSyncUuid is deterministic and zone-specific', () => {
    expect(zoneSyncUuid('z-a')).toBe(zoneSyncUuid('z-a'));
    expect(zoneSyncUuid('z-a')).not.toBe(zoneSyncUuid('z-b'));
    expect(zoneSyncUuid('z-a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('defaultSyncLayerForZone builds KJL_ZONE_<CODE> and sanitizes accents/spaces', () => {
    const { a } = twoZoneProject();
    expect(defaultSyncLayerForZone(a.zone)).toBe('KJL_ZONE_A01');
    const accented = { ...a.zone, code: 'Salle Départs 1' } as Zone;
    expect(defaultSyncLayerForZone(accented)).toBe('KJL_ZONE_SALLE_DEPARTS_1');
  });

  it('zoneSyncHash changes when a vertex moves, stable otherwise', () => {
    const ring = rect(0, 0, 10, 10);
    const h1 = zoneSyncHash('A01', 'KJL_ZONE_A01', ring);
    expect(zoneSyncHash('A01', 'KJL_ZONE_A01', ring.map((p) => ({ ...p })))).toBe(h1);
    const moved = ring.map((p, i) => (i === 0 ? { ...p, x: p.x + 0.5 } : p));
    expect(zoneSyncHash('A01', 'KJL_ZONE_A01', moved)).not.toBe(h1);
    expect(zoneSyncHash('A01', 'OTHER_LAYER', ring)).not.toBe(h1);
  });
});

describe('syncOpsEngine — outer ring extraction', () => {
  it('returns the zone outer ring in meters (4 vertices for a rectangle)', () => {
    const { project, a } = twoZoneProject();
    const ring = zoneOuterRingMeters(project, a.zone);
    expect(ring).not.toBeNull();
    expect(ring!.length).toBe(4);
    expect(ring!).toEqual(rect(0, 0, 20, 10));
  });

  it('returns null for a zone without geometry reference', () => {
    const { project, a } = twoZoneProject();
    const orphan = { ...a.zone, id: 'z-orphan', geometryRefs: [] } as Zone;
    expect(zoneOuterRingMeters(project, orphan)).toBeNull();
  });
});

describe('syncOpsEngine — computeSyncPlan', () => {
  it('empty scan → every zone with geometry is a create, operations carry points/hash', () => {
    const { project, a } = twoZoneProject();
    const plan = computeSyncPlan(project, []);
    expect(plan.counts).toEqual({ create: 2, update: 0, retire: 0, skip: 0 });
    const itemA = plan.items.find((i) => i.zoneId === 'z-a')!;
    expect(itemA.action).toBe('create');
    expect(itemA.layer).toBe('KJL_ZONE_A01');
    expect(itemA.points).toHaveLength(4);
    expect(itemA.hash).toBeTruthy();
    expect(itemA.uuid).toBe(zoneSyncUuid(a.zone.id));

    const ops = syncPlanOperations(plan);
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ action: 'create', zoneCode: 'A01', layer: 'KJL_ZONE_A01' });
    expect(Array.isArray(ops[0].points)).toBe(true);
  });

  it('identical published entity (uuid+hash+layer) → skip; drifted hash → update with handle', () => {
    const { project, a, b } = twoZoneProject();
    const ringA = zoneOuterRingMeters(project, a.zone)!;
    const scanned: ScannedSyncEntity[] = [
      {
        handle: '1A2',
        layer: 'KJL_ZONE_A01',
        type: 'LWPOLYLINE',
        uuid: zoneSyncUuid(a.zone.id),
        zoneCode: 'A01',
        hash: zoneSyncHash('A01', 'KJL_ZONE_A01', ringA),
        closed: true,
        vertexCount: 4,
        colorIndex: 1,
      },
      {
        handle: '1B3',
        layer: 'KJL_ZONE_B02',
        type: 'LWPOLYLINE',
        uuid: zoneSyncUuid(b.zone.id),
        zoneCode: 'B02',
        hash: 'deadbeef',
        closed: true,
        vertexCount: 4,
        colorIndex: 1,
      },
    ];
    const plan = computeSyncPlan(project, scanned);
    expect(plan.counts).toEqual({ create: 0, update: 1, retire: 0, skip: 1 });
    const upd = plan.items.find((i) => i.action === 'update')!;
    expect(upd.zoneId).toBe('z-b');
    expect(upd.existingHandle).toBe('1B3');
    expect(upd.points).toHaveLength(4);
  });

  it('orphan published entity (unknown uuid) → retire proposal; zone without geometry → skip', () => {
    const { project, a } = twoZoneProject();
    const orphanZone = { ...a.zone, id: 'z-orphan', code: 'ORPH', geometryRefs: [] } as Zone;
    const proj = { ...project, zones: [...project.zones, orphanZone] } as AirportProject;
    const scanned: ScannedSyncEntity[] = [
      {
        handle: '9F9',
        layer: 'KJL_ZONE_OLD',
        type: 'LWPOLYLINE',
        uuid: '11111111-2222-4333-8444-555555555555',
        zoneCode: 'OLD',
        hash: 'abcd1234',
        closed: true,
        vertexCount: 5,
        colorIndex: 256,
      },
    ];
    const plan = computeSyncPlan(proj, scanned);
    expect(plan.counts.retire).toBe(1);
    expect(plan.counts.skip).toBe(1); // orphan zone without geometry
    expect(plan.counts.create).toBe(2);
    const retire = plan.items.find((i) => i.action === 'retire')!;
    expect(retire.existingHandle).toBe('9F9');
    expect(retire.layer).toBe('KJL_ZONE_OLD');

    const ops = syncPlanOperations(plan);
    expect(ops.map((o) => o.action)).toEqual(['create', 'create', 'retire']);
    expect(ops[2]).toMatchObject({ handle: '9F9', points: [] });
  });
});

function fakeBridge(data: unknown, ok = true, status = 200): BridgeCallFn {
  return async (): Promise<BridgeProxyResult> => ({
    ok,
    status,
    elapsedMs: 1,
    simulated: false,
    url: 'http://127.0.0.1:5280',
    data,
  });
}

describe('syncOps service — scan/apply/rollback', () => {
  it('scanSyncOps maps Bridge entities', async () => {
    const callBridge = fakeBridge({
      ok: true,
      simulation: false,
      entities: [
        { handle: '1A2', layer: 'KJL_ZONE_A01', type: 'LWPOLYLINE', uuid: 'u-1', zoneCode: 'A01', hash: 'h1', closed: true, vertexCount: 4, colorIndex: 1 },
      ],
    });
    const res = await scanSyncOps({ callBridge });
    expect(res.ok).toBe(true);
    expect(res.entities).toHaveLength(1);
    expect(res.entities[0]).toMatchObject({ handle: '1A2', uuid: 'u-1', vertexCount: 4 });
  });

  it('scanSyncOps never treats DEMO SIMULATION as a real scan', async () => {
    const callBridge = fakeBridge({ ok: true, simulated: true, entities: [] });
    const res = await scanSyncOps({ callBridge });
    expect(res.ok).toBe(false);
    expect(res.simulated).toBe(true);
    expect(res.error).toContain('DEMO SIMULATION');
  });

  it('scanSyncOps reports offline Bridge honestly', async () => {
    const callBridge = fakeBridge({ offline: true });
    const res = await scanSyncOps({ callBridge });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('injoignable');
  });

  it('applySyncOps returns the rollback journal; planToOperations excludes skip', async () => {
    const journal = [{ action: 'create', newHandle: '2B2', uuid: 'u-1' }];
    const callBridge = fakeBridge({ ok: true, simulation: false, applied: true, journal });
    const res = await applySyncOps([{ action: 'create', uuid: 'u-1' }], { callBridge });
    expect(res.ok).toBe(true);
    expect(res.applied).toBe(true);
    expect(res.journal).toEqual(journal);

    const ops = planToOperations([
      { uuid: 'u-1', zoneCode: 'A01', action: 'create', layer: 'KJL_ZONE_A01', reasonFr: '', reasonEn: '' },
      { uuid: 'u-2', zoneCode: 'B02', action: 'skip', layer: 'KJL_ZONE_B02', reasonFr: '', reasonEn: '' },
    ]);
    expect(ops).toHaveLength(1);
    expect(ops[0].action).toBe('create');
  });

  it('rollbackSyncOps maps per-entry results', async () => {
    const callBridge = fakeBridge({
      ok: true,
      simulation: false,
      results: [{ action: 'create', uuid: 'u-1', ok: true }],
    });
    const res = await rollbackSyncOps([{ action: 'create', newHandle: '2B2', uuid: 'u-1' }], { callBridge });
    expect(res.ok).toBe(true);
    expect(res.results).toEqual([{ action: 'create', uuid: 'u-1', ok: true, note: undefined }]);
  });
});
