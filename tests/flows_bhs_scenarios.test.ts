import { describe, expect, it } from 'vitest';
import { BHS_EQUIPMENT_CATALOG } from '../src/schema/catalogs';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import { analyzePassengerFlows } from '../src/engines/passengerFlowEngine';
import { analyzeBhsSystem } from '../src/engines/bhsEngine';
import { applyScenarioOverrides, compareScenarios, duplicateScenario } from '../src/engines/scenarioEngine';
import { computeParticlesAtTime } from '../src/engines/animationEngine';

describe('BHS catalog integrity (no invented OEM capacities)', () => {
  it('contains 19 airport BHS equipment types with no invented manufacturer capacities', () => {
    expect(BHS_EQUIPMENT_CATALOG.length).toBe(19);
    for (const item of BHS_EQUIPMENT_CATALOG) {
      expect(item).not.toHaveProperty('manufacturerCapacity');
      expect(item).not.toHaveProperty('defaultCapacity');
    }
  });
});

describe('passengerFlowEngine & bhsEngine', () => {
  it('computes passenger loads and travel time assumptions transparently', () => {
    const proj = buildDemoAirportProject();
    const res = analyzePassengerFlows(proj.passengerFlows, proj.routes, proj.nodes, proj.segments, proj.zones, proj.levels);
    expect(res.totalHourlyPax).toBeGreaterThan(1000);
    expect(res.segmentLoads.length).toBeGreaterThan(0);
    expect(res.globalAssumptions.length).toBeGreaterThan(0);
    for (const fm of Object.values(res.flowMetrics)) {
      expect(fm.isEstimate).toBe(true);
    }
  });

  it('detects out-of-service/blocked BHS equipment and outage scenario saturation', () => {
    const proj = buildDemoAirportProject();
    const baseBhs = analyzeBhsSystem(proj.equipment, proj.baggageFlows);
    expect(baseBhs.totalHourlyBags).toBeGreaterThan(0);

    const effMaint = applyScenarioOverrides(proj, 'scn-bhs-wrk');
    const maintBhs = analyzeBhsSystem(effMaint.equipment, effMaint.baggageFlows, {
      disabledEquipmentIds: effMaint.disabledEquipmentIds,
    });
    expect(maintBhs.equipmentLoads.some((e) => e.health === 'BLOCKED')).toBe(true);
  });
});

describe('scenarioEngine', () => {
  it('protects BASE scenario as locked and compares scenarios using deltas only', () => {
    const proj = buildDemoAirportProject();
    const base = proj.scenarios.find((s) => s.id === 'scn-base');
    expect(base?.isReferenceLocked).toBe(true);

    const copy = duplicateScenario(base!, 'Variante test', 'TEST');
    expect(copy.isReferenceLocked).toBe(false);
    expect(copy.parentScenarioId).toBe(base!.id);

    const cmp = compareScenarios(proj, ['scn-base', 'scn-peak-am', 'scn-bhs-wrk']);
    expect(cmp).toHaveLength(3);
    expect(cmp[1].summary.totalPaxPerHour).toBeGreaterThan(cmp[0].summary.totalPaxPerHour);
    expect(cmp[1].deltaPaxVsRef).toBeGreaterThan(0);
  });
});

describe('animationEngine (decoupled visual-only)', () => {
  it('interpolates particle positions along polylines without altering flows', () => {
    const tracks = [
      {
        id: 't1',
        kind: 'PASSENGER' as const,
        colorHex: '#0EA5E9',
        points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
        lengthMeters: 100,
        particleCount: 4,
        speedScale: 1,
      },
    ];
    const p0 = computeParticlesAtTime(tracks, 0, { densityFactor: 1, progressiveReveal: false });
    const p1 = computeParticlesAtTime(tracks, 2, { densityFactor: 1, progressiveReveal: false });
    expect(p0).toHaveLength(4);
    expect(p1).toHaveLength(4);
    expect(p1[0].x).not.toBeCloseTo(p0[0].x, 1);
  });

  it('supports independent phaseByKind clocks for passenger and baggage flows', () => {
    const tracks = [
      {
        id: 'pax',
        kind: 'PASSENGER' as const,
        colorHex: '#0EA5E9',
        points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
        lengthMeters: 100,
        particleCount: 1,
        speedScale: 1,
      },
      {
        id: 'bag',
        kind: 'BAGGAGE' as const,
        colorHex: '#06B6D4',
        points: [{ x: 0, y: 10 }, { x: 100, y: 10 }],
        lengthMeters: 100,
        particleCount: 1,
        speedScale: 1,
      },
      {
        id: 'veh',
        kind: 'VEHICLE' as const,
        colorHex: '#F59E0B',
        points: [{ x: 0, y: 10 }, { x: 100, y: 10 }],
        lengthMeters: 100,
        particleCount: 1,
        speedScale: 1,
      },
      {
        id: 'pmr',
        kind: 'PMR' as const,
        colorHex: '#8B5CF6',
        points: [{ x: 0, y: 20 }, { x: 100, y: 20 }],
        lengthMeters: 100,
        particleCount: 1,
        speedScale: 1,
      },
    ];
    const pts = computeParticlesAtTime(tracks, 0, {
      densityFactor: 1,
      progressiveReveal: false,
      phaseByKind: { PASSENGER: 2, BAGGAGE: 0, VEHICLE: 4, PMR: 1 },
    });
    const pax = pts.find((p) => p.trackId === 'pax')!;
    const bag = pts.find((p) => p.trackId === 'bag')!;
    const veh = pts.find((p) => p.trackId === 'veh')!;
    const pmr = pts.find((p) => p.trackId === 'pmr')!;
    expect(bag.x).toBeCloseTo(0, 4);
    expect(pmr.x).toBeGreaterThan(bag.x);
    expect(pax.x).toBeGreaterThan(pmr.x);
    expect(veh.x).toBeGreaterThan(pax.x);
  });
});
