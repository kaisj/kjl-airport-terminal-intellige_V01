/**
 * Automatic DXF staged-import planner.
 *
 * Inspects browser hardware hints (deviceMemory, hardwareConcurrency) and DXF
 * complexity (total entities, INSERT block count, layer sizes) to pick a safe
 * per-stage budget, automatically split layers into balanced sequential stages
 * (closed contours first, oversized heavy layers isolated), and yield between
 * stages so the UI never freezes on very large plans.
 */

export type AutoBlockMode = 'fast' | 'partial' | 'full';
export type BudgetTier = 'safe' | 'balanced' | 'performance';

export interface DxfBudgetInput {
  totalEntities: number;
  insertCount: number;
  layerCount: number;
}

export interface DxfBudgetEnv {
  deviceMemoryGb?: number;
  hardwareConcurrency?: number;
}

export interface DxfAutoBudget {
  tier: BudgetTier;
  deviceMemoryGb: number;
  hardwareConcurrency: number;
  maxEntitiesPerStage: number;
  maxLayersPerStage: number;
  blockMode: AutoBlockMode;
  maxExpandedChildren: number;
  autoRecommended: boolean;
}

export interface PlannableLayer {
  name: string;
  count: number;
  closedCount: number;
}

export interface DxfImportStagePlan {
  /** 1-based stage index */
  index: number;
  layers: string[];
  entityCount: number;
  closedCount: number;
  /** True when a single layer exceeds maxEntitiesPerStage and runs alone */
  isHeavySolo: boolean;
  category: 'closed' | 'normal' | 'heavy';
}

const FAST_INSERT_THRESHOLD = 1_500;
const PARTIAL_INSERT_THRESHOLD = 300;
const HUGE_TOTAL_ENTITIES = 40_000;

function readRuntimeEnv(override?: DxfBudgetEnv): { deviceMemoryGb: number; hardwareConcurrency: number } {
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { deviceMemory?: number })
    : undefined;
  const rawMem = override?.deviceMemoryGb ?? nav?.deviceMemory;
  const rawCores = override?.hardwareConcurrency ?? nav?.hardwareConcurrency;
  const deviceMemoryGb = typeof rawMem === 'number' && Number.isFinite(rawMem) && rawMem > 0 ? rawMem : 4;
  const hardwareConcurrency = typeof rawCores === 'number' && Number.isFinite(rawCores) && rawCores > 0
    ? Math.round(rawCores)
    : 4;
  return { deviceMemoryGb, hardwareConcurrency };
}

/**
 * Estimates a safe import budget for the current device and DXF file.
 */
export function detectImportBudget(input: DxfBudgetInput, env?: DxfBudgetEnv): DxfAutoBudget {
  const { deviceMemoryGb, hardwareConcurrency } = readRuntimeEnv(env);
  const totalEntities = Math.max(0, input.totalEntities);
  const insertCount = Math.max(0, input.insertCount);
  const layerCount = Math.max(0, input.layerCount);

  let tier: BudgetTier = 'balanced';
  let maxEntitiesPerStage = 3_000;
  let maxLayersPerStage = 16;

  if (deviceMemoryGb <= 2 || hardwareConcurrency <= 2) {
    tier = 'safe';
    maxEntitiesPerStage = 1_800;
    maxLayersPerStage = 10;
  } else if (deviceMemoryGb >= 8 && hardwareConcurrency >= 6) {
    tier = 'performance';
    maxEntitiesPerStage = 5_000;
    maxLayersPerStage = 24;
  }

  if (totalEntities > HUGE_TOTAL_ENTITIES) {
    maxEntitiesPerStage = Math.min(maxEntitiesPerStage, 2_500);
    maxLayersPerStage = Math.min(maxLayersPerStage, 14);
  }

  let blockMode: AutoBlockMode = 'full';
  let maxExpandedChildren = 150_000;
  if (insertCount > FAST_INSERT_THRESHOLD || (totalEntities > HUGE_TOTAL_ENTITIES && deviceMemoryGb <= 4)) {
    blockMode = 'fast';
    maxExpandedChildren = 0;
  } else if (insertCount > PARTIAL_INSERT_THRESHOLD) {
    blockMode = 'partial';
    maxExpandedChildren = 25_000;
  }

  const autoRecommended =
    totalEntities > maxEntitiesPerStage ||
    layerCount > maxLayersPerStage ||
    insertCount > FAST_INSERT_THRESHOLD;

  return {
    tier,
    deviceMemoryGb,
    hardwareConcurrency,
    maxEntitiesPerStage,
    maxLayersPerStage,
    blockMode,
    maxExpandedChildren,
    autoRecommended,
  };
}

