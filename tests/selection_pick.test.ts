import { describe, expect, it } from 'vitest';
import {
  collectPickStackAtPoint,
  cyclePickTarget,
  distancePointToPolyline,
  nextPickIndex,
  pointHitsEquipment,
  pointHitsGeometry,
  type PickTarget,
} from '../src/engines/selectionPick';
import { createEntityGeometry } from '../src/engines/geometryEngine';
import type {
  AirportProject,
  CirculationNode,
  DrawnFlowLine,
  EntityGeometry,
  Equipment,
  LayerVisibilityState,
  Zone,
} from '../src/schema/types';

const VISIBILITY: LayerVisibilityState = {
  dwgGeometry: true,
  functionalZoning: true,
  lots: true,
  landside: true,
  airside: true,
  paxDeparture: true,
  paxArrival: true,
  paxTransfer: true,
  bhs: true,
  vehicles: true,
  equipment: true,
  securityZones: true,
  constructionZones: true,
  anomalies: true,
  legend: true,
  labels: true,
  areaLabels: false,
  grid: true,
  heatmap: false,
};

function rectGeom(id: string, layerId: string, x1: number, y1: number, x2: number, y2: number): EntityGeometry {
  return createEntityGeometry({
    id,
    dwgHandle: id,
    drawingId: 'drawing-1',
    levelId: 'lvl-0',
    layerId,
    entityType: 'LightweightPolyline',
    rawGeometry: {
      kind: 'Polyline',
      closed: true,
      vertices: [
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y2 },
        { x: x1, y: y2 },
      ],
    },
  });
}

function openGeom(id: string, layerId: string, pts: Array<[number, number]>): EntityGeometry {
  return createEntityGeometry({
    id,
    dwgHandle: id,
    drawingId: 'drawing-1',
    levelId: 'lvl-0',
    layerId,
    entityType: 'Polyline',
    rawGeometry: {
      kind: 'Polyline',
      closed: false,
      vertices: pts.map(([x, y]) => ({ x, y })),
    },
  });
}

const nodeAt = (id: string, x: number, y: number): CirculationNode =>
  ({ id, code: id.toUpperCase(), label: id, type: 'DECISION', levelId: 'lvl-0', position: { x, y } }) as CirculationNode;

/**
 * Pile au point (10, 5) : anomalie + nœud + flux + équipement + segment +
 * zone + 2 géométries d'arrière-plan superposées (deux couches DWG).
 */
function stackedProject(): AirportProject {
  const zoneGeom = rectGeom('geom-zone', 'layer-zone', 0, 0, 20, 10);
  const bg1 = rectGeom('geom-bg-1', 'layer-walls', 0, 0, 20, 10);
  const bg2 = rectGeom('geom-bg-2', 'layer-doors', 0, 0, 20, 10);
  const zone = { id: 'zone-1', code: 'Z-01', name: 'Hall', levelId: 'lvl-0', geometryRefs: ['geom-zone'] } as unknown as Zone;
  const equipment = {
    id: 'eq-1', code: 'BHS-01', type: 'CHECK_IN', levelId: 'lvl-0',
    position: { x: 10, y: 5 }, rotationDeg: 0, widthM: 2, lengthM: 6,
  } as unknown as Equipment;
  const flowLine = {
    id: 'fl-1', code: 'DEP', name: 'Départs', levelId: 'lvl-0', visible: true, width: 1,
    points: [{ x: 0, y: 5 }, { x: 20, y: 5 }],
  } as unknown as DrawnFlowLine;
  return {
    geometries: [zoneGeom, bg1, bg2],
    zones: [zone],
    nodes: [nodeAt('node-a', 0, 5), nodeAt('node-b', 20, 5), nodeAt('node-mid', 10, 5)],
    segments: [
      { id: 'seg-1', code: 'S-01', fromNodeId: 'node-a', toNodeId: 'node-b', levelId: 'lvl-0', flowDomain: 'LANDSIDE', isVerticalTransition: false },
    ],
    equipment: [equipment],
    drawnFlowLines: [flowLine],
    validationIssues: [
      { id: 'iss-1', code: 'VAL-01', status: 'OPEN', levelId: 'lvl-0', locationWcs: { x: 10, y: 5 } },
    ],
    layers: [],
  } as unknown as AirportProject;
}

