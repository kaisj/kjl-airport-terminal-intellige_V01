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
  /** Total de sommets (polylignes/hachures) — la mémoire suit les sommets, pas seulement les entités. */
  totalVertices?: number;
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
  /** Nombre de sommets du calque (0/inconnu = poids entité seul). */
  vertexCount?: number;
}

/**
 * Poids mémoire d'un calque/palier : 1 entité ≈ 1 unité, 1 sommet ≈ 0,05.
 * Un calque de 200 polylignes hypersegmentées (50 000 sommets) pèse alors
 * autant qu'environ 2 700 entités simples — les budgets par entité seule
 * sous-estimaient la RAM réelle des plans de détail.
 */
export const VERTEX_WEIGHT = 0.05;

export function layerWeight(layer: Pick<PlannableLayer, 'count' | 'vertexCount'>): number {
  return Math.max(0, layer.count) + Math.max(0, layer.vertexCount ?? 0) * VERTEX_WEIGHT;
}

export interface DxfImportStagePlan {
  /** 1-based stage index */
  index: number;
  layers: string[];
  entityCount: number;
  closedCount: number;
  /** Cumul des sommets des calques du palier (0 si non mesuré). */
  vertexCount: number;
  /** Poids budgétaire du palier (entités + sommets pondérés) — pilote le packing. */
  weight: number;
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
  const weightedTotal = totalEntities + Math.max(0, input.totalVertices ?? 0) * VERTEX_WEIGHT;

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
    weightedTotal > maxEntitiesPerStage ||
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
    // Lourd = entités OU poids (sommets) au-dessus du budget par palier.
    if (layerWeight(l) > maxEnt) heavyLayers.push(l);
    else if (l.closedCount > 0) closedLayers.push(l);
    else normalLayers.push(l);
  }

  const byCountDesc = (a: PlannableLayer, b: PlannableLayer) =>
    layerWeight(b) - layerWeight(a) || a.name.localeCompare(b.name);

  closedLayers.sort(byCountDesc);
  normalLayers.sort(byCountDesc);
  heavyLayers.sort((a, b) => layerWeight(a) - layerWeight(b) || a.name.localeCompare(b.name));

  const stages: DxfImportStagePlan[] = [];

  const packBucket = (bucket: PlannableLayer[], category: 'closed' | 'normal') => {
    const bins: Array<{ layers: string[]; entityCount: number; closedCount: number; vertexCount: number; weight: number }> = [];
    for (const l of bucket) {
      const w = layerWeight(l);
      let target = bins.find(
        (b) => b.weight + w <= maxEnt && b.layers.length < maxLyr,
      );
      if (!target) {
        target = { layers: [], entityCount: 0, closedCount: 0, vertexCount: 0, weight: 0 };
        bins.push(target);
      }
      target.layers.push(l.name);
      target.entityCount += l.count;
      target.closedCount += l.closedCount;
      target.vertexCount += Math.max(0, l.vertexCount ?? 0);
      target.weight += w;
    }
    for (const bin of bins) {
      stages.push({
        index: stages.length + 1,
        layers: bin.layers,
        entityCount: bin.entityCount,
        closedCount: bin.closedCount,
        vertexCount: bin.vertexCount,
        weight: bin.weight,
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
      vertexCount: Math.max(0, l.vertexCount ?? 0),
      weight: layerWeight(l),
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
