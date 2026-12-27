import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SNAP_SETTINGS,
  FLOW_PROCESS_TEMPLATES,
  TERMINAL_FLOW_PRESETS,
  SNAP_PRESETS,
  buildFlowSvgPath,
  buildZoneFromPolygon,
  computeSnapPoint,
  instantiateFlowTemplate,
  matchSnapPreset,
  polygonAreaAndPerimeter,
  snapToleranceMeters,
} from '../src/engines/cadDrawingEngine';
import type { CirculationNode, EntityGeometry } from '../src/schema/types';
import { createEntityGeometry } from '../src/engines/geometryEngine';

describe('cadDrawingEngine', () => {
  const sampleNode: CirculationNode = {
    id: 'n-test',
    code: 'ESC-A01',
    label: 'Escalator A01',
    type: 'ESCALATOR',
    levelId: 'lv-1',
    position: { x: 10, y: 20 },
    isVerticalConnector: true,
    verticalCategory: 'PAX',
    capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
  };

  const sampleGeom: EntityGeometry = createEntityGeometry({
    dwgHandle: 'H-1',
    drawingId: 'dwg-1',
    levelId: 'lv-1',
    layerId: 'lyr-1',
    entityType: 'LightweightPolyline',
    rawGeometry: {
      kind: 'Polyline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 0, y: 10 },
      ],
    },
    trueColorHex: '#0284C7',
    syncStatus: 'APP_LOGICAL',
  });

  it('snaps to circulation node with highest priority when within tolerance', () => {
    const res = computeSnapPoint(
      { x: 10.9, y: 20.5 },
      DEFAULT_SNAP_SETTINGS,
      { nodes: [sampleNode], geometries: [sampleGeom], flowLines: [] }
    );
    expect(res.kind).toBe('NODE');
    expect(res.point).toEqual({ x: 10, y: 20 });
    expect(res.label).toBe('ESC-A01');
  });

  it('snaps to polygon vertex and falls back to close draft polygon', () => {
    const closeRes = computeSnapPoint(
      { x: 0.5, y: 0.4 },
      DEFAULT_SNAP_SETTINGS,
      {
        nodes: [],
        geometries: [],
        flowLines: [],
        draftPoints: [
          { x: 0, y: 0 },
          { x: 12, y: 0 },
          { x: 12, y: 8 },
        ],
      }
    );
    expect(closeRes.kind).toBe('VERTEX');
    expect(closeRes.label).toBe('FERMER');
    expect(closeRes.point).toEqual({ x: 0, y: 0 });
  });

  it('locks ortho axis relative to anchor and snaps to grid when enabled', () => {
    const orthoRes = computeSnapPoint(
      { x: 35.4, y: 12.2 },
      { ...DEFAULT_SNAP_SETTINGS, ortho: true, snapToNodes: false, snapToVertices: false, snapToMidpoints: false },
      { anchor: { x: 10, y: 10 }, nodes: [], geometries: [], flowLines: [] }
    );
    expect(orthoRes.kind).toBe('ORTHO');
    expect(orthoRes.point.y).toBe(10);
    expect(orthoRes.guideH).toBe(10);

    const gridRes = computeSnapPoint(
      { x: 3.1, y: 5.9 },
      { ...DEFAULT_SNAP_SETTINGS, gridStep: 2, snapToNodes: false, snapToVertices: false, snapToMidpoints: false },
      { nodes: [], geometries: [], flowLines: [] }
    );
    expect(gridRes.kind).toBe('GRID');
    expect(gridRes.point).toEqual({ x: 4, y: 6 });

    const freeRes = computeSnapPoint(
      { x: 3.14, y: 5.92 },
      { ...DEFAULT_SNAP_SETTINGS, enabled: false },
      { nodes: [sampleNode], geometries: [sampleGeom], flowLines: [] }
    );
    expect(freeRes.kind).toBe('NONE');
    expect(freeRes.point).toEqual({ x: 3.14, y: 5.92 });
  });

  it('snaps dragged handles to other geometries vertices/midpoints within a pixel-sized tolerance', () => {
    // Scénario édition de poignées : la géométrie éditée est exclue des
    // candidats ; l'ouverture vient de snapToleranceMeters (ci-dessous).
    const tol = snapToleranceMeters(800, 500, 1600, 1000, 12, 3.2); // 0,5 m/px -> 6 m
    expect(tol).toBeCloseTo(6, 6);
    const settings = { ...DEFAULT_SNAP_SETTINGS, snapToGrid: false, toleranceMeters: tol };

    // Curseur à ~1,4 m du sommet (20,0) du rectangle voisin -> accroché.
    const vert = computeSnapPoint({ x: 20.8, y: 1.2 }, settings, {
      nodes: [], geometries: [sampleGeom], flowLines: [],
    });
    expect(vert.kind).toBe('VERTEX');
    expect(vert.point).toEqual({ x: 20, y: 0 });

    // Curseur à ~3,2 m du milieu du côté droit (20,5) -> accroché « MILIEU ».
    const mid = computeSnapPoint({ x: 23, y: 5.6 }, settings, {
      nodes: [], geometries: [sampleGeom], flowLines: [],
    });
    expect(mid.kind).toBe('MIDPOINT');
    expect(mid.point).toEqual({ x: 20, y: 5 });

    // Au-delà de l'ouverture et grille coupée -> mouvement libre (NONE).
    const far = computeSnapPoint({ x: 60, y: 40 }, settings, {
      nodes: [], geometries: [sampleGeom], flowLines: [],
    });
    expect(far.kind).toBe('NONE');
    expect(far.point).toEqual({ x: 60, y: 40 });
  });

  it('snaps to edge intersections and nearest-on-edge points (OSNAP modes)', () => {
    // Trait vertical traversant le rectangle : croise le côté bas en (10,0).
    const crossingLine = createEntityGeometry({
      dwgHandle: 'H-2',
      drawingId: 'dwg-1',
      levelId: 'lv-1',
      layerId: 'lyr-1',
      entityType: 'Line',
      rawGeometry: {
        kind: 'Polyline',
        closed: false,
        vertices: [
          { x: 10, y: -5 },
          { x: 10, y: 15 },
        ],
      },
      trueColorHex: '#EF4444',
      syncStatus: 'APP_LOGICAL',
    });
    const settings = { ...DEFAULT_SNAP_SETTINGS, snapToGrid: false, toleranceMeters: 3.2 };

    const hit = computeSnapPoint({ x: 10.7, y: 0.5 }, settings, {
      nodes: [], geometries: [sampleGeom, crossingLine], flowLines: [],
    });
    expect(hit.kind).toBe('INTERSECTION');
    expect(hit.point).toEqual({ x: 10, y: 0 });

    // Mode intersection coupé : bascule sur le point le plus proche du trait bas.
    const noIntersect = computeSnapPoint({ x: 10.7, y: 0.5 }, { ...settings, snapToIntersections: false }, {
      nodes: [], geometries: [sampleGeom, crossingLine], flowLines: [],
    });
    expect(noIntersect.kind).toBe('NEAREST');
    expect(noIntersect.point).toEqual({ x: 10.7, y: 0 });

    // Près du côté droit, loin des extrémités et du milieu : « sur trait ».
    const near = computeSnapPoint({ x: 21.2, y: 7.6 }, { ...settings, toleranceMeters: 6 }, {
      nodes: [], geometries: [sampleGeom], flowLines: [],
    });
    expect(near.kind).toBe('NEAREST');
    expect(near.point).toEqual({ x: 20, y: 7.6 });
  });

  it('matches snap presets and falls back to custom', () => {
    expect(matchSnapPreset(DEFAULT_SNAP_SETTINGS)).toBe('standard');
    expect(matchSnapPreset({ ...DEFAULT_SNAP_SETTINGS, enabled: false })).toBe('off');
    expect(matchSnapPreset({ ...DEFAULT_SNAP_SETTINGS, snapToGrid: false, snapToMidpoints: false, snapToNearest: false, aperturePx: 8 })).toBe('precis');
    expect(matchSnapPreset({ ...DEFAULT_SNAP_SETTINGS, aperturePx: 20 })).toBe('custom');
    expect(SNAP_PRESETS).toHaveLength(4);
    for (const p of SNAP_PRESETS) {
      expect(typeof p.settings.aperturePx).toBe('number');
      expect(matchSnapPreset(p.settings)).toBe(p.id);
    }
  });

  it('sizes the snap aperture in screen pixels (constant on screen at any zoom or coordinate scale)', () => {
    // Vue plan entier métrique (800 m / 1600 px) : 12 px = 6 m.
    expect(snapToleranceMeters(800, 500, 1600, 1000)).toBeCloseTo(6, 6);
    // Même plan en unités mm (800 000 / 1600 px) : 12 px à l'écran également.
    expect(snapToleranceMeters(800_000, 500_000, 1600, 1000)).toBeCloseTo(6000, 6);
    // Zoom avant (40 m) : toujours 12 px.
    expect(snapToleranceMeters(40, 25, 1600, 1000)).toBeCloseTo(0.3, 6);
    // Rect inconnu (premier rendu) : repli métrique borné.
    expect(snapToleranceMeters(800, 500, 0, 0)).toBeCloseTo(3.2, 6);
  });

  it('builds SVG paths for straight, orthogonal, rounded, and bezier routing modes (Y inverted)', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ];
    expect(buildFlowSvgPath(pts, 'straight')).toBe('M 0 0 L 10 -10 L 20 0');
    expect(buildFlowSvgPath(pts, 'orthogonal')).toContain('M 0 0');
    expect(buildFlowSvgPath(pts, 'rounded')).toContain('Q ');
    expect(buildFlowSvgPath(pts, 'bezier')).toContain('C ');
  });

  it('computes polygon area/perimeter and creates linked Layer 1 + Layer 2 zone', () => {
    const rect = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 0, y: 10 },
    ];
    const ap = polygonAreaAndPerimeter(rect);
    expect(ap.area).toBeCloseTo(200, 3);
    expect(ap.perimeter).toBeCloseTo(60, 3);

    const { geometry, zone } = buildZoneFromPolygon({
      vertices: rect,
      levelId: 'lv-1',
      drawingId: 'dwg-1',
      layerId: 'lyr-1',
      code: 'Z-W01',
      name: 'Zone Test',
      categoryId: 'cat-retail',
      accessRestriction: 'AIRSIDE_STERILE',
      colorOverride: '#0284C7',
    });
    expect(geometry.syncStatus).toBe('APP_LOGICAL');
    expect(zone.syncState).toBe('APP_ONLY');
    expect(zone.geometryRefs).toEqual([geometry.id]);
    expect(zone.areaMeters2).toBeCloseTo(200, 2);
  });

  it('exposes all terminal flow presets and instantiates process templates cleanly', () => {
    expect(TERMINAL_FLOW_PRESETS.length).toBeGreaterThanOrEqual(13);
    const categories = new Set(TERMINAL_FLOW_PRESETS.map((p) => p.category));
    expect(categories.has('TRANSFER')).toBe(true);
    expect(categories.has('GOODS')).toBe(true);
    expect(categories.has('WASTE')).toBe(true);
    expect(categories.has('CREW_STAFF')).toBe(true);

    const depTpl = FLOW_PROCESS_TEMPLATES.find((t) => t.id === 'tpl-int-dep-eco')!;
    const line = instantiateFlowTemplate(depTpl, 'lv-2', { x: 50, y: 20 }, 60);
    expect(line.steps.length).toBe(10);
    expect(line.points.length).toBe(10);
    expect(line.showStepNumbers).toBe(true);
    expect(line.levelId).toBe('lv-2');
    expect(line.animated).toBe(true);
  });
});
