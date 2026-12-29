/**
 * SyncOps — client des endpoints Bridge de publication gouvernée des zones.
 *
 * Flux : scan (lecture seule, entités taguées XDATA du DWG actif) → plan
 * côté client (`syncOpsEngine.computeSyncPlan`, diff par UUID/hash) →
 * apply (une transaction AutoCAD, tout ou rien, journal retourné) →
 * rollback explicite à partir du journal. Aucune écriture n'a lieu sans
 * confirmation utilisateur sur le plan ; les réponses DEMO SIMULATION ne
 * sont jamais traitées comme des publications réelles.
 */
import { callBridgeProxy, type BridgeProxyResult } from './bridgeClient';
import { isSimulatedBridgeData, type BridgeCallFn } from './drawingImport';
import type { ScannedSyncEntity, SyncPlanItem } from '../engines/syncOpsEngine';
import { syncPlanOperations } from '../engines/syncOpsEngine';

export const SYNCOPS_SCAN_TIMEOUT_MS = 60000;
export const SYNCOPS_APPLY_TIMEOUT_MS = 300000;
export const SYNCOPS_ROLLBACK_TIMEOUT_MS = 180000;

export interface SyncOpsCallOptions {
  port?: number;
  callBridge?: BridgeCallFn;
}

/** Entrée de journal de publication (permet le rollback côté Bridge). */
export interface SyncJournalEntry {
  action: string;
  handle?: string;
  newHandle?: string;
  oldHandle?: string;
  uuid?: string;
  prev?: Record<string, unknown>;
}

export interface SyncOpsScanResult {
  ok: boolean;
  simulated?: boolean;
  entities: ScannedSyncEntity[];
  error?: string;
}

export interface SyncOpsApplyResult {
  ok: boolean;
  simulated?: boolean;
  applied?: boolean;
  journal: SyncJournalEntry[];
  error?: string;
}

export interface SyncOpsRollbackResult {
  ok: boolean;
  simulated?: boolean;
  results: Array<{ action: string; uuid: string; ok: boolean; note?: string }>;
  error?: string;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(data: unknown): UnknownRecord | null {
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as UnknownRecord) : null;
}

const SIMULATION_MSG =
  'Bridge en DEMO SIMULATION : aucune lecture/écriture réelle dans AutoCAD. Lancez AutoCAD Windows + le Bridge (STARTDASHBOARD) pour publier.';

function bridgeFailure(
  result: BridgeProxyResult,
  fallback: string,
): { simulated: boolean; error: string } {
  const rec = asRecord(result.data);
  if (isSimulatedBridgeData(result.data)) return { simulated: true, error: SIMULATION_MSG };
  if (typeof rec?.error === 'string' && rec.error.trim()) return { simulated: false, error: rec.error.trim() };
  if (rec?.offline === true) {
    return { simulated: false, error: 'Bridge AutoCAD injoignable. Lancez AutoCAD + STARTDASHBOARD, puis rescannez.' };
  }
  if (rec?.timeout === true) {
    return { simulated: false, error: 'Délai dépassé côté Bridge. AutoCAD est peut-être encore occupé : vérifiez son état puis réessayez.' };
  }
  return { simulated: false, error: `${fallback} (HTTP ${result.status || 'hors ligne'}).` };
}

/** Scan des entités déjà publiées dans le DWG actif (XDATA KJL_ATI_SYNC). */
export async function scanSyncOps(options: SyncOpsCallOptions = {}): Promise<SyncOpsScanResult> {
  const callBridge = options.callBridge ?? callBridgeProxy;
  const res = await callBridge('POST', '/api/v1/syncops/scan', { simulation: false }, options.port, SYNCOPS_SCAN_TIMEOUT_MS);
  const rec = asRecord(res.data);
  if (!res.ok || rec?.ok !== true || isSimulatedBridgeData(res.data)) {
    const failure = bridgeFailure(res, 'Scan SyncOps refusé par le Bridge');
    return { ok: false, simulated: failure.simulated, entities: [], error: failure.error };
  }
  const raw = Array.isArray(rec.entities) ? (rec.entities as UnknownRecord[]) : [];
  const entities: ScannedSyncEntity[] = raw.map((e) => ({
    handle: String(e.handle ?? ''),
    layer: String(e.layer ?? ''),
    type: String(e.type ?? ''),
    uuid: String(e.uuid ?? ''),
    zoneCode: String(e.zoneCode ?? ''),
    hash: String(e.hash ?? ''),
    closed: e.closed === true,
    vertexCount: typeof e.vertexCount === 'number' ? e.vertexCount : 0,
    colorIndex: typeof e.colorIndex === 'number' ? e.colorIndex : 256,
    entityKind: e.entityKind === 'OPENING' ? 'OPENING' : e.entityKind === 'ZONE' ? 'ZONE' : undefined,
  }));
  return { ok: true, entities };
}

/** Applique les opérations du plan en une transaction AutoCAD atomique. */
export async function applySyncOps(
  operations: Array<Record<string, unknown>>,
  options: SyncOpsCallOptions = {},
): Promise<SyncOpsApplyResult> {
  const callBridge = options.callBridge ?? callBridgeProxy;
  const res = await callBridge(
    'POST',
    '/api/v1/syncops/apply',
    { simulation: false, operations },
    options.port,
    SYNCOPS_APPLY_TIMEOUT_MS,
  );
  const rec = asRecord(res.data);
  if (!res.ok || rec?.ok !== true || isSimulatedBridgeData(res.data)) {
    const failure = bridgeFailure(res, 'Publication SyncOps refusée par le Bridge');
    return { ok: false, simulated: failure.simulated, journal: [], error: failure.error };
  }
  return {
    ok: true,
    applied: rec.applied === true,
    journal: Array.isArray(rec.journal) ? (rec.journal as SyncJournalEntry[]) : [],
  };
}

/** Annule une publication à partir du journal retourné par apply. */
export async function rollbackSyncOps(
  journal: SyncJournalEntry[],
  options: SyncOpsCallOptions = {},
): Promise<SyncOpsRollbackResult> {
  const callBridge = options.callBridge ?? callBridgeProxy;
  const res = await callBridge(
    'POST',
    '/api/v1/syncops/rollback',
    { simulation: false, journal },
    options.port,
    SYNCOPS_ROLLBACK_TIMEOUT_MS,
  );
  const rec = asRecord(res.data);
  if (!res.ok || rec?.ok !== true || isSimulatedBridgeData(res.data)) {
    const failure = bridgeFailure(res, 'Rollback SyncOps refusé par le Bridge');
    return { ok: false, simulated: failure.simulated, results: [], error: failure.error };
  }
  const raw = Array.isArray(rec.results) ? (rec.results as UnknownRecord[]) : [];
  return {
    ok: true,
    results: raw.map((r) => ({
      action: String(r.action ?? ''),
      uuid: String(r.uuid ?? ''),
      ok: r.ok === true,
      note: typeof r.note === 'string' ? r.note : undefined,
    })),
  };
}

/** Raccourci : opérations Bridge directement depuis un plan calculé. */
export function planToOperations(items: SyncPlanItem[]): Array<Record<string, unknown>> {
  return syncPlanOperations({ items, counts: { create: 0, update: 0, retire: 0, skip: 0 } });
}
