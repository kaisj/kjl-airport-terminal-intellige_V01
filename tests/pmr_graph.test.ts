import { describe, expect, it } from 'vitest';
import type {
  AirportProject,
  CirculationNode,
  CirculationSegment,
  Opening,
  Point2D,
  Zone,
} from '../src/schema/types';
import { buildZoneFromPolygon } from '../src/engines/cadDrawingEngine';
import {
  analyzePmrGraph,
  findPmrPath,
  PMR_EXTERIOR,
} from '../src/engines/pmrGraphEngine';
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
) {
  const built = buildZoneFromPolygon({
    vertices: pts,
    levelId,
    drawingId: 'dwg-1',
    layerId: 'lyr-1',
    code,
    name: code,
    categoryId: 'cat-public-hall',
    accessRestriction: access,
  });
  const geometry = { ...built.geometry, id: `geom-${id}` };
  return { zone: { ...built.zone, id, geometryRefs: [geometry.id] }, geometry };
}

function makeOpening(overrides: Partial<Opening> & { id: string; zoneAId: string }): Opening {
  return {
    code: overrides.id.toUpperCase(),
    name: overrides.id,
    levelId: 'lv-1',
    zoneBId: null,
    kind: 'DOOR',
    position: { x: 0, y: 0 },
    widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    direction: 'BIDIRECTIONAL',
    state: 'UNKNOWN',
    source: 'MANUAL',
    confidence: 1,
    ...overrides,
  } as Opening;
}

function makeNode(
  id: string,
  type: CirculationNode['type'],
  levelId: string,
  zoneId: string,
): CirculationNode {
  return {
    id,
    code: id.toUpperCase(),
    label: id,
    type,
    levelId,
    position: { x: 0, y: 0 },
    zoneId,
    capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
  } as CirculationNode;
}

function makeVerticalSegment(
  id: string,
  fromNodeId: string,
  toNodeId: string,
): CirculationSegment {
  return {
    id,
    code: id.toUpperCase(),
    fromNodeId,
    toNodeId,
    levelId: 'lv-1',
    isVerticalTransition: true,
    direction: 'BIDIRECTIONAL',
    widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    lengthMeters: 4,
    allowedModes: ['PEDESTRIAN'],
    flowDomain: 'LANDSIDE',
    maxCapacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    restrictions: [],
    active: true,
  } as CirculationSegment;
}

function fakeProject(parts: {
  zones: Zone[];
  geometries: AirportProject['geometries'];
  openings?: Opening[];
  nodes?: CirculationNode[];
  segments?: CirculationSegment[];
}): AirportProject {
  const base = buildDemoAirportProject();
  return {
    ...base,
    zones: parts.zones,
    geometries: parts.geometries,
    nodes: parts.nodes ?? [],
    segments: parts.segments ?? [],
    routes: [],
    drawnFlowLines: [],
    openings: parts.openings ?? [],
    equipment: [],
    baggageFlows: [],
  } as AirportProject;
}

