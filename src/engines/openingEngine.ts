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
  EntityGeometry,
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
  geometryUnitToMeters,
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

export interface CadBlockDoorInfo {
  blockName: string;
  isDoor: boolean;
  kind: OpeningKind;
  widthMeters: number | null;
  widthSource: 'BLOCK_NAME_DIMENSIONS' | 'GEOMETRY_BBOX' | null;
  isDouble: boolean;
  confidence: number;
  tokens: string[];
}

const CAD_BLOCK_SNAP_TOL_M = 2.0;

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Splits a CAD block name into lowercase tokens (camelCase + separators aware). */
export function tokenizeBlockName(name: string): string[] {
  const spaced = stripAccents(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return spaced.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function parseNameDimensionsM(name: string): number | null {
  const m = /(\d{2,5}(?:[.,]\d+)?)\s*(?:x|by|\u00d7)\s*(\d{2,5}(?:[.,]\d+)?)/i.exec(name);
  if (!m) return null;
  const w = Number.parseFloat(m[1].replace(',', '.'));
  const h = Number.parseFloat(m[2].replace(',', '.'));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  // Pick the unit (mm / cm / inch / m) that makes a plausible door size.
  for (const scale of [0.001, 0.01, 0.0254, 1]) {
    const wm = w * scale;
    const hm = h * scale;
    if (hm >= 1.7 && hm <= 2.8 && wm >= 0.35 && wm <= 3.5) {
      return hm >= wm * 1.5 ? wm : Math.max(wm, hm);
    }
  }
  const scale = w >= 100 ? 0.001 : w >= 30 ? 0.01 : 1;
  const wm = w * scale;
  const hm = h * scale;
  const width = hm >= wm * 1.5 ? wm : Math.max(wm, hm);
  return width >= 0.3 && width <= 6 ? width : null;
}

/**
 * Classifies a CAD block name as a door candidate.
 * Recognizes door/porte (EN/FR + common variants), camelCase compounds like
 * DoorDoubleFlushPanel, double leaves, and dimensions embedded in the name
 * (e.g. "2400x2400" mm, "90x210" cm) with automatic unit detection.
 */
export function classifyDoorBlockName(name: string): CadBlockDoorInfo {
  const tokens = tokenizeBlockName(name);
  const compact = tokens.join('');
  const has = (t: string) => tokens.includes(t);
  const hasDoorToken =
    tokens.some((t) => t === 'door' || t === 'doors' || t === 'porte' || t === 'portes' || t.startsWith('door') || t.startsWith('porte')) ||
    has('tuer') || has('puerta') || has('porta');
  const substringHit = (compact.includes('door') || compact.includes('porte')) && !has('outdoor') && !has('outdoors');
  // An airlock/sas block IS an opening even without the word "door".
  const isAirlockBlock = has('sas') || has('airlock') || compact.includes('airlock');
  const isDoor = hasDoorToken || substringHit || isAirlockBlock;

  let kind: OpeningKind = 'DOOR';
  if (has('sas') || has('airlock') || compact.includes('airlock')) kind = 'AIRLOCK_SAS';
  else if (has('baggage') || has('bagages') || has('bhs')) kind = 'BAGGAGE_PASS';
  else if (has('vehicle') || has('vehicule') || has('vehicular') || has('forklift') || has('garage') || has('shutter')) kind = 'VEHICLE_GATE';

  const widthFromName = parseNameDimensionsM(name);
  const isDouble = has('double') || has('pair') || has('twin') || (widthFromName !== null && widthFromName >= 1.8);
  let confidence = 0;
  if (isDoor) {
    confidence = (hasDoorToken ? 0.82 : 0.7) + (widthFromName !== null ? 0.08 : 0) + (isDouble ? 0.02 : 0);
    confidence = Math.min(0.95, confidence);
  }
  return {
    blockName: name,
    isDoor,
    kind,
    widthMeters: widthFromName,
    widthSource: widthFromName !== null ? 'BLOCK_NAME_DIMENSIONS' : null,
    isDouble,
    confidence,
    tokens,
  };
}

/**
 * Door information for a CAD geometry (BlockReference or named block):
 * name classification first, then bbox size fallback (swing symbols are
 * typically square with side = leaf width; capped to plausible door sizes).
 */
export function cadBlockDoorInfo(geom: EntityGeometry): CadBlockDoorInfo | null {
  const name = geom.blockName ?? geom.attributes?.BLOCK_NAME ?? geom.attributes?.NAME ?? geom.textValue ?? '';
  if (!name) return null;
  let info = classifyDoorBlockName(name);
  if (info.isDoor && info.widthMeters === null) {
    const factor = geometryUnitToMeters(geom);
    const w = Math.abs(geom.bbox.maxX - geom.bbox.minX) * factor;
    const h = Math.abs(geom.bbox.maxY - geom.bbox.minY) * factor;
    const maxDim = Math.max(w, h);
    if (maxDim >= 0.4 && maxDim <= 6) {
      info = {
        ...info,
        widthMeters: maxDim,
        widthSource: 'GEOMETRY_BBOX',
        confidence: Math.max(0.55, info.confidence - 0.08),
      };
    }
  }
  return info;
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

  // 4. CAD door blocks (INSERT with names like "BHY-Door-Double…2400x2400…"
  //    or "PORTE-90x210") snapped to the nearest shared boundary.
  for (const geom of project.geometries) {
    if (geom.entityType !== 'BlockReference' && !geom.blockName && !geom.attributes?.BLOCK_NAME) continue;
    const info = cadBlockDoorInfo(geom);
    if (!info || !info.isDoor) continue;
    const factor = geometryUnitToMeters(geom);
    const rawPos: Point2D = { x: geom.centroid.x * factor, y: geom.centroid.y * factor };
    let best: { boundary: (typeof report.sharedBoundaries)[number]; seg: [Point2D, Point2D]; point: Point2D; dist: number } | null = null;
    for (const boundary of report.sharedBoundaries) {
      if (boundary.levelId !== geom.levelId || boundary.segments.length === 0) continue;
      for (const seg of boundary.segments) {
        const point = closestPointOnSegment(rawPos, seg[0], seg[1]);
        const dist = pointToSegmentDistanceM(rawPos, seg[0], seg[1]);
        if (!best || dist < best.dist) best = { boundary, seg, point, dist };
      }
    }
    if (!best || best.dist > CAD_BLOCK_SNAP_TOL_M) continue;
    const widthLabel = info.widthMeters !== null ? ` — ${info.widthMeters.toFixed(2)} m` : '';
    const doubleLabel = info.isDouble ? ' (double)' : '';
    raw.push({
      levelId: geom.levelId,
      zoneAId: best.boundary.zoneAId,
      zoneBId: best.boundary.zoneBId,
      kind: info.kind,
      position: best.point,
      angleRad: Math.atan2(best.seg[1].y - best.seg[0].y, best.seg[1].x - best.seg[0].x),
      widthMeters:
        info.widthMeters !== null
          ? {
              value: info.widthMeters,
              unit: 'm',
              dataSource: 'ESTIMATED',
              isEstimate: true,
              assumptions: [
                info.widthSource === 'BLOCK_NAME_DIMENSIONS'
                  ? `Dimension lue dans le nom du bloc CAD « ${info.blockName} ».`
                  : `Taille déduite de l’emprise du bloc CAD « ${info.blockName} ».`,
              ],
            }
          : unknownWidth(),
      direction: 'BIDIRECTIONAL',
      state: info.kind === 'SECURITY_CHECKPOINT' || info.kind === 'AIRLOCK_SAS' ? 'CONTROLLED' : 'UNKNOWN',
      source: 'CAD_BLOCK',
      confidence: Math.max(0.5, best.dist > 1 ? info.confidence - 0.1 : info.confidence),
      evidenceFr: `Bloc CAD « ${info.blockName} »${doubleLabel}${widthLabel}, accroché à la frontière à ${best.dist.toFixed(2)} m`,
      evidenceEn: `CAD block "${info.blockName}"${doubleLabel}${widthLabel}, snapped to the boundary at ${best.dist.toFixed(2)} m`,
      evidenceRefIds: [geom.id],
      priority: 4,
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

// ---------------------------------------------------------------------------
// Manual creation (click on a shared boundary in the plan)
// ---------------------------------------------------------------------------

export interface ManualOpeningInput {
  levelId: string;
  zoneAId: string;
  zoneBId: string | null;
  position: Point2D;
  angleRad?: number;
  kind?: OpeningKind;
  name?: string;
  widthMeters?: number | null;
  direction?: Opening['direction'];
  state?: Opening['state'];
  requiredBadgeTier?: Opening['requiredBadgeTier'];
}

export interface OpeningKindMeta {
  id: OpeningKind;
  labelFr: string;
  labelEn: string;
  shortFr: string;
  shortEn: string;
  colorHex: string;
  defaultWidthM: number;
  presetsM: number[];
  defaultState: Opening['state'];
  descFr: string;
  descEn: string;
}

export const OPENING_KIND_META: Record<OpeningKind, OpeningKindMeta> = {
  DOOR: {
    id: 'DOOR',
    labelFr: 'Porte',
    labelEn: 'Door',
    shortFr: 'Porte',
    shortEn: 'Door',
    colorHex: '#0F766E',
    defaultWidthM: 1.2,
    presetsM: [0.9, 1.2, 1.8, 2.4],
    defaultState: 'OPEN',
    descFr: 'Simple ou double vantail (PMR ≥ 0,90 m)',
    descEn: 'Single or double leaf (PMR ≥ 0.90 m)',
  },
  AIRLOCK_SAS: {
    id: 'AIRLOCK_SAS',
    labelFr: 'Sas / Airlock',
    labelEn: 'Airlock / Sas',
    shortFr: 'Sas',
    shortEn: 'Sas',
    colorHex: '#DC2626',
    defaultWidthM: 2.0,
    presetsM: [1.4, 1.8, 2.4, 3.0],
    defaultState: 'CONTROLLED',
    descFr: 'Sas d’étanchéité ou transition sûreté',
    descEn: 'Pressure airlock or security transition',
  },
  SECURITY_CHECKPOINT: {
    id: 'SECURITY_CHECKPOINT',
    labelFr: 'Contrôle sûreté (PIF)',
    labelEn: 'Security checkpoint',
    shortFr: 'PIF',
    shortEn: 'PIF',
    colorHex: '#B91C1C',
    defaultWidthM: 1.8,
    presetsM: [1.2, 1.8, 2.4, 3.6],
    defaultState: 'CONTROLLED',
    descFr: 'Ligne de filtrage passagers / personnel',
    descEn: 'Passenger / staff screening lane',
  },
  BAGGAGE_PASS: {
    id: 'BAGGAGE_PASS',
    labelFr: 'Passe-bagages (BHS)',
    labelEn: 'Baggage pass (BHS)',
    shortFr: 'BHS',
    shortEn: 'BHS',
    colorHex: '#0891B2',
    defaultWidthM: 1.4,
    presetsM: [1.0, 1.4, 2.0, 2.8],
    defaultState: 'CONTROLLED',
    descFr: 'Baie convoyeur, trappe ou rideau coupe-feu BHS',
    descEn: 'Conveyor bay, chute or fire shutter',
  },
  VEHICLE_GATE: {
    id: 'VEHICLE_GATE',
    labelFr: 'Portail véhicule',
    labelEn: 'Vehicle gate',
    shortFr: 'Portail',
    shortEn: 'Gate',
    colorHex: '#EA580C',
    defaultWidthM: 4.0,
    presetsM: [3.0, 4.0, 5.0, 6.0],
    defaultState: 'CONTROLLED',
    descFr: 'Accès engins de piste, livraison ou pompiers',
    descEn: 'GSE, delivery or fire truck bay',
  },
  PASSAGE: {
    id: 'PASSAGE',
    labelFr: 'Passage libre / Baie',
    labelEn: 'Open passage / Bay',
    shortFr: 'Baie',
    shortEn: 'Bay',
    colorHex: '#0284C7',
    defaultWidthM: 2.4,
    presetsM: [1.2, 1.8, 2.4, 3.6, 4.8],
    defaultState: 'OPEN',
    descFr: 'Trémie ouverte, circulation continue sans porte',
    descEn: 'Open corridor bay, doorless flow link',
  },
  UNKNOWN: {
    id: 'UNKNOWN',
    labelFr: 'Non qualifié',
    labelEn: 'Unqualified',
    shortFr: 'N/Q',
    shortEn: 'N/Q',
    colorHex: '#64748B',
    defaultWidthM: 1.2,
    presetsM: [0.9, 1.2, 1.8],
    defaultState: 'UNKNOWN',
    descFr: 'À qualifier (type & largeur)',
    descEn: 'To be qualified (kind & width)',
  },
};

export const OPENING_KIND_ORDER: OpeningKind[] = [
  'DOOR',
  'PASSAGE',
  'AIRLOCK_SAS',
  'SECURITY_CHECKPOINT',
  'BAGGAGE_PASS',
  'VEHICLE_GATE',
  'UNKNOWN',
];

export const PMR_MIN_CLEAR_WIDTH_M = 0.9;
export const OPENING_MIN_WIDTH_M = 0.4;
export const OPENING_MAX_WIDTH_M = 20.0;

export interface OpeningStats {
  total: number;
  pmrCompliant: number;
  pmrNonCompliant: number;
  widthUnknown: number;
  controlled: number;
  byKind: Record<OpeningKind, number>;
}

/** Summarizes opening counts and PMR/security readiness for a level (or whole project when levelId is omitted). */
export function computeOpeningStats(openings: Opening[], levelId?: string): OpeningStats {
  const list = levelId ? openings.filter((o) => o.levelId === levelId) : openings;
  const byKind: Record<OpeningKind, number> = {
    DOOR: 0,
    AIRLOCK_SAS: 0,
    SECURITY_CHECKPOINT: 0,
    BAGGAGE_PASS: 0,
    VEHICLE_GATE: 0,
    PASSAGE: 0,
    UNKNOWN: 0,
  };
  let pmrCompliant = 0;
  let pmrNonCompliant = 0;
  let widthUnknown = 0;
  let controlled = 0;
  for (const op of list) {
    byKind[op.kind] = (byKind[op.kind] ?? 0) + 1;
    const w = op.widthMeters?.value;
    if (w === null || w === undefined || !Number.isFinite(w)) widthUnknown += 1;
    else if (w >= PMR_MIN_CLEAR_WIDTH_M) pmrCompliant += 1;
    else pmrNonCompliant += 1;
    if (openingIsControlled(op)) controlled += 1;
  }
  return { total: list.length, pmrCompliant, pmrNonCompliant, widthUnknown, controlled, byKind };
}

function nextOpeningCode(project: AirportProject): string {
  let maxCode = 0;
  for (const op of project.openings ?? []) {
    const m = /^OP-(\d+)$/.exec(op.code);
    if (m) maxCode = Math.max(maxCode, Number.parseInt(m[1], 10));
  }
  return `OP-${String(maxCode + 1).padStart(2, '0')}`;
}

/** Existing stored opening near a manual placement (< radiusM, same zone pair). */
export function findStoredOpeningNear(project: AirportProject, input: ManualOpeningInput, radiusM = 1.0): Opening | undefined {
  return (project.openings ?? []).find(
    (op) =>
      pairKey(op.zoneAId, op.zoneBId) === pairKey(input.zoneAId, input.zoneBId) &&
      Math.hypot(op.position.x - input.position.x, op.position.y - input.position.y) < radiusM
  );
}

/** Builds a persisted manual opening (code OP-NN, deterministic-safe id, explicit or unknown width). */
export function createManualOpening(project: AirportProject, input: ManualOpeningInput): Opening {
  const code = nextOpeningCode(project);
  const zoneCodeById = new Map(project.zones.map((z) => [z.id, z.code]));
  const kind = input.kind ?? 'PASSAGE';
  const meta = OPENING_KIND_META[kind];
  const baseSeed = `manual:${pairKey(input.zoneAId, input.zoneBId)}:${input.position.x.toFixed(2)},${input.position.y.toFixed(2)}`;
  const existingIds = new Set((project.openings ?? []).map((o) => o.id));
  let id = `opening-${makeDeterministicUuid(baseSeed).slice(0, 12)}`;
  let suffix = 1;
  while (existingIds.has(id)) {
    id = `opening-${makeDeterministicUuid(`${baseSeed}:${suffix}`).slice(0, 12)}`;
    suffix += 1;
  }
  const hasExplicitWidth = input.widthMeters !== undefined && input.widthMeters !== null && Number.isFinite(input.widthMeters);
  const widthMeters: MeasuredValue<number> = hasExplicitWidth
    ? {
        value: clampOpeningWidth(input.widthMeters as number),
        unit: 'm',
        dataSource: 'USER_INPUT',
        isEstimate: false,
      }
    : unknownWidth();
  const now = new Date().toISOString();
  const defaultName = `${code} · ${zoneCodeById.get(input.zoneAId) ?? input.zoneAId} ↔ ${input.zoneBId ? (zoneCodeById.get(input.zoneBId) ?? input.zoneBId) : 'EXT'}`;
  return {
    id,
    code,
    name: input.name?.trim() || defaultName,
    levelId: input.levelId,
    zoneAId: input.zoneAId,
    zoneBId: input.zoneBId,
    kind,
    position: input.position,
    angleRad: input.angleRad,
    widthMeters,
    direction: input.direction ?? 'BIDIRECTIONAL',
    state: input.state ?? meta.defaultState,
    requiredBadgeTier: input.requiredBadgeTier,
    source: 'MANUAL',
    confidence: 1,
    evidenceFr: input.zoneBId
      ? 'Baie / ouverture posée manuellement sur la frontière partagée.'
      : 'Baie / ouverture posée manuellement sur le contour extérieur (façade).',
    evidenceEn: input.zoneBId
      ? 'Opening placed manually on the shared boundary.'
      : 'Opening placed manually on the exterior zone contour (facade).',
    createdAt: now,
    updatedAt: now,
  };
}

/** Clamps and rounds an opening clear width (0.05 m step, 0.40 m – 20.0 m). */
export function clampOpeningWidth(widthM: number): number {
  const safe = Number.isFinite(widthM) ? widthM : 1.2;
  const clamped = Math.min(OPENING_MAX_WIDTH_M, Math.max(OPENING_MIN_WIDTH_M, safe));
  return Math.round(clamped * 20) / 20;
}

/** Returns a widthMeters MeasuredValue updated to the requested clear width (clamped to 0.40–20 m). */
export function resizeOpeningWidth(opening: Opening, nextWidthM: number): MeasuredValue<number> {
  return {
    ...(opening.widthMeters ?? { unit: 'm', dataSource: 'USER_INPUT', isEstimate: false }),
    value: clampOpeningWidth(nextWidthM),
    unit: 'm',
    dataSource: 'USER_INPUT',
    isEstimate: false,
  };
}

/**
 * Collects boundary segments for a zone pair (zoneA ↔ zoneB shared wall,
 * or zoneA's outer contour segments when zoneB is null).
 */
function getOpeningBoundarySegments(
  zoneAId: string,
  zoneBId: string | null,
  levelId: string,
  project: AirportProject,
  topoReport?: TopoCoverageReport
): Array<[Point2D, Point2D]> {
  if (zoneBId && topoReport) {
    const pair = pairKey(zoneAId, zoneBId);
    const match = topoReport.sharedBoundaries.find(
      (b) => b.levelId === levelId && pairKey(b.zoneAId, b.zoneBId) === pair
    );
    if (match && match.segments.length > 0) return match.segments;
  }

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  const zoneA = project.zones.find((z) => z.id === zoneAId);
  const ringsA = zoneA ? buildZoneRings(zoneA, geomById, factorByDrawing) : [];
  if (zoneBId) {
    const zoneB = project.zones.find((z) => z.id === zoneBId);
    const ringsB = zoneB ? buildZoneRings(zoneB, geomById, factorByDrawing) : [];
    const shared = ringsSharedBoundary(ringsA, ringsB).segments;
    if (shared.length > 0) return shared;
  }
  const segs: Array<[Point2D, Point2D]> = [];
  for (const ring of ringsA) {
    for (let i = 0; i < ring.points.length; i++) {
      const p1 = ring.points[i];
      const p2 = ring.points[(i + 1) % ring.points.length];
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) > 1e-6) segs.push([p1, p2]);
    }
  }
  return segs;
}

/** Finds the best default anchor point (midpoint of the longest shared wall or exterior facade edge) for form-based creation. */
export function findNearestOpeningAnchor(
  zoneAId: string,
  zoneBId: string | null,
  levelId: string,
  project: AirportProject,
  topoReport?: TopoCoverageReport
): { position: Point2D; angleRad: number; onSharedBoundary: boolean } | null {
  let onSharedBoundary = false;
  let segments: Array<[Point2D, Point2D]> = [];
  if (zoneBId) {
    if (topoReport) {
      const pair = pairKey(zoneAId, zoneBId);
      const match = topoReport.sharedBoundaries.find(
        (b) => b.levelId === levelId && pairKey(b.zoneAId, b.zoneBId) === pair
      );
      if (match && match.segments.length > 0) {
        segments = match.segments;
        onSharedBoundary = true;
      }
    }
    if (segments.length === 0) {
      const geomById = new Map(project.geometries.map((g) => [g.id, g]));
      const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
      const zoneA = project.zones.find((z) => z.id === zoneAId);
      const zoneB = project.zones.find((z) => z.id === zoneBId);
      const ringsA = zoneA ? buildZoneRings(zoneA, geomById, factorByDrawing) : [];
      const ringsB = zoneB ? buildZoneRings(zoneB, geomById, factorByDrawing) : [];
      const shared = ringsSharedBoundary(ringsA, ringsB).segments;
      if (shared.length > 0) {
        segments = shared;
        onSharedBoundary = true;
      }
    }
  }
  if (segments.length === 0) {
    segments = getOpeningBoundarySegments(zoneAId, null, levelId, project, topoReport);
  }
  if (segments.length === 0) return null;

  // Pick longest segment for clean architectural centering.
  let best = segments[0];
  let bestLen = Math.hypot(best[1].x - best[0].x, best[1].y - best[0].y);
  for (let i = 1; i < segments.length; i++) {
    const s = segments[i];
    const len = Math.hypot(s[1].x - s[0].x, s[1].y - s[0].y);
    if (len > bestLen) {
      best = s;
      bestLen = len;
    }
  }
  return {
    position: {
      x: Number(((best[0].x + best[1].x) / 2).toFixed(3)),
      y: Number(((best[0].y + best[1].y) / 2).toFixed(3)),
    },
    angleRad: Number(Math.atan2(best[1].y - best[0].y, best[1].x - best[0].x).toFixed(4)),
    onSharedBoundary,
  };
}

export interface SnappedOpeningCandidate {
  levelId: string;
  zoneAId: string;
  zoneBId: string | null;
  position: Point2D;
  angleRad: number;
  distanceM: number;
  isSharedBoundary: boolean;
}

/**
 * Snaps an arbitrary cursor position on the active level to the nearest
 * shared boundary (preferred within tolerance) OR any zone exterior contour.
 * Guarantees manual opening placement works even when no AutoCAD door blocks
 * or shared interior boundaries exist.
 */
export function snapOpeningToAnyBoundaryOrContour(
  targetWcs: Point2D,
  levelId: string,
  project: AirportProject,
  topoReport?: TopoCoverageReport,
  maxDistM = 4.0
): SnappedOpeningCandidate | null {
  const report = topoReport ?? analyzeTopoCoverage(project, { levelId });
  let bestShared: SnappedOpeningCandidate | null = null;
  for (const b of report.sharedBoundaries) {
    if (b.levelId !== levelId) continue;
    for (const [s1, s2] of b.segments) {
      const pt = closestPointOnSegment(targetWcs, s1, s2);
      const dist = Math.hypot(targetWcs.x - pt.x, targetWcs.y - pt.y);
      if (dist <= maxDistM && (!bestShared || dist < bestShared.distanceM)) {
        bestShared = {
          levelId,
          zoneAId: b.zoneAId,
          zoneBId: b.zoneBId,
          position: { x: Number(pt.x.toFixed(3)), y: Number(pt.y.toFixed(3)) },
          angleRad: Number(Math.atan2(s2.y - s1.y, s2.x - s1.x).toFixed(4)),
          distanceM: dist,
          isSharedBoundary: true,
        };
      }
    }
  }
  if (bestShared && bestShared.distanceM <= Math.min(maxDistM, 1.5)) return bestShared;

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  let bestContour: SnappedOpeningCandidate | null = null;
  for (const z of project.zones) {
    if (z.levelId !== levelId) continue;
    const rings = buildZoneRings(z, geomById, factorByDrawing);
    for (const ring of rings) {
      for (let i = 0; i < ring.points.length; i++) {
        const s1 = ring.points[i];
        const s2 = ring.points[(i + 1) % ring.points.length];
        if (Math.hypot(s2.x - s1.x, s2.y - s1.y) < 1e-6) continue;
        const pt = closestPointOnSegment(targetWcs, s1, s2);
        const dist = Math.hypot(targetWcs.x - pt.x, targetWcs.y - pt.y);
        if (dist <= maxDistM && (!bestContour || dist < bestContour.distanceM)) {
          bestContour = {
            levelId,
            zoneAId: z.id,
            zoneBId: null,
            position: { x: Number(pt.x.toFixed(3)), y: Number(pt.y.toFixed(3)) },
            angleRad: Number(Math.atan2(s2.y - s1.y, s2.x - s1.x).toFixed(4)),
            distanceM: dist,
            isSharedBoundary: false,
          };
        }
      }
    }
  }
  if (bestShared && (!bestContour || bestShared.distanceM <= bestContour.distanceM + 0.25)) {
    return bestShared;
  }
  return bestContour ?? bestShared;
}

/**
 * Slides an opening by deltaM along its wall tangent and re-projects it
 * cleanly onto its shared boundary (or zone exterior contour).
 */
export function nudgeOpeningAlongBoundary(
  opening: Pick<Opening, 'zoneAId' | 'zoneBId' | 'levelId' | 'position' | 'angleRad'>,
  deltaM: number,
  project: AirportProject,
  topoReport?: TopoCoverageReport
): { position: Point2D; angleRad: number } {
  const angle = opening.angleRad ?? 0;
  const shifted: Point2D = {
    x: opening.position.x + Math.cos(angle) * deltaM,
    y: opening.position.y + Math.sin(angle) * deltaM,
  };
  const snapped = snapOpeningToSharedBoundary(opening, shifted, project, topoReport);
  return {
    position: { x: Number(snapped.position.x.toFixed(3)), y: Number(snapped.position.y.toFixed(3)) },
    angleRad: Number(snapped.angleRad.toFixed(4)),
  };
}

/** Builds a duplicated opening slightly offset along the same wall with the next OP-NN code. */
export function duplicateOpeningOffset(
  opening: Opening,
  project: AirportProject,
  topoReport?: TopoCoverageReport
): Opening {
  const offsetDist = Math.max(1.6, (opening.widthMeters?.value ?? 1.2) + 0.6);
  const moved = nudgeOpeningAlongBoundary(opening, offsetDist, project, topoReport);
  const displaced = Math.hypot(moved.position.x - opening.position.x, moved.position.y - opening.position.y);
  const finalPose = displaced > 0.25 ? moved : nudgeOpeningAlongBoundary(opening, -offsetDist, project, topoReport);
  const created = createManualOpening(project, {
    levelId: opening.levelId,
    zoneAId: opening.zoneAId,
    zoneBId: opening.zoneBId,
    position: finalPose.position,
    angleRad: finalPose.angleRad,
    kind: opening.kind,
    name: `${opening.name} (copie)`,
    widthMeters: opening.widthMeters?.value ?? null,
    direction: opening.direction,
    state: opening.state,
    requiredBadgeTier: opening.requiredBadgeTier,
  });
  return created;
}

/**
 * Projects a dragged position onto the closest point of the opening's shared
 * boundary between zoneA and zoneB (or zoneA's outline when zoneB is null).
 */
export function snapOpeningToSharedBoundary(
  opening: Pick<Opening, 'zoneAId' | 'zoneBId' | 'levelId' | 'position' | 'angleRad'>,
  targetWcs: Point2D,
  project: AirportProject,
  topoReport?: TopoCoverageReport
): { position: Point2D; angleRad: number; distanceM: number } {
  const segments = getOpeningBoundarySegments(
    opening.zoneAId,
    opening.zoneBId,
    opening.levelId,
    project,
    topoReport
  );

  let best: { position: Point2D; angleRad: number; distanceM: number } | null = null;
  for (const [s1, s2] of segments) {
    const pt = closestPointOnSegment(targetWcs, s1, s2);
    const dist = Math.hypot(targetWcs.x - pt.x, targetWcs.y - pt.y);
    if (!best || dist < best.distanceM) {
      best = {
        position: pt,
        angleRad: Math.atan2(s2.y - s1.y, s2.x - s1.x),
        distanceM: dist,
      };
    }
  }

  return best ?? { position: opening.position, angleRad: opening.angleRad ?? 0, distanceM: 0 };
}

