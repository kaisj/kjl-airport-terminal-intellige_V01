import { describe, expect, it } from 'vitest';
import type { AirportProject, CirculationNode, CirculationSegment, DrawnFlowLine, Opening, Point2D, Zone } from '../src/schema/types';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import {
  detectOpenings,
  evaluateOpeningPlacement,
  openingIsControlled,
  registerDetectedOpenings,
} from '../src/engines/openingEngine';
import { runProjectValidation } from '../src/engines/validationEngine';
import { buildDemoAirportProject } from '../src/data/demoTerminal';

const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

function buildZone(
  id: string,
  code: string,
  pts: Point2D[],
  levelId = 'lv-1',
  access: Zone['accessRestriction'] = 'PUBLIC',
  categoryId = 'cat-public-hall'
) {
  const built = buildZoneFromPolygon({
    vertices: pts,
    levelId,
    drawingId: 'dwg-1',
    layerId: 'lyr-1',
    code,
    name: code,
    categoryId,
    accessRestriction: access,
  });
  const geometry = { ...built.geometry, id: `geom-${id}` };
  return { zone: { ...built.zone, id, geometryRefs: [geometry.id] }, geometry };
}

function makeNode(id: string, code: string, x: number, y: number, type: CirculationNode['type'] = 'ENTRANCE'): CirculationNode {
  return {
    id, code, label: code, type, levelId: 'lv-1', position: { x, y },
    capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
  } as CirculationNode;
}

function makeSegment(
  id: string,
  fromId: string,
  toId: string,
  width: number | null,
  allowedModes: CirculationSegment['allowedModes'] = ['PEDESTRIAN']
): CirculationSegment {
  return {
    id, code: id.toUpperCase(), fromNodeId: fromId, toNodeId: toId, levelId: 'lv-1',
    isVerticalTransition: false, direction: 'BIDIRECTIONAL',
    widthMeters: { value: width, unit: 'm', dataSource: width === null ? 'USER_INPUT' : 'USER_INPUT', isEstimate: false },
    lengthMeters: 30, allowedModes, flowDomain: allowedModes.includes('PEDESTRIAN') ? 'LANDSIDE' : 'VEHICLE',
    maxCapacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    restrictions: [], active: true,
  } as CirculationSegment;
}

function makeOpening(overrides: Partial<Opening>): Opening {
  return {
    id: 'op-test',
    code: 'OP-99',
    name: 'OP-99 · test',
    levelId: 'lv-1',
    zoneAId: 'z-a',
    zoneBId: 'z-b',
    kind: 'PASSAGE',
    position: { x: 20, y: 10 },
    widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    direction: 'BIDIRECTIONAL',
    state: 'UNKNOWN',
    source: 'MANUAL',
    confidence: 1,
    ...overrides,
  };
}

function fakeProject(parts: {
  zones: Zone[];
  geometries: AirportProject['geometries'];
  nodes?: CirculationNode[];
  segments?: CirculationSegment[];
  drawnFlowLines?: DrawnFlowLine[];
  openings?: Opening[];
}): AirportProject {
  const base = buildDemoAirportProject();
  return {
    ...base,
    zones: parts.zones,
    geometries: parts.geometries,
    nodes: parts.nodes ?? [],
    segments: parts.segments ?? [],
    routes: [],
    drawnFlowLines: parts.drawnFlowLines ?? [],
    openings: parts.openings ?? [],
    equipment: [],
    baggageFlows: [],
  } as AirportProject;
}

/** Two touching 20×20 squares sharing the x=20 boundary (20 m). */
function touchingPair(levelId = 'lv-1', accessA: Zone['accessRestriction'] = 'PUBLIC', catA = 'cat-public-hall') {
  const a = buildZone('z-a', 'A', rect(0, 0, 20, 20), levelId, accessA, catA);
  const b = buildZone('z-b', 'B', rect(20, 0, 40, 20), levelId, 'PUBLIC', 'cat-public-hall');
  return { a, b, zones: [a.zone, b.zone], geometries: [a.geometry, b.geometry] };
}

