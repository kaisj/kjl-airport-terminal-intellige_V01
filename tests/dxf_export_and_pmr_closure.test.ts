import { describe, expect, it } from 'vitest';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import { buildProjectDxfString } from '../src/engines/dxfExportEngine';
import { analyzePmrGraph, findPmrPath, PMR_EXTERIOR } from '../src/engines/pmrGraphEngine';
import type { AirportProject, Opening } from '../src/schema/types';

function makeOpening(partial: Partial<Opening> & Pick<Opening, 'id' | 'code' | 'zoneAId' | 'zoneBId' | 'levelId'>): Opening {
  return {
    name: partial.code,
    kind: 'DOOR',
    position: { x: 0, y: 0 },
    angleRad: 0,
    widthMeters: { value: 1.4, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
    state: 'OPEN',
    direction: 'BIDIRECTIONAL',
    source: 'MANUAL',
    confidence: 1,
    evidenceFr: 'test',
    ...partial,
  };
}

describe('DXF export engine', () => {
  it('generates valid AC1015 ASCII DXF with required sections, layers, and entities', () => {
    const project = buildDemoAirportProject();
    const lv = project.levels[0].id;
    const dxf = buildProjectDxfString(project, { levelId: lv, scenarioLabel: 'BASE' });

    expect(dxf).toContain('AC1015');
    expect(dxf).toContain('SECTION\n2\nHEADER');
    expect(dxf).toContain('SECTION\n2\nTABLES');
    expect(dxf).toContain('SECTION\n2\nENTITIES');
    expect(dxf).toContain('LWPOLYLINE');
    expect(dxf).toContain('CARTOUCHE');
    expect(dxf).toContain('ZONES_TEXT');
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });

  it('exports ALL levels side-by-side without crashing', () => {
    const project = buildDemoAirportProject();
    const dxf = buildProjectDxfString(project, { levelId: 'ALL', title: 'Master Plan' });
    expect(dxf).toContain('Master Plan');
    expect(dxf).toContain('Tous niveaux');
    expect(dxf.length).toBeGreaterThan(500);
  });
});

describe('PMR closure & detour simulator', () => {
  function buildLoopProject(): AirportProject {
    const base = buildDemoAirportProject();
    const lv = base.levels[0].id;
    const zA = base.zones[0];
    const zB = base.zones[1];
    const zC = base.zones[2];
    const openings: Opening[] = [
      makeOpening({ id: 'op-ab', code: 'D-AB', levelId: lv, zoneAId: zA.id, zoneBId: zB.id }),
      makeOpening({ id: 'op-bc', code: 'D-BC', levelId: lv, zoneAId: zB.id, zoneBId: zC.id }),
      makeOpening({ id: 'op-a-ext', code: 'D-AE', levelId: lv, zoneAId: zA.id, zoneBId: null }),
      makeOpening({ id: 'op-c-ext', code: 'D-CE', levelId: lv, zoneAId: zC.id, zoneBId: null }),
    ];
    return {
      ...base,
      zones: [
        { ...zA, accessRestriction: 'PUBLIC' },
        { ...zB, accessRestriction: 'PUBLIC' },
        { ...zC, accessRestriction: 'PUBLIC' },
      ],
      segments: [],
      openings,
    };
  }

  it('reroutes around a closed door and detects path severance when all exits are blocked', () => {
    const proj = buildLoopProject();
    const zA = proj.zones[0].id;

    // Nominal: A exits directly via D-AE in 1 hop
    const nominal = findPmrPath(proj, zA, PMR_EXTERIOR);
    expect(nominal).not.toBeNull();
    expect(nominal?.hops).toBe(1);

    // Block D-AE: detour must go A -> B -> C -> EXT (3 hops)
    const detour = findPmrPath(proj, zA, PMR_EXTERIOR, { blockedOpeningIds: ['op-a-ext'] });
    expect(detour).not.toBeNull();
    expect(detour?.hops).toBe(3);
    expect(detour?.openingIds).toEqual(['op-ab', 'op-bc', 'op-c-ext']);

    // Block zone B too: path is severed
    const severed = findPmrPath(proj, zA, PMR_EXTERIOR, {
      blockedOpeningIds: ['op-a-ext'],
      blockedZoneIds: [proj.zones[1].id],
    });
    expect(severed).toBeNull();

    // Analysis marks zone A without PMR egress when both exits are cut
    const analysis = analyzePmrGraph(proj, {
      blockedOpeningIds: ['op-a-ext'],
      blockedZoneIds: [proj.zones[1].id],
    });
    expect(analysis.noPmrEgressZones.map((z) => z.id)).toContain(zA);
  });
});