describe('selectionPick — distance & hit tests', () => {
  it('measures distance to a polyline including endpoints', () => {
    expect(distancePointToPolyline({ x: 5, y: 3 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBeCloseTo(3, 6);
    expect(distancePointToPolyline({ x: -4, y: 0 }, [{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBeCloseTo(4, 6);
    expect(distancePointToPolyline({ x: 5, y: 0 }, [])).toBe(Infinity);
  });

  it('hits closed geometry inside and near its outline, misses far away', () => {
    const g = rectGeom('g1', 'layer-1', 0, 0, 20, 10);
    expect(pointHitsGeometry({ x: 10, y: 5 }, g, 1)).toBe(true); // intérieur
    expect(pointHitsGeometry({ x: 10, y: 10.6 }, g, 1)).toBe(true); // bord + tolérance
    expect(pointHitsGeometry({ x: 10, y: 13 }, g, 1)).toBe(false); // trop loin
    expect(pointHitsGeometry({ x: 100, y: 100 }, g, 1)).toBe(false);
  });

  it('hits open (DWG layer) geometry only near the stroke', () => {
    const g = openGeom('g2', 'layer-walls', [[0, 0], [20, 0]]);
    expect(pointHitsGeometry({ x: 10, y: 0.5 }, g, 1)).toBe(true);
    expect(pointHitsGeometry({ x: 10, y: 3 }, g, 1)).toBe(false);
    expect(pointHitsGeometry({ x: 10, y: 3 }, g, 4)).toBe(true); // tolérance écran
    expect(pointHitsGeometry({ x: 10, y: -5 }, g, 4)).toBe(false);
  });

  it('hits rotated equipment along its rotated footprint only', () => {
    const eq = { position: { x: 0, y: 0 }, rotationDeg: 90, lengthM: 10, widthM: 2 } as Equipment;
    expect(pointHitsEquipment({ x: 0, y: 4 }, eq, 0.5)).toBe(true);
    expect(pointHitsEquipment({ x: 4, y: 0 }, eq, 0.5)).toBe(false);
    const flat = { ...eq, rotationDeg: 0 };
    expect(pointHitsEquipment({ x: 4, y: 0 }, flat, 0.5)).toBe(true);
    expect(pointHitsEquipment({ x: 0, y: 4 }, flat, 0.5)).toBe(false);
  });
});

describe('selectionPick — pick stack at a stacked point', () => {
  it('orders candidates front-to-back like the SVG paint order', () => {
    const stack = collectPickStackAtPoint(stackedProject(), {
      point: { x: 10, y: 5 },
      toleranceMeters: 1,
      activeLevelId: 'lvl-0',
      visibility: VISIBILITY,
    });
    expect(stack).toEqual<PickTarget[]>([
      { kind: 'ISSUE', id: 'iss-1' },
      { kind: 'NODE', id: 'node-mid' },
      { kind: 'FLOW_LINE', id: 'fl-1' },
      { kind: 'EQUIPMENT', id: 'eq-1' },
      { kind: 'SEGMENT', id: 'seg-1' },
      { kind: 'ZONE', id: 'zone-1' },
      { kind: 'GEOMETRY', id: 'geom-bg-2' },
      { kind: 'GEOMETRY', id: 'geom-bg-1' },
    ]);
  });

  it('returns an empty stack on empty space and respects level filtering', () => {
    const project = stackedProject();
    expect(collectPickStackAtPoint(project, {
      point: { x: 200, y: 200 }, toleranceMeters: 1, activeLevelId: 'lvl-0', visibility: VISIBILITY,
    })).toEqual([]);
    expect(collectPickStackAtPoint(project, {
      point: { x: 10, y: 5 }, toleranceMeters: 1, activeLevelId: 'lvl-other', visibility: VISIBILITY,
    })).toEqual([]);
  });

  it('excludes families hidden by the visibility toggles (never cycles to invisible objects)', () => {
    const stack = collectPickStackAtPoint(stackedProject(), {
      point: { x: 10, y: 5 },
      toleranceMeters: 1,
      activeLevelId: 'lvl-0',
      visibility: { ...VISIBILITY, equipment: false, dwgGeometry: false, anomalies: false, functionalZoning: false, constructionZones: false, heatmap: false },
    });
    expect(stack.map((t) => t.kind)).toEqual(['NODE', 'FLOW_LINE', 'SEGMENT']);
  });
});

describe('selectionPick — Tab cycling', () => {
  const stack: PickTarget[] = [
    { kind: 'NODE', id: 'n1' },
    { kind: 'ZONE', id: 'z1' },
    { kind: 'GEOMETRY', id: 'g1' },
  ];

  it('cycles forward with wrap-around (Tab)', () => {
    expect(cyclePickTarget(stack, stack[0], 1)).toEqual(stack[1]);
    expect(cyclePickTarget(stack, stack[1], 1)).toEqual(stack[2]);
    expect(cyclePickTarget(stack, stack[2], 1)).toEqual(stack[0]); // bouclage
  });

  it('cycles backward with wrap-around (Shift+Tab)', () => {
    expect(cyclePickTarget(stack, stack[0], -1)).toEqual(stack[2]);
    expect(cyclePickTarget(stack, stack[2], -1)).toEqual(stack[1]);
  });

  it('starts at front (Tab) or back (Shift+Tab) when current selection is outside the stack', () => {
    expect(cyclePickTarget(stack, null, 1)).toEqual(stack[0]);
    expect(cyclePickTarget(stack, { kind: 'ZONE', id: 'other' }, 1)).toEqual(stack[0]);
    expect(cyclePickTarget(stack, null, -1)).toEqual(stack[2]);
    expect(nextPickIndex(stack, stack[0], 1)).toBe(1);
    expect(nextPickIndex(stack, stack[2], 1)).toBe(0);
    expect(cyclePickTarget([], stack[0], 1)).toBeNull();
    expect(nextPickIndex([], null, 1)).toBe(-1);
  });
});
