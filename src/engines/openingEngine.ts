/**
 * Opening Engine (TopoTwin) — Doors, airlocks and passages between zones.
 *
 * Detection is evidence-based, never invented from shared walls alone:
 *   1. circulation segments crossing a shared boundary from zone A to zone B;
 *   2. drawn flow lines crossing the same boundary;
 *   3. CHECKPOINT / GATE / DOOR / VEHICLE_ACCESS nodes sitting on the boundary.
 * Candidates are deduplicated within 1 m on the same zone pair (checkpoint
 * evidence upgrades a plain crossing to a SECURITY_CHECKPOINT). Registration
 * turns candidates into persisted `Opening` records with stable ids/codes;
 * widths stay epistemic (null when undeclared).
 * Pure TypeScript — zero UI dependencies.
 */
import type {
  AirportProject,
  MeasuredValue,
  Opening,
  OpeningKind,
  Point2D,
} from '../schema/types';
import { getSegmentPolyline } from './circulationEngine';
import { makeDeterministicUuid } from './geometryEngine';
import {
  analyzeTopoCoverage,
  buildZoneRings,
  closestPointOnSegment,
  pointInsideRings,
  pointToSegmentDistanceM,
  ringsOutlineDistanceM,
  ringsSharedBoundary,
  segmentIntersectionPoint,
  type TopoCoverageReport,
  type TopoRing,
} from './topoTwinEngine';

export interface OpeningCandidate {
  levelId: string;
  zoneAId: string;
  zoneBId: string | null;
  kind: OpeningKind;
  position: Point2D;
  angleRad?: number;
  widthMeters: MeasuredValue<number>;
  direction: Opening['direction'];
  state: Opening['state'];
  source: Opening['source'];
  confidence: number;
  evidenceFr: string;
  evidenceEn: string;
  evidenceRefIds: string[];
}

const DEDUPE_RADIUS_M = 1.0;
const CHECKPOINT_NODE_TOL_M = 1.0;

function pairKey(a: string, b: string | null): string {
  return [a, b ?? ''].sort().join('|');
}

function unknownWidth(): MeasuredValue<number> {
  return { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false, assumptions: ['Largeur non déclarée — jamais déduite de la seule frontière partagée.'] };
}

function isVehicleSegment(allowedModes: string[]): boolean {
  return allowedModes.some((m) => m === 'VEHICLE' || m === 'SERVICE_VEHICLE' || m === 'AIRSIDE_VEHICLE');
}

interface RawCandidate extends OpeningCandidate {
  priority: number;
}

/**
 * Detects opening candidates for every project level (or one level when a
 * TopoCoverageReport for that level is supplied by the caller).
 */