describe('openingEngine — detection', () => {
  it('detects a passenger segment crossing the shared boundary as a PASSAGE with declared width', () => {
    const { zones, geometries } = touchingPair();
    const nodes = [makeNode('n1', 'N1', 5, 10), makeNode('n2', 'N2', 35, 10)];
    const segments = [makeSegment('seg-1', 'n1', 'n2', 2)];
    const project = fakeProject({ zones, geometries, nodes, segments });
    const candidates = detectOpenings(project);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].kind).toBe('PASSAGE');
    expect(candidates[0].source).toBe('CIRCULATION_CROSSING');
    expect(candidates[0].position.x).toBeCloseTo(20, 4);
    expect(candidates[0].position.y).toBeCloseTo(10, 4);
    expect(candidates[0].widthMeters.value).toBe(2);
    expect(candidates[0].zoneAId).toBe('z-a');
    expect(candidates[0].zoneBId).toBe('z-b');
  });

  it('detects a vehicle segment as a VEHICLE_GATE', () => {
    const { zones, geometries } = touchingPair();
    const nodes = [makeNode('n1', 'N1', 5, 10), makeNode('n2', 'N2', 35, 10)];
    const segments = [makeSegment('seg-v', 'n1', 'n2', 4, ['VEHICLE'])];
    const candidates = detectOpenings(fakeProject({ zones, geometries, nodes, segments }));
    expect(candidates.some((c) => c.kind === 'VEHICLE_GATE')).toBe(true);
  });

  it('merges segment + checkpoint evidence at the same spot into one SECURITY_CHECKPOINT', () => {
    const { zones, geometries } = touchingPair();
    const nodes = [
      makeNode('n1', 'N1', 5, 10),
      makeNode('n2', 'N2', 35, 10),
      makeNode('n-pif', 'PIF-1', 20, 10, 'CHECKPOINT'),
    ];
    const segments = [makeSegment('seg-1', 'n1', 'n2', 2)];
    const candidates = detectOpenings(fakeProject({ zones, geometries, nodes, segments }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].kind).toBe('SECURITY_CHECKPOINT');
    expect(candidates[0].source).toBe('CHECKPOINT_NODE');
    expect(candidates[0].confidence).toBeGreaterThanOrEqual(0.88);
    expect(candidates[0].state).toBe('CONTROLLED');
    expect(candidates[0].evidenceRefIds).toContain('n-pif');
    expect(openingIsControlled(candidates[0])).toBe(true);
  });

  it('detects a drawn flow line crossing as FLOW_LINE_CROSSING with unknown width', () => {
    const { zones, geometries } = touchingPair();
    const fl = {
      id: 'fl-1', code: 'DEP-1', name: 'Depart', levelId: 'lv-1', category: 'OD_LAND_AIR',
      domain: 'PASSENGER', points: [{ x: 5, y: 5 }, { x: 35, y: 5 }],
      colorHex: '#0284C7', width: 1.5, opacity: 1, lineStyle: 'solid', routing: 'straight',
      startHead: 'dot', endHead: 'arrow', animated: false, animationDir: 'forward', animationSpeed: 1,
      glow: false, showStepNumbers: false, steps: [], visible: true, createdAt: '2026-01-01T00:00:00.000Z',
    } as unknown as DrawnFlowLine;
    const candidates = detectOpenings(fakeProject({ zones, geometries, drawnFlowLines: [fl] }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].source).toBe('FLOW_LINE_CROSSING');
    expect(candidates[0].widthMeters.value).toBeNull();
  });

  it('detects nothing when no segment, flow or checkpoint crosses the boundary (wall alone is not a door)', () => {
    const { zones, geometries } = touchingPair();
    expect(detectOpenings(fakeProject({ zones, geometries }))).toEqual([]);
  });
});

