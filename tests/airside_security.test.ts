import { describe, expect, it } from 'vitest';
import {
  getHighestSecurityBadgeTier,
  getRequiredSecurityBadgeForEquipment,
  getRequiredSecurityBadgeForFlowLine,
  getRequiredSecurityBadgeForNode,
  getRequiredSecurityBadgeForSegment,
  getRequiredSecurityBadgeForZone,
  runAirsideSecurityChecks,
  verifyAirsideZoneAccess,
} from '../src/engines/airsideSecurityEngine';
import { buildZoneFromPolygon, translateEntityGeometry } from '../src/engines/cadDrawingEngine';
import type { Category, CirculationNode, CirculationSegment, DrawnFlowLine } from '../src/schema/types';

describe('airsideSecurityEngine', () => {
  const categories: Category[] = [
    { id: 'cat-security', code: 'SEC', name: 'Contrôle Sûreté', domain: 'AIRSIDE_CONTROLLED', colorHex: '#EF4444', defaultAccessLevel: 'SECURITY_RESTRICTED' },
    { id: 'cat-public', code: 'PUB', name: 'Hall Public', domain: 'LANDSIDE_PUBLIC', colorHex: '#60A5FA', defaultAccessLevel: 'PUBLIC' },
  ];

  const makeRectZone = (id: string, code: string, x1: number, y1: number, x2: number, y2: number, access: 'SECURITY_RESTRICTED' | 'PUBLIC' | 'FORBIDDEN', categoryId = 'cat-security') => {
    const built = buildZoneFromPolygon({
      vertices: [
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y2 },
        { x: x1, y: y2 },
      ],
      levelId: 'lv-1',
      drawingId: 'dwg-1',
      layerId: 'lyr-1',
      code,
      name: code,
      categoryId,
      accessRestriction: access,
    });
    return { ...built, zone: { ...built.zone, id } };
  };

  it('reports COMPLIANT when checkpoint is present and no conflicts exist', () => {
    const sec = makeRectZone('z-sec', 'SEC-01', 0, 0, 20, 20, 'SECURITY_RESTRICTED');
    const pif: CirculationNode = {
      id: 'n-pif',
      code: 'PIF-1',
      label: 'Contrôle sûreté',
      type: 'CHECKPOINT',
      levelId: 'lv-1',
      position: { x: 10, y: 2 },
      capacityPerHour: { value: 600, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    };
    const res = verifyAirsideZoneAccess(sec.zone, {
      zones: [sec.zone],
      geometries: [sec.geometry],
      nodes: [pif],
      segments: [],
      categories,
      drawnFlowLines: [],
    });
    expect(res.status).toBe('COMPLIANT');
    expect(res.hasCheckpoint).toBe(true);
    expect(res.checkpointCodes).toContain('PIF-1');
    expect(res.issues).toHaveLength(0);
  });

  it('flags CRITICAL when an unscreened LANDSIDE segment enters a restricted security zone', () => {
    const sec = makeRectZone('z-sec', 'SEC-02', 10, 0, 30, 20, 'SECURITY_RESTRICTED');
    const n1: CirculationNode = {
      id: 'n1', code: 'L1', label: 'Hall', type: 'ENTRANCE', levelId: 'lv-1', position: { x: 0, y: 10 },
      capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    };
    const n2: CirculationNode = {
      id: 'n2', code: 'L2', label: 'Corridor', type: 'DECISION', levelId: 'lv-1', position: { x: 40, y: 10 },
      capacityPerHour: { value: null, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
    };
    const seg: CirculationSegment = {
      id: 'seg-land', code: 'SEG-L1', fromNodeId: 'n1', toNodeId: 'n2', levelId: 'lv-1',
      isVerticalTransition: false, direction: 'ONE_WAY',
      widthMeters: { value: 4, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
      lengthMeters: 40, allowedModes: ['PEDESTRIAN'], flowDomain: 'LANDSIDE',
      maxCapacityPerHour: { value: 1200, unit: 'pax/h', dataSource: 'USER_INPUT', isEstimate: false },
      restrictions: [], active: true,
    };
    const res = verifyAirsideZoneAccess(sec.zone, {
      zones: [sec.zone],
      geometries: [sec.geometry],
      nodes: [n1, n2],
      segments: [seg],
      categories,
      drawnFlowLines: [],
    });
    expect(res.status).toBe('CRITICAL');
    expect(res.unscreenedSegmentCodes).toContain('SEG-L1');
    expect(res.issues.some((i) => i.code === 'AIRSIDE_UNSCREENED_ENTRY')).toBe(true);
    expect(res.issues.some((i) => i.code === 'AIRSIDE_NO_CHECKPOINT')).toBe(true);
  });

  it('flags WARNING for public zone overlap and CRITICAL for forbidden flow line breach', () => {
    const pub = makeRectZone('z-pub', 'PUB-01', 0, 0, 20, 20, 'PUBLIC', 'cat-public');
    const sec = makeRectZone('z-forb', 'SEC-03', 10, 0, 30, 20, 'FORBIDDEN');
    const fl: DrawnFlowLine = {
      id: 'fl-1', code: 'DEP-1', name: 'Int Dep', levelId: 'lv-1', category: 'OD_INT_DEP', domain: 'PASSENGER',
      points: [{ x: 0, y: 10 }, { x: 40, y: 10 }],
      colorHex: '#B91C1C', width: 1.5, opacity: 1, lineStyle: 'solid', routing: 'straight',
      startHead: 'dot', endHead: 'arrow', animated: true, animationDir: 'forward', animationSpeed: 1,
      glow: false, showStepNumbers: false, steps: [], visible: true, createdAt: new Date().toISOString(),
    };
    const issues = runAirsideSecurityChecks({
      zones: [pub.zone, sec.zone],
      geometries: [pub.geometry, sec.geometry],
      nodes: [],
      segments: [],
      categories,
      drawnFlowLines: [fl],
    });
    expect(issues.some((i) => i.code === 'AIRSIDE_PUBLIC_OVERLAP')).toBe(true);
    expect(issues.some((i) => i.code === 'AIRSIDE_FLOW_BREACH' && i.severity === 'critical')).toBe(true);
  });

  it('maps mandatory security badge tiers (Alpha, Bravo, Charlie, Public) accurately', () => {
    const catMap = new Map(categories.map((c) => [c.id, c]));
    expect(getRequiredSecurityBadgeForZone({ accessRestriction: 'SECURITY_RESTRICTED', categoryId: 'cat-security' }, catMap).tier).toBe('AIRSIDE_ALPHA');
    expect(getRequiredSecurityBadgeForZone({ accessRestriction: 'FORBIDDEN', categoryId: 'cat-security' }, catMap).tier).toBe('AIRSIDE_ALPHA');
    expect(getRequiredSecurityBadgeForZone({ accessRestriction: 'AIRSIDE_STERILE', categoryId: 'cat-security' }, catMap).tier).toBe('AIRSIDE_BRAVO');
    expect(getRequiredSecurityBadgeForZone({ accessRestriction: 'STAFF_ONLY', categoryId: 'cat-public' }, catMap).tier).toBe('AIRSIDE_CHARLIE');
    expect(getRequiredSecurityBadgeForZone({ accessRestriction: 'PUBLIC', categoryId: 'cat-public' }, catMap).tier).toBe('LANDSIDE_PUBLIC');
    expect(getRequiredSecurityBadgeForNode({ type: 'CHECKPOINT' }).tier).toBe('AIRSIDE_ALPHA');
    expect(getRequiredSecurityBadgeForNode({ type: 'GATE' }).tier).toBe('AIRSIDE_BRAVO');
    expect(getRequiredSecurityBadgeForNode({ type: 'STAIRCASE', verticalCategory: 'STAFF' }).tier).toBe('AIRSIDE_CHARLIE');
    expect(getRequiredSecurityBadgeForSegment({ flowDomain: 'AIRSIDE' }).tier).toBe('AIRSIDE_BRAVO');
    expect(getRequiredSecurityBadgeForEquipment({ type: 'XRAY_SCREENING' }).tier).toBe('AIRSIDE_ALPHA');
    expect(getRequiredSecurityBadgeForFlowLine({ domain: 'CREW_STAFF', category: 'CREW_STAFF' }).tier).toBe('AIRSIDE_CHARLIE');
    expect(getRequiredSecurityBadgeForFlowLine({ domain: 'EMERGENCY', category: 'EMERGENCY' }).tier).toBe('AIRSIDE_ALPHA');
    expect(getHighestSecurityBadgeTier(['LANDSIDE_PUBLIC', 'AIRSIDE_CHARLIE', 'AIRSIDE_BRAVO'])).toBe('AIRSIDE_BRAVO');
    expect(getHighestSecurityBadgeTier(['AIRSIDE_CHARLIE', 'AIRSIDE_ALPHA'])).toBe('AIRSIDE_ALPHA');
  });

  it('respects manual securityBadgeOverride and translates zone geometry losslessly', () => {
    const catMap = new Map(categories.map((c) => [c.id, c]));
    const overridden = getRequiredSecurityBadgeForZone(
      { accessRestriction: 'PUBLIC', categoryId: 'cat-public', securityBadgeOverride: 'AIRSIDE_ALPHA' },
      catMap
    );
    expect(overridden.tier).toBe('AIRSIDE_ALPHA');
    expect(overridden.reasonEn).toBe('Manual override');

    const built = makeRectZone('z-move', 'MV-01', 0, 0, 10, 10, 'PUBLIC', 'cat-public');
    const moved = translateEntityGeometry(built.geometry, 5.5, -3.2);
    expect(moved.centroid.x).toBeCloseTo(built.geometry.centroid.x + 5.5, 2);
    expect(moved.centroid.y).toBeCloseTo(built.geometry.centroid.y - 3.2, 2);
    expect(moved.bbox.minX).toBeCloseTo(5.5, 2);
    expect(moved.bbox.minY).toBeCloseTo(-3.2, 2);
  });
});