export function detectOpenings(project: AirportProject, topoReport?: TopoCoverageReport): OpeningCandidate[] {
  const report = topoReport ?? analyzeTopoCoverage(project);
  if (report.sharedBoundaries.length === 0) return [];

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  const ringsByZone = new Map<string, TopoRing[]>();
  const ringsOf = (zoneId: string): TopoRing[] => {
    let rings = ringsByZone.get(zoneId);
    if (!rings) {
      const zone = project.zones.find((z) => z.id === zoneId);
      rings = zone ? buildZoneRings(zone, geomById, factorByDrawing) : [];
      ringsByZone.set(zoneId, rings);
    }
    return rings;
  };
  const zoneAt = (pt: Point2D, zoneIdA: string, zoneIdB: string): string | null => {
    if (pointInsideRings(pt, ringsOf(zoneIdA))) return zoneIdA;
    if (pointInsideRings(pt, ringsOf(zoneIdB))) return zoneIdB;
    return null;
  };

  const raw: RawCandidate[] = [];
  const nodesById = new Map(project.nodes.map((n) => [n.id, n]));

  const collectCrossings = (input: {
    points: Point2D[];
    levelId: string;
    source: OpeningCandidate['source'];
    confidence: number;
    priority: number;
    refId: string;
    refCode: string;
    kindFor: (allowedModes: string[]) => OpeningKind;
    allowedModes?: string[];
    widthMeters: MeasuredValue<number>;
    evidenceFr: string;
    evidenceEn: string;
  }) => {
    const pts = input.points;
    if (pts.length < 2) return;
    const boundaries = report.sharedBoundaries.filter((s) => s.levelId === input.levelId && s.segments.length > 0);
    if (boundaries.length === 0) return;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len <= 1e-9) continue;
      const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      const eps = Math.min(0.3, len * 0.25);
      for (const boundary of boundaries) {
        for (const [s1, s2] of boundary.segments) {
          const hit = segmentIntersectionPoint(a, b, s1, s2);
          if (!hit) continue;
          const beforePt = { x: hit.x - dir.x * eps, y: hit.y - dir.y * eps };
          const afterPt = { x: hit.x + dir.x * eps, y: hit.y + dir.y * eps };
          const before = zoneAt(beforePt, boundary.zoneAId, boundary.zoneBId);
          const after = zoneAt(afterPt, boundary.zoneAId, boundary.zoneBId);
          if (!before || !after || before === after) continue;
          raw.push({
            levelId: input.levelId,
            zoneAId: boundary.zoneAId,
            zoneBId: boundary.zoneBId,
            kind: input.kindFor(input.allowedModes ?? []),
            position: hit,
            angleRad: Math.atan2(s2.y - s1.y, s2.x - s1.x),
            widthMeters: input.widthMeters,
            direction: 'BIDIRECTIONAL',
            state: 'UNKNOWN',
            source: input.source,
            confidence: input.confidence,
            evidenceFr: input.evidenceFr,
            evidenceEn: input.evidenceEn,
            evidenceRefIds: [input.refId],
            priority: input.priority,
          });
        }
      }
    }
  };

  // 1. Circulation segments crossing a shared boundary.
  for (const seg of project.segments) {
    if (!seg.active || seg.isVerticalTransition) continue;
    const pts = getSegmentPolyline(seg, nodesById);
    collectCrossings({
      points: pts,
      levelId: seg.levelId,
      source: 'CIRCULATION_CROSSING',
      confidence: 0.7,
      priority: 2,
      refId: seg.id,
      refCode: seg.code,
      kindFor: (modes) => (isVehicleSegment(modes) ? 'VEHICLE_GATE' : 'PASSAGE'),
      allowedModes: seg.allowedModes,
      widthMeters: seg.widthMeters ?? unknownWidth(),
      evidenceFr: `Segment ${seg.code} franchit la frontière commune`,
      evidenceEn: `Segment ${seg.code} crosses the shared boundary`,
    });
  }

  // 2. Drawn flow lines crossing a shared boundary.
  for (const fl of project.drawnFlowLines ?? []) {
    if (!fl.visible) continue;
    collectCrossings({
      points: fl.points,
      levelId: fl.levelId,
      source: 'FLOW_LINE_CROSSING',
      confidence: 0.6,
      priority: 1,
      refId: fl.id,
      refCode: fl.code,
      kindFor: () => (fl.domain === 'GOODS' ? 'BAGGAGE_PASS' : 'PASSAGE'),
      widthMeters: unknownWidth(),
      evidenceFr: `Flux tracé ${fl.code} franchit la frontière commune`,
      evidenceEn: `Drawn flow ${fl.code} crosses the shared boundary`,
    });
  }

  // 3. Checkpoint / gate / door nodes sitting on a shared boundary.
  const doorNodeKinds: Partial<Record<string, { kind: OpeningKind; confidence: number }>> = {
    CHECKPOINT: { kind: 'SECURITY_CHECKPOINT', confidence: 0.9 },
    GATE: { kind: 'PASSAGE', confidence: 0.8 },
    DOOR: { kind: 'DOOR', confidence: 0.8 },
    VEHICLE_ACCESS: { kind: 'VEHICLE_GATE', confidence: 0.85 },
  };
  for (const node of project.nodes) {
    const meta = doorNodeKinds[node.type];
    if (!meta) continue;
    let best: { boundary: (typeof report.sharedBoundaries)[number]; seg: [Point2D, Point2D]; point: Point2D; dist: number } | null = null;
    for (const boundary of report.sharedBoundaries) {
      if (boundary.levelId !== node.levelId || boundary.segments.length === 0) continue;
      for (const seg of boundary.segments) {
        const point = closestPointOnSegment(node.position, seg[0], seg[1]);
        const dist = pointToSegmentDistanceM(node.position, seg[0], seg[1]);
        if (!best || dist < best.dist) best = { boundary, seg, point, dist };
      }
    }
    if (!best || best.dist > CHECKPOINT_NODE_TOL_M) continue;
    raw.push({
      levelId: node.levelId,
      zoneAId: best.boundary.zoneAId,
      zoneBId: best.boundary.zoneBId,
      kind: meta.kind,
      position: best.point,
      angleRad: Math.atan2(best.seg[1].y - best.seg[0].y, best.seg[1].x - best.seg[0].x),
      widthMeters: unknownWidth(),
      direction: 'BIDIRECTIONAL',
      state: meta.kind === 'SECURITY_CHECKPOINT' ? 'CONTROLLED' : 'UNKNOWN',
      source: 'CHECKPOINT_NODE',
      confidence: meta.confidence,
      evidenceFr: `Nœud ${node.type} ${node.code} sur la frontière commune`,
      evidenceEn: `${node.type} node ${node.code} on the shared boundary`,
      evidenceRefIds: [node.id],
      priority: 3,
    });
  }

  // Dedupe within 1 m on the same pair; checkpoint evidence upgrades the kind.
  raw.sort((a, b) => b.confidence - a.confidence || b.priority - a.priority);
  const accepted: RawCandidate[] = [];
  for (const cand of raw) {
    const nearIdx = accepted.findIndex(
      (acc) =>
        pairKey(acc.zoneAId, acc.zoneBId) === pairKey(cand.zoneAId, cand.zoneBId) &&
        Math.hypot(acc.position.x - cand.position.x, acc.position.y - cand.position.y) < DEDUPE_RADIUS_M
    );
    if (nearIdx === -1) {
      accepted.push(cand);
      continue;
    }
    const acc = accepted[nearIdx];
    for (const ref of cand.evidenceRefIds) {
      if (!acc.evidenceRefIds.includes(ref)) acc.evidenceRefIds.push(ref);
    }
    if (cand.kind === 'SECURITY_CHECKPOINT' && acc.kind !== 'SECURITY_CHECKPOINT') {
      acc.kind = 'SECURITY_CHECKPOINT';
      acc.state = 'CONTROLLED';
      acc.source = 'CHECKPOINT_NODE';
      acc.confidence = Math.max(acc.confidence, 0.88);
      acc.position = cand.position;
      acc.angleRad = cand.angleRad ?? acc.angleRad;
      acc.evidenceFr = cand.evidenceFr;
      acc.evidenceEn = cand.evidenceEn;
    }
    if (acc.widthMeters.value === null && cand.widthMeters.value !== null) acc.widthMeters = cand.widthMeters;
  }

  accepted.sort(
    (a, b) =>
      a.levelId.localeCompare(b.levelId) ||
      a.zoneAId.localeCompare(b.zoneAId) ||
      a.position.x - b.position.x ||
      a.position.y - b.position.y
  );
  return accepted.map(({ priority: _priority, ...cand }) => cand);
}