/** A (PUBLIC, sortie EXT 1,20 m) — B (0,90 m) — C (0,80 m) en chaîne. */
function chainProject() {
  const a = buildZone('z-a', 'A', rect(0, 0, 20, 20));
  const b = buildZone('z-b', 'B', rect(20, 0, 40, 20));
  const c = buildZone('z-c', 'C', rect(40, 0, 60, 20));
  const openings = [
    makeOpening({
      id: 'op-ext', zoneAId: 'z-a', zoneBId: null,
      widthMeters: { value: 1.2, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    }),
    makeOpening({
      id: 'op-ab', zoneAId: 'z-a', zoneBId: 'z-b',
      widthMeters: { value: 0.9, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    }),
    makeOpening({
      id: 'op-bc', zoneAId: 'z-b', zoneBId: 'z-c',
      widthMeters: { value: 0.8, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    }),
  ];
  return fakeProject({ zones: [a.zone, b.zone, c.zone], geometries: [a.geometry, b.geometry, c.geometry], openings });
}

describe('analyzePmrGraph', () => {
  it('reaches zones through PMR-compliant widths only and flags the 0.80 m bottleneck', () => {
    const analysis = analyzePmrGraph(chainProject());
    expect(analysis.entryZoneIds).toContain('z-a');
    expect(analysis.pmrReachableZoneIds.has('z-b')).toBe(true);
    expect(analysis.pmrReachableZoneIds.has('z-c')).toBe(false);
    expect(analysis.unreachableZones.map((z) => z.id)).toEqual(['z-c']);
    expect(analysis.narrowPmrOpenings.map((o) => o.id)).toEqual(['op-bc']);
    expect(analysis.pmrEgressZoneIds.has('z-b')).toBe(true);
    expect(analysis.pmrEgressZoneIds.has('z-c')).toBe(false);
    // C sort à pied (0,80 m reste piéton) mais pas en PMR.
    expect(analysis.pedestrianEgressZoneIds.has('z-c')).toBe(true);
    expect(analysis.noPedestrianEgressZones).toHaveLength(0);
    expect(analysis.unknownWidthOpenings).toHaveLength(0);
  });

  it('respects one-way opening directions', () => {
    const a = buildZone('z-a', 'A', rect(0, 0, 20, 20));
    const b = buildZone('z-b', 'B', rect(20, 0, 40, 20));
    const project = fakeProject({
      zones: [a.zone, b.zone],
      geometries: [a.geometry, b.geometry],
      openings: [
        makeOpening({
          id: 'op-ext', zoneAId: 'z-a', zoneBId: null,
          widthMeters: { value: 1.2, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        }),
        makeOpening({
          id: 'op-ba', zoneAId: 'z-a', zoneBId: 'z-b', direction: 'B_TO_A',
          widthMeters: { value: 1.5, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        }),
      ],
    });
    const analysis = analyzePmrGraph(project);
    // B→A seulement : B ne reçoit pas le flux depuis l'entrée A…
    expect(analysis.pmrReachableZoneIds.has('z-b')).toBe(false);
    // …mais B peut sortir vers l'extérieur.
    expect(analysis.pmrEgressZoneIds.has('z-b')).toBe(true);
    expect(findPmrPath(project, 'z-a', 'z-b')).toBeNull();
    const back = findPmrPath(project, 'z-b', PMR_EXTERIOR);
    expect(back?.zonePath).toEqual(['z-b', 'z-a', PMR_EXTERIOR]);
    expect(back?.bottleneckWidthM).toBeCloseTo(1.2, 6);
  });

  it('treats unknown widths and closed openings as non-PMR (never invented)', () => {
    const a = buildZone('z-a', 'A', rect(0, 0, 20, 20));
    const b = buildZone('z-b', 'B', rect(20, 0, 40, 20));
    const c = buildZone('z-c', 'C', rect(40, 0, 60, 20));
    const project = fakeProject({
      zones: [a.zone, b.zone, c.zone],
      geometries: [a.geometry, b.geometry, c.geometry],
      openings: [
        makeOpening({
          id: 'op-ext', zoneAId: 'z-a', zoneBId: null,
          widthMeters: { value: 1.2, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        }),
        makeOpening({ id: 'op-ab-unknown', zoneAId: 'z-a', zoneBId: 'z-b' }), // largeur null
        makeOpening({
          id: 'op-bc-closed', zoneAId: 'z-b', zoneBId: 'z-c', state: 'CLOSED',
          widthMeters: { value: 2, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        }),
        makeOpening({
          id: 'op-ac-vehicle', zoneAId: 'z-a', zoneBId: 'z-c', kind: 'VEHICLE_GATE',
          widthMeters: { value: 3, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
        }),
      ],
    });
    const analysis = analyzePmrGraph(project);
    expect(analysis.unknownWidthOpenings.map((o) => o.id)).toEqual(['op-ab-unknown']);
    expect(analysis.pmrReachableZoneIds.has('z-b')).toBe(false);
    expect(analysis.pedestrianEgressZoneIds.has('z-b')).toBe(true); // à pied via l'inconnue
    expect(analysis.pedestrianEgressZoneIds.has('z-c')).toBe(false); // fermé + véhicule seulement
    expect(analysis.noPedestrianEgressZones.map((z) => z.id)).toEqual(['z-c']);
  });

  it('connects levels through elevator/ramp vertical links, not through stairs', () => {
    const build = (nodeType: CirculationNode['type']) => {
      const g = buildZone('z-g', 'G', rect(0, 0, 20, 20), 'lv-1');
      const u = buildZone('z-u', 'U', rect(0, 0, 20, 20), 'lv-2');
      return fakeProject({
        zones: [g.zone, u.zone],
        geometries: [g.geometry, u.geometry],
        openings: [
          makeOpening({
            id: 'op-ext', zoneAId: 'z-g', zoneBId: null,
            widthMeters: { value: 1.4, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
          }),
        ],
        nodes: [
          makeNode('n-g', nodeType, 'lv-1', 'z-g'),
          makeNode('n-u', nodeType, 'lv-2', 'z-u'),
        ],
        segments: [makeVerticalSegment('seg-v', 'n-g', 'n-u')],
      });
    };
    const byLift = analyzePmrGraph(build('ELEVATOR'));
    expect(byLift.pmrReachableZoneIds.has('z-u')).toBe(true);
    expect(byLift.pmrEgressZoneIds.has('z-u')).toBe(true);

    const byStairs = analyzePmrGraph(build('STAIRCASE'));
    expect(byStairs.pmrReachableZoneIds.has('z-u')).toBe(false);
    expect(byStairs.pedestrianEgressZoneIds.has('z-u')).toBe(true);
    expect(byStairs.noPmrEgressZones.map((z) => z.id)).toEqual(['z-u']);
  });

  it('flags isolated zones (no registered opening at all)', () => {
    const project = chainProject();
    const z = buildZone('z-z', 'Z', rect(80, 0, 100, 20));
    const withIsolated = { ...project, zones: [...project.zones, z.zone], geometries: [...project.geometries, z.geometry] };
    const analysis = analyzePmrGraph(withIsolated);
    expect(analysis.isolatedZones.map((zz) => zz.id)).toEqual(['z-z']);
    expect(analysis.noPedestrianEgressZones.map((zz) => zz.id)).toContain('z-z');
  });
});

describe('findPmrPath', () => {
  it('returns the compliant route with its bottleneck width, null when non-compliant', () => {
    const project = chainProject();
    const toB = findPmrPath(project, 'z-a', 'z-b');
    expect(toB?.zonePath).toEqual(['z-a', 'z-b']);
    expect(toB?.bottleneckWidthM).toBeCloseTo(0.9, 6);
    expect(findPmrPath(project, 'z-a', 'z-c')).toBeNull();
    const egress = findPmrPath(project, 'z-b', PMR_EXTERIOR);
    expect(egress?.zonePath).toEqual(['z-b', 'z-a', PMR_EXTERIOR]);
    expect(egress?.openingIds).toEqual(['op-ext', 'op-ab'].reverse());
  });
});

describe('validation PMR alerts', () => {
  it('emits PMR_* issues only when the project has registered openings', () => {
    const withOpenings = chainProject();
    const issues = runProjectValidation(withOpenings, 'scn-base');
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('PMR_OPENING_TOO_NARROW');
    expect(codes).toContain('PMR_ZONE_UNREACHABLE');
    expect(codes).toContain('PMR_NO_EGRESS');
    const unreachable = issues.find((i) => i.code === 'PMR_ZONE_UNREACHABLE');
    expect(unreachable?.targetRef).toBe('z-c');

    const withoutOpenings = { ...withOpenings, openings: [] };
    const silent = runProjectValidation(withoutOpenings, 'scn-base');
    expect(silent.some((i) => i.code.startsWith('PMR_'))).toBe(false);
  });
});