describe('openingEngine — registration & placement', () => {
  it('registers candidates once with OP codes, then is idempotent', () => {
    const { zones, geometries } = touchingPair();
    const nodes = [makeNode('n1', 'N1', 5, 10), makeNode('n2', 'N2', 35, 10)];
    const segments = [makeSegment('seg-1', 'n1', 'n2', 1.8)];
    const project = fakeProject({ zones, geometries, nodes, segments });
    const candidates = detectOpenings(project);
    const created = registerDetectedOpenings(project, candidates);
    expect(created).toHaveLength(1);
    expect(created[0].code).toBe('OP-01');
    expect(created[0].widthMeters.value).toBe(1.8);

    const project2 = { ...project, openings: created };
    expect(registerDetectedOpenings(project2, candidates)).toEqual([]);
  });

  it('evaluates placement: on the shared boundary vs far inside a zone', () => {
    const { zones, geometries } = touchingPair();
    const project = fakeProject({ zones, geometries });
    const onBoundary = evaluateOpeningPlacement(makeOpening({}), project);
    expect(onBoundary.onBoundary).toBe(true);
    expect(onBoundary.sharedLengthM).toBeCloseTo(20, 4);

    const offBoundary = evaluateOpeningPlacement(makeOpening({ position: { x: 32, y: 10 } }), project);
    expect(offBoundary.onBoundary).toBe(false);
    expect(offBoundary.distanceM).toBeCloseTo(12, 4);
  });
});

describe('openings — validation', () => {
  function validationProject(openings: Opening[]) {
    const demo = buildDemoAirportProject();
    const levelId = demo.levels[0].id;
    const { zones, geometries } = touchingPair(levelId, 'AIRSIDE_STERILE', 'cat-security');
    // Realign opening level/positions to the demo level id
    return fakeProject({ zones, geometries, openings });
  }

  it('flags a restricted/public shared boundary with no controlled opening, then clears it with a checkpoint opening', () => {
    const demo = buildDemoAirportProject();
    const levelId = demo.levels[0].id;
    const open = makeOpening({ levelId, kind: 'SECURITY_CHECKPOINT', state: 'CONTROLLED', source: 'CHECKPOINT_NODE' });

    const issues1 = runProjectValidation(validationProject([]), 'scn-base');
    expect(issues1.some((i) => i.code === 'AIRSIDE_BOUNDARY_NO_CONTROLLED_OPENING')).toBe(true);

    const issues2 = runProjectValidation(validationProject([open]), 'scn-base');
    expect(issues2.some((i) => i.code === 'AIRSIDE_BOUNDARY_NO_CONTROLLED_OPENING')).toBe(false);
    expect(issues2.some((i) => i.code === 'OPENING_OFF_BOUNDARY')).toBe(false);
  });

  it('flags off-boundary, narrow and unknown-zone openings', () => {
    const demo = buildDemoAirportProject();
    const levelId = demo.levels[0].id;
    const offNarrow = makeOpening({
      id: 'op-off',
      code: 'OP-50',
      levelId,
      kind: 'DOOR',
      position: { x: 32, y: 10 },
      widthMeters: { value: 0.5, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    });
    const unknown = makeOpening({ id: 'op-unk', code: 'OP-51', levelId, zoneBId: 'z-missing' });
    const issues = runProjectValidation(validationProject([offNarrow, unknown]), 'scn-base');
    expect(issues.some((i) => i.code === 'OPENING_OFF_BOUNDARY' && i.targetRef === 'op-off')).toBe(true);
    expect(issues.some((i) => i.code === 'OPENING_NARROW' && i.targetRef === 'op-off')).toBe(true);
    expect(issues.some((i) => i.code === 'OPENING_UNKNOWN_ZONE' && i.targetRef === 'op-unk')).toBe(true);
  });
});