/** True when a stored opening already covers this candidate (<1 m, same pair). */
export function openingCandidateMatchesStored(candidate: OpeningCandidate, openings: Opening[]): boolean {
  return openings.some(
    (op) =>
      pairKey(op.zoneAId, op.zoneBId) === pairKey(candidate.zoneAId, candidate.zoneBId) &&
      Math.hypot(op.position.x - candidate.position.x, op.position.y - candidate.position.y) < DEDUPE_RADIUS_M
  );
}

/** Controlled passage: screening checkpoint / airlock, or a badge requirement beyond public. */
export function openingIsControlled(opening: Pick<Opening, 'kind' | 'requiredBadgeTier'>): boolean {
  return (
    opening.kind === 'SECURITY_CHECKPOINT' ||
    opening.kind === 'AIRLOCK_SAS' ||
    (opening.requiredBadgeTier !== undefined && opening.requiredBadgeTier !== 'LANDSIDE_PUBLIC')
  );
}

/**
 * Turns detected candidates into persisted openings not already covered.
 * Codes OP-NN continue after the highest existing code; ids are deterministic.
 */
export function registerDetectedOpenings(project: AirportProject, candidates: OpeningCandidate[]): Opening[] {
  const existing = project.openings ?? [];
  let maxCode = 0;
  for (const op of existing) {
    const m = /^OP-(\d+)$/.exec(op.code);
    if (m) maxCode = Math.max(maxCode, Number.parseInt(m[1], 10));
  }
  const zoneCodeById = new Map(project.zones.map((z) => [z.id, z.code]));
  const now = new Date().toISOString();
  const created: Opening[] = [];
  for (const cand of candidates) {
    if (openingCandidateMatchesStored(cand, [...existing, ...created])) continue;
    maxCode += 1;
    const code = `OP-${String(maxCode).padStart(2, '0')}`;
    const seed = `${pairKey(cand.zoneAId, cand.zoneBId)}:${cand.position.x.toFixed(2)},${cand.position.y.toFixed(2)}`;
    created.push({
      id: `opening-${makeDeterministicUuid(seed).slice(0, 12)}`,
      code,
      name: `${code} · ${zoneCodeById.get(cand.zoneAId) ?? cand.zoneAId} ↔ ${cand.zoneBId ? (zoneCodeById.get(cand.zoneBId) ?? cand.zoneBId) : 'EXT'}`,
      levelId: cand.levelId,
      zoneAId: cand.zoneAId,
      zoneBId: cand.zoneBId,
      kind: cand.kind,
      position: cand.position,
      angleRad: cand.angleRad,
      widthMeters: cand.widthMeters,
      direction: cand.direction,
      state: cand.state,
      source: cand.source,
      confidence: cand.confidence,
      evidenceFr: cand.evidenceFr,
      evidenceEn: cand.evidenceEn,
      createdAt: now,
      updatedAt: now,
    });
  }
  return created;
}