/**
 * Splits active layers into balanced, ordered import stages:
 * 1. Closed-contour layers first (zones & footprint appear immediately).
 * 2. Normal layers packed up to maxEntitiesPerStage / maxLayersPerStage.
 * 3. Oversized heavy layers isolated in dedicated solo stages.
 */
export function planDxfImportStages(
  layers: ReadonlyArray<PlannableLayer>,
  budget: Pick<DxfAutoBudget, 'maxEntitiesPerStage' | 'maxLayersPerStage'>,
  alreadyImported?: ReadonlySet<string>,
): DxfImportStagePlan[] {
  const maxEnt = Math.max(1, budget.maxEntitiesPerStage);
  const maxLyr = Math.max(1, budget.maxLayersPerStage);

  const pending = layers.filter(
    (l) => l.count > 0 && !(alreadyImported?.has(l.name)),
  );

  const closedLayers: PlannableLayer[] = [];
  const normalLayers: PlannableLayer[] = [];
  const heavyLayers: PlannableLayer[] = [];

  for (const l of pending) {
    if (l.count > maxEnt) heavyLayers.push(l);
    else if (l.closedCount > 0) closedLayers.push(l);
    else normalLayers.push(l);
  }

  const byCountDesc = (a: PlannableLayer, b: PlannableLayer) =>
    b.count - a.count || a.name.localeCompare(b.name);

  closedLayers.sort(byCountDesc);
  normalLayers.sort(byCountDesc);
  heavyLayers.sort((a, b) => a.count - b.count || a.name.localeCompare(b.name));

  const stages: DxfImportStagePlan[] = [];

  const packBucket = (bucket: PlannableLayer[], category: 'closed' | 'normal') => {
    const bins: Array<{ layers: string[]; entityCount: number; closedCount: number }> = [];
    for (const l of bucket) {
      let target = bins.find(
        (b) => b.entityCount + l.count <= maxEnt && b.layers.length < maxLyr,
      );
      if (!target) {
        target = { layers: [], entityCount: 0, closedCount: 0 };
        bins.push(target);
      }
      target.layers.push(l.name);
      target.entityCount += l.count;
      target.closedCount += l.closedCount;
    }
    for (const bin of bins) {
      stages.push({
        index: stages.length + 1,
        layers: bin.layers,
        entityCount: bin.entityCount,
        closedCount: bin.closedCount,
        isHeavySolo: false,
        category,
      });
    }
  };

  packBucket(closedLayers, 'closed');
  packBucket(normalLayers, 'normal');

  for (const l of heavyLayers) {
    stages.push({
      index: stages.length + 1,
      layers: [l.name],
      entityCount: l.count,
      closedCount: l.closedCount,
      isHeavySolo: true,
      category: 'heavy',
    });
  }

  return stages;
}

/**
 * Short cooperative pause between automatic stages so the browser can paint
 * progress updates and reclaim temporary memory before the next batch.
 */
export function estimateStagePauseMs(stageEntities: number, budget: Pick<DxfAutoBudget, 'tier'>): number {
  const base = budget.tier === 'safe' ? 90 : budget.tier === 'performance' ? 35 : 60;
  const loadBonus = Math.min(80, Math.floor(Math.max(0, stageEntities) / 250) * 5);
  return base + loadBonus;
}
