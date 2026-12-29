import { describe, expect, it } from 'vitest';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import {
  clampOpeningWidth,
  computeOpeningStats,
  createManualOpening,
  duplicateOpeningOffset,
  findNearestOpeningAnchor,
  nudgeOpeningAlongBoundary,
  resizeOpeningWidth,
  snapOpeningToAnyBoundaryOrContour,
} from '../src/engines/openingEngine';

describe('Openings manager helpers', () => {
  it('clamps and resizes opening clear widths on 0.05m steps', () => {
    expect(clampOpeningWidth(0.1)).toBe(0.4);
    expect(clampOpeningWidth(99)).toBe(20);
    expect(clampOpeningWidth(1.23)).toBe(1.25);

    const project = buildDemoAirportProject();
    const z = project.zones[0];
    const op = createManualOpening(project, {
      levelId: z.levelId,
      zoneAId: z.id,
      zoneBId: null,
      position: { x: 0, y: 0 },
      kind: 'DOOR',
      widthMeters: 1.2,
    });
    expect(op.widthMeters.value).toBe(1.2);
    expect(op.state).toBe('OPEN');
    const resized = resizeOpeningWidth(op, 2.38);
    expect(resized.value).toBe(2.4);
    expect(resized.dataSource).toBe('USER_INPUT');
  });

  it('computes PMR and controlled opening KPI stats per level', () => {
    const project = buildDemoAirportProject();
    const z = project.zones[0];
    const op1 = createManualOpening(project, {
      levelId: z.levelId,
      zoneAId: z.id,
      zoneBId: null,
      position: { x: 0, y: 0 },
      kind: 'DOOR',
      widthMeters: 1.2,
    });
    const op2 = createManualOpening(
      { ...project, openings: [op1] },
      {
        levelId: z.levelId,
        zoneAId: z.id,
        zoneBId: null,
        position: { x: 4, y: 0 },
        kind: 'AIRLOCK_SAS',
        widthMeters: 0.75,
      }
    );
    const op3 = createManualOpening(
      { ...project, openings: [op1, op2] },
      {
        levelId: z.levelId,
        zoneAId: z.id,
        zoneBId: null,
        position: { x: 8, y: 0 },
        kind: 'PASSAGE',
        widthMeters: null,
      }
    );
    const stats = computeOpeningStats([op1, op2, op3], z.levelId);
    expect(stats.total).toBe(3);
    expect(stats.pmrCompliant).toBe(1);
    expect(stats.pmrNonCompliant).toBe(1);
    expect(stats.widthUnknown).toBe(1);
    expect(stats.controlled).toBe(1);
    expect(stats.byKind.DOOR).toBe(1);
    expect(stats.byKind.AIRLOCK_SAS).toBe(1);
  });

  it('finds an anchor, snaps to contour even without AutoCAD blocks, nudges and duplicates cleanly', () => {
    const project = buildDemoAirportProject();
    const z = project.zones[0];
    const anchor = findNearestOpeningAnchor(z.id, null, z.levelId, project);
    expect(anchor).not.toBeNull();
    const snapped = snapOpeningToAnyBoundaryOrContour(
      { x: anchor!.position.x + 0.3, y: anchor!.position.y + 0.3 },
      z.levelId,
      project,
      undefined,
      6
    );
    expect(snapped).not.toBeNull();
    const created = createManualOpening(project, {
      levelId: z.levelId,
      zoneAId: snapped!.zoneAId,
      zoneBId: snapped!.zoneBId,
      position: snapped!.position,
      angleRad: snapped!.angleRad,
      kind: 'DOOR',
      widthMeters: 1.8,
      name: 'Baie Nord',
    });
    expect(created.name).toBe('Baie Nord');
    expect(created.widthMeters.value).toBe(1.8);

    const moved = nudgeOpeningAlongBoundary(created, 1.5, project);
    expect(Number.isFinite(moved.position.x)).toBe(true);
    expect(Number.isFinite(moved.position.y)).toBe(true);

    const dup = duplicateOpeningOffset(created, { ...project, openings: [created] });
    expect(dup.id).not.toBe(created.id);
    expect(dup.code).toBe('OP-02');
    expect(dup.widthMeters.value).toBe(1.8);
    expect(dup.kind).toBe('DOOR');
  });
});