export interface OpeningPlacement {
  /** Distance to the shared boundary (or to the single zone outline for exterior). */
  distanceM: number;
  onBoundary: boolean;
  sharedLengthM: number;
}

/** Checks an opening really sits on the boundary between its two zones (tol 0.5 m). */
export function evaluateOpeningPlacement(
  opening: Pick<Opening, 'zoneAId' | 'zoneBId' | 'position'>,
  project: AirportProject
): OpeningPlacement {
  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  const zoneA = project.zones.find((z) => z.id === opening.zoneAId);
  const ringsA = zoneA ? buildZoneRings(zoneA, geomById, factorByDrawing) : [];
  if (!opening.zoneBId) {
    const distanceM = ringsOutlineDistanceM(opening.position, ringsA);
    return { distanceM, onBoundary: distanceM <= 0.5, sharedLengthM: 0 };
  }
  const zoneB = project.zones.find((z) => z.id === opening.zoneBId);
  const ringsB = zoneB ? buildZoneRings(zoneB, geomById, factorByDrawing) : [];
  const shared = ringsSharedBoundary(ringsA, ringsB);
  let distanceM: number;
  if (shared.segments.length > 0) {
    distanceM = Math.min(
      ...shared.segments.map(([s1, s2]) => pointToSegmentDistanceM(opening.position, s1, s2))
    );
  } else {
    distanceM = Math.min(ringsOutlineDistanceM(opening.position, ringsA), ringsOutlineDistanceM(opening.position, ringsB));
  }
  return { distanceM, onBoundary: distanceM <= 0.5, sharedLengthM: shared.lengthM };
}
