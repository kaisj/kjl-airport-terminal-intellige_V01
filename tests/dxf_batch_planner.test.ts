import { describe, expect, it } from 'vitest';
import {
  detectImportBudget,
  estimateStagePauseMs,
  planDxfImportStages,
  type PlannableLayer,
} from '../src/engines/dxfBatchPlanner';

describe('dxfBatchPlanner — automatic capacity detection & stage splitting', () => {
  it('detects safe / balanced / performance profiles from hardware hints and DXF complexity', () => {
    const low = detectImportBudget(
      { totalEntities: 10_000, insertCount: 50, layerCount: 20 },
      { deviceMemoryGb: 2, hardwareConcurrency: 2 },
    );
    expect(low.tier).toBe('safe');
    expect(low.maxEntitiesPerStage).toBe(1_800);
    expect(low.autoRecommended).toBe(true);

    const mid = detectImportBudget(
      { totalEntities: 500, insertCount: 10, layerCount: 5 },
      { deviceMemoryGb: 4, hardwareConcurrency: 4 },
    );
    expect(mid.tier).toBe('balanced');
    expect(mid.maxEntitiesPerStage).toBe(3_000);
    expect(mid.blockMode).toBe('full');
    expect(mid.autoRecommended).toBe(false);

    const huge = detectImportBudget(
      { totalEntities: 55_000, insertCount: 8_998, layerCount: 128 },
      { deviceMemoryGb: 16, hardwareConcurrency: 12 },
    );
    expect(huge.tier).toBe('performance');
    expect(huge.blockMode).toBe('fast');
    expect(huge.maxEntitiesPerStage).toBeLessThanOrEqual(2_500);
    expect(huge.autoRecommended).toBe(true);
  });

  it('orders closed-contour layers first, packs balanced bins, and isolates oversized heavy layers', () => {
    const layers: PlannableLayer[] = [
      { name: 'A-WALL', count: 1_200, closedCount: 40 },
      { name: 'A-ZONE', count: 900, closedCount: 60 },
      { name: 'A-FURN', count: 1_400, closedCount: 0 },
      { name: 'A-ANNO', count: 1_100, closedCount: 0 },
      { name: 'A-GRID', count: 800, closedCount: 0 },
      { name: 'A-GLAZ-CWMG-P', count: 4_200, closedCount: 0 },
      { name: 'EMPTY', count: 0, closedCount: 0 },
      { name: 'DONE', count: 500, closedCount: 10 },
    ];

    const stages = planDxfImportStages(
      layers,
      { maxEntitiesPerStage: 2_500, maxLayersPerStage: 10 },
      new Set(['DONE']),
    );

    // Stage 1 holds the closed-contour layers (zones first!).
    expect(stages[0].category).toBe('closed');
    expect(stages[0].layers).toEqual(['A-WALL', 'A-ZONE']);
    expect(stages[0].entityCount).toBe(2_100);

    // Heavy oversized layer gets its own solo stage at the end.
    const heavy = stages.find((s) => s.isHeavySolo);
    expect(heavy).toBeDefined();
    expect(heavy!.layers).toEqual(['A-GLAZ-CWMG-P']);
    expect(heavy!.category).toBe('heavy');

    // Every pending non-empty layer appears exactly once; EMPTY and DONE skipped.
    const flat = stages.flatMap((s) => s.layers);
    expect(flat).toHaveLength(6);
    expect(new Set(flat).size).toBe(6);
    expect(flat).not.toContain('EMPTY');
    expect(flat).not.toContain('DONE');

    // No non-solo stage exceeds maxEntitiesPerStage or maxLayersPerStage.
    for (const s of stages) {
      if (!s.isHeavySolo) {
        expect(s.entityCount).toBeLessThanOrEqual(2_500);
        expect(s.layers.length).toBeLessThanOrEqual(10);
      }
    }
  });

  it('respects maxLayersPerStage when many small layers exist', () => {
    const layers: PlannableLayer[] = Array.from({ length: 25 }, (_, i) => ({
      name: `L${i}`,
      count: 10,
      closedCount: 0,
    }));
    const stages = planDxfImportStages(layers, { maxEntitiesPerStage: 5_000, maxLayersPerStage: 10 });
    expect(stages).toHaveLength(3);
    expect(stages.map((s) => s.layers.length)).toEqual([10, 10, 5]);
  });

  it('computes bounded cooperative pauses between stages', () => {
    expect(estimateStagePauseMs(100, { tier: 'performance' })).toBeGreaterThanOrEqual(35);
    expect(estimateStagePauseMs(5_000, { tier: 'safe' })).toBeLessThanOrEqual(170);
  });
});
