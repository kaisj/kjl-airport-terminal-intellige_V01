import { describe, expect, it } from 'vitest';
import type { AirportProject, Point2D, Zone } from '../src/schema/types';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import { createEntityGeometry } from '../src/engines/geometryEngine';
import { importDxfFile } from '../src/engines/dxfParser';
import { geometryUnitToMeters } from '../src/engines/topoTwinEngine';
import {
  cadBlockDoorInfo,
  classifyDoorBlockName,
  createManualOpening,
  detectOpenings,
  findStoredOpeningNear,
  openingCandidateMatchesStored,
  registerDetectedOpenings,
  tokenizeBlockName,
} from '../src/engines/openingEngine';
import { buildDemoAirportProject } from '../src/data/demoTerminal';

const BHY_DOOR =
  'BHY-Door-Double Flush Panel - C1030_10_20_70_BHY_DoorDoubleFlushPanel_2400x2400_ADO3-V517-L1 GENERAL ARRANGEMENT PLAN';

describe('classifyDoorBlockName', () => {
  it('recognizes the BHY double door with 2400x2400 mm in its name', () => {
    const info = classifyDoorBlockName(BHY_DOOR);
    expect(info.isDoor).toBe(true);
    expect(info.kind).toBe('DOOR');
    expect(info.isDouble).toBe(true);
    expect(info.widthMeters).toBeCloseTo(2.4, 3);
    expect(info.widthSource).toBe('BLOCK_NAME_DIMENSIONS');
    expect(info.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('parses French door names and centimeter dimensions', () => {
    const info = classifyDoorBlockName('PORTE-90x210');
    expect(info.isDoor).toBe(true);
    expect(info.widthMeters).toBeCloseTo(0.9, 3);
  });

  it('parses millimeter dimensions on a single door', () => {
    const info = classifyDoorBlockName('Door-900x2100');
    expect(info.isDoor).toBe(true);
    expect(info.widthMeters).toBeCloseTo(0.9, 3);
    expect(info.isDouble).toBe(false);
  });

  it('handles camelCase compounds like PorteCoupeFeu and DoubleDoor', () => {
    expect(classifyDoorBlockName('PorteCoupeFeu').isDoor).toBe(true);
    const dbl = classifyDoorBlockName('DoubleDoor');
    expect(dbl.isDoor).toBe(true);
    expect(dbl.isDouble).toBe(true);
    expect(tokenizeBlockName('DoorDoubleFlushPanel')).toEqual(['door', 'double', 'flush', 'panel']);
  });

  it('classifies airlock and vehicle blocks by keyword', () => {
    expect(classifyDoorBlockName('AIRLOCK-2000x2200').kind).toBe('AIRLOCK_SAS');
    const gate = classifyDoorBlockName('VehicleShutterDoor-3000x3000');
    expect(gate.isDoor).toBe(true);
    expect(gate.kind).toBe('VEHICLE_GATE');
  });

  it('does not flag windows or furniture as doors', () => {
    expect(classifyDoorBlockName('Window-1200x1500').isDoor).toBe(false);
    expect(classifyDoorBlockName('Furniture-Table-1800x900').isDoor).toBe(false);
    expect(classifyDoorBlockName('Column-600x600').isDoor).toBe(false);
  });
});

describe('DXF INSERT import', () => {
  const dxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '5', '1A', '8', 'L0_HALL', '70', '1',
    '10', '0', '20', '0',
    '10', '20', '20', '0',
    '10', '20', '20', '10',
    '10', '0', '20', '10',
    '0', 'INSERT', '5', '9D', '8', 'DOORS', '2', BHY_DOOR,
    '10', '20.3', '20', '10', '41', '1', '42', '1', '50', '90',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  it('converts INSERT blocks into named BlockReference geometries', () => {
    const res = importDxfFile(dxf, 'terminal.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SINGLE_LEVEL',
      excludedLayers: [],
      originOffset: { x: 0, y: 0 },
    });
    const block = res.geometries.find((g) => g.dwgHandle === '9D');
    expect(block).toBeDefined();
    expect(block!.entityType).toBe('BlockReference');
    expect(block!.blockName).toBe(BHY_DOOR);
    expect(block!.attributes?.BLOCK_ROTATION_DEG).toBe('90');
    expect(block!.centroid.x).toBeCloseTo(20.3, 2);
    expect(block!.centroid.y).toBeCloseTo(10, 2);
    // Not treated as a zone candidate contour.
    expect(res.candidateZoneGeomIds).not.toContain(block!.id);
  });
});

const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

function buildZone(id: string, code: string, pts: Point2D[], levelId = 'lv-1') {
  const built = buildZoneFromPolygon({
    vertices: pts,
    levelId,
    drawingId: 'dwg-1',
    layerId: 'lyr-1',
    code,
    name: code,
    categoryId: 'cat-public-hall',
    accessRestriction: 'PUBLIC',
  });
  const geometry = { ...built.geometry, id: `geom-${id}` };
  return { zone: { ...built.zone, id, geometryRefs: [geometry.id] }, geometry };
}

function makeBlockGeometry(
  id: string,
  blockName: string,
  cx: number,
  cy: number,
  radius = 0.35,
  unitToMeters = 1
) {
  return createEntityGeometry({
    dwgHandle: id,
    drawingId: 'dwg-1',
    levelId: 'lv-1',
    layerId: 'lyr-doors',
    entityType: 'BlockReference',
    rawGeometry: { kind: 'Circle', center: { x: cx, y: cy }, radius },
    unitToMeters,
    blockName,
    attributes: { BLOCK_NAME: blockName },
    strokeWidth: 0.45,
  });
}

function fakeProject(parts: {
  zones: Zone[];
  geometries: AirportProject['geometries'];
  openings?: AirportProject['openings'];
}): AirportProject {
  const base = buildDemoAirportProject();
  return {
    ...base,
    zones: parts.zones,
    geometries: parts.geometries,
    nodes: [],
    segments: [],
    routes: [],
    drawnFlowLines: [],
    openings: parts.openings ?? [],
    equipment: [],
    baggageFlows: [],
  } as AirportProject;
}

/** Two touching 20x20 squares sharing the x=20 boundary. */
function touchingPair() {
  const a = buildZone('z-a', 'A', rect(0, 0, 20, 20));
  const b = buildZone('z-b', 'B', rect(20, 0, 40, 20));
  return { zones: [a.zone, b.zone], geometries: [a.geometry, b.geometry] };
}

describe('CAD block opening detection', () => {
  it('detects the BHY door block snapped to the shared boundary with width 2.40 m', () => {
    const { zones, geometries } = touchingPair();
    const door = makeBlockGeometry('blk-1', BHY_DOOR, 20.3, 10);
    const project = fakeProject({ zones, geometries: [...geometries, door] });

    const candidates = detectOpenings(project).filter((c) => c.source === 'CAD_BLOCK');
    expect(candidates).toHaveLength(1);
    const cand = candidates[0];
    expect(cand.kind).toBe('DOOR');
    expect(cand.widthMeters.value).toBeCloseTo(2.4, 3);
    expect([cand.zoneAId, cand.zoneBId].sort()).toEqual(['z-a', 'z-b']);
    expect(cand.position.x).toBeCloseTo(20, 1);
    expect(cand.position.y).toBeCloseTo(10, 1);
    expect(cand.evidenceRefIds).toContain(door.id);
  });

  it('ignores door blocks far from any shared boundary and non-door blocks on a boundary', () => {
    const { zones, geometries } = touchingPair();
    const far = makeBlockGeometry('blk-far', BHY_DOOR, 5, 5);
    const window = makeBlockGeometry('blk-win', 'Window-1200x1200', 20.2, 6);
    const project = fakeProject({ zones, geometries: [...geometries, far, window] });

    const candidates = detectOpenings(project).filter((c) => c.source === 'CAD_BLOCK');
    expect(candidates).toHaveLength(0);
  });

  it('falls back to bbox size for a door block without dimensions in its name', () => {
    // Native-millimeter marker: radius 450 mm => 0.90 m wide in meters.
    const door = makeBlockGeometry('blk-mm', 'PorteSimple', 20000, 10000, 450, 0.001);
    const info = cadBlockDoorInfo(door);
    expect(info?.isDoor).toBe(true);
    expect(info?.widthMeters).toBeCloseTo(0.9, 2);
    expect(info?.widthSource).toBe('GEOMETRY_BBOX');
  });

  it('registers CAD candidates once; a manual opening on the same spot dedupes them', () => {
    const { zones, geometries } = touchingPair();
    const door = makeBlockGeometry('blk-1', BHY_DOOR, 20.3, 10);
    const project = fakeProject({ zones, geometries: [...geometries, door] });
    const candidates = detectOpenings(project).filter((c) => c.source === 'CAD_BLOCK');
    expect(candidates).toHaveLength(1);

    const manual = createManualOpening(project, {
      levelId: 'lv-1',
      zoneAId: 'z-a',
      zoneBId: 'z-b',
      position: { x: 20, y: 10.2 },
    });
    expect(openingCandidateMatchesStored(candidates[0], [manual])).toBe(true);
    expect(registerDetectedOpenings({ ...project, openings: [manual] }, candidates)).toEqual([]);

    const created = registerDetectedOpenings(project, candidates);
    expect(created).toHaveLength(1);
    expect(created[0].source).toBe('CAD_BLOCK');
    expect(created[0].widthMeters.value).toBeCloseTo(2.4, 3);
    expect(registerDetectedOpenings({ ...project, openings: created }, candidates)).toEqual([]);
  });
});

describe('manual opening creation', () => {
  it('creates OP codes after the current maximum and never invents a width', () => {
    const { zones, geometries } = touchingPair();
    const project = fakeProject({
      zones,
      geometries,
      openings: [
        {
          id: 'op-existing',
          code: 'OP-07',
          name: 'OP-07 · A ↔ B',
          levelId: 'lv-1',
          zoneAId: 'z-a',
          zoneBId: 'z-b',
          kind: 'PASSAGE',
          position: { x: 20, y: 3 },
          widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
          direction: 'BIDIRECTIONAL',
          state: 'UNKNOWN',
          source: 'MANUAL',
          confidence: 1,
        },
      ],
    });
    const opening = createManualOpening(project, {
      levelId: 'lv-1',
      zoneAId: 'z-a',
      zoneBId: 'z-b',
      position: { x: 20, y: 14 },
      angleRad: Math.PI / 2,
    });
    expect(opening.code).toBe('OP-08');
    expect(opening.source).toBe('MANUAL');
    expect(opening.widthMeters.value).toBeNull();
    expect(opening.name).toContain('A ↔ B');
  });

  it('supports exterior openings (zoneB null -> EXT) and near-duplicate lookup', () => {
    const { zones, geometries } = touchingPair();
    const project = fakeProject({ zones, geometries });
    const opening = createManualOpening(project, {
      levelId: 'lv-1',
      zoneAId: 'z-a',
      zoneBId: null,
      position: { x: 0, y: 8 },
    });
    expect(opening.name).toContain('EXT');
    const withOpening = { ...project, openings: [opening] };
    expect(
      findStoredOpeningNear(withOpening, {
        levelId: 'lv-1',
        zoneAId: 'z-a',
        zoneBId: null,
        position: { x: 0.3, y: 8.2 },
      })
    ).toEqual(opening);
    expect(
      findStoredOpeningNear(withOpening, {
        levelId: 'lv-1',
        zoneAId: 'z-b',
        zoneBId: null,
        position: { x: 0.3, y: 8.2 },
      })
    ).toBeUndefined();
  });
});

describe('geometryUnitToMeters inference', () => {
  it('prefers the area-inferred factor so meter-converted DXF geometries are not double-scaled', () => {
    // DXF import stores meter coordinates with unitToMeters 1 but the drawing
    // keeps e.g. 0.001 (mm). The inferred factor must win.
    const metric = makeBlockGeometry('g-metric', 'Door', 20300, 10000, 350, 1);
    expect(geometryUnitToMeters(metric, 0.001)).toBeCloseTo(1, 6);
    // Native mm geometry infers 0.001 even with a wrong drawing factor.
    const nativeMm = makeBlockGeometry('g-mm', 'Door', 20300, 10000, 350, 0.001);
    expect(geometryUnitToMeters(nativeMm, 1)).toBeCloseTo(0.001, 6);
  });
});
