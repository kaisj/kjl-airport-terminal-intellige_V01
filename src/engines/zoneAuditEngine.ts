/**
 * Zone Audit, Bulk Editing, Auto-Naming & Polygon Split Engine
 *
 * Designed for large airport terminals (50–150 Mo DWG/DXF across 1–2 levels):
 * - Duplicate detection uses level + logarithmic area bucketing + bbox overlap
 *   prefilter before calling exact geometry/hatch-contour comparisons, keeping
 *   runtime near-linear instead of O(N²).
 * - Never mutates original DWG geometries during logical merges/audits;
 *   polygon splits produce clean APP_LOGICAL contours ready for Undo/Redo.
 */
import type {
  AccessRestriction,
  AirportProject,
  CadVertex,
  Category,
  ClassificationRule,
  EntityGeometry,
  Layer,
  Point2D,
  RawGeometry,
  Zone,
} from '../schema/types';
import {
  isDuplicateZoneGeometry,
  isHatchContourSameRoom,
  type DxfTextItem,
} from './dxfParser';
import { pointInRawGeometry, polylineLength } from './geometryEngine';
import {
  analyzeTopoCoverage,
  buildZoneRings,
  closestPointOnSegment,
  pointInsideRings,
} from './topoTwinEngine';
import { getEditableZoneContour } from './zoneEditor';
import { suggestCategoryId } from './zoneIntelligenceEngine';

export interface CadTextRecord {
  handle: string;
  text: string;
  position: Point2D;
  layer: string;
  height?: number;
  levelId?: string;
}

export interface DuplicateZoneGroup {
  key: string;
  keepZoneId: string;
  duplicateZoneIds: string[];
  zoneIds: string[];
  areaMeters2: number;
  reason: 'exact-geometry' | 'hatch-contour';
}

export interface ZoneAuditReport {
  duplicateGroups: DuplicateZoneGroup[];
  duplicateZoneIds: string[];
  microZones: Zone[];
  microZoneIds: string[];
  unclassifiedZones: Zone[];
  unclassifiedZoneIds: string[];
  unnamedZones: Zone[];
  unnamedZoneIds: string[];
  totalZones: number;
  minAreaM2: number;
}

const LOG_AREA_STEP = Math.log(1.06);
const ZONING_LAYER_RE = /zone|zoni|lot|area|surf|room|space|sector|prog/i;
const GENERIC_NAME_RE = /^(zone\b|unc[-_]|z[-_]|sans\s+nom|unnamed|p\d+|lwp)/i;

function getPrimaryGeom(zone: Zone, geomById: Map<string, EntityGeometry>): EntityGeometry | null {
  for (const ref of zone.geometryRefs) {
    const g = geomById.get(ref);
    if (g) return g;
  }
  return null;
}

function bboxesOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  pad = 0.05,
): boolean {
  return (
    a.minX <= b.maxX + pad &&
    a.maxX >= b.minX - pad &&
    a.minY <= b.maxY + pad &&
    a.maxY >= b.minY - pad
  );
}

/**
 * Picks which zone should survive when deduplicating a group.
 * Priority: user-verified > named/classified > zoning layer > hatch metadata > larger area > earlier code.
 */
function scoreKeeperZone(
  zone: Zone,
  geom: EntityGeometry | null,
  layerById: Map<string, Layer>,
): number {
  let score = 0;
  if (zone.verifiedByUser) score += 1000;
  if (zone.identificationSource === 'MANUAL') score += 400;
  if (zone.identificationSource === 'CONTAINED_TEXT' || zone.identificationSource === 'BLOCK_ATTRIBUTE') score += 260;
  if (zone.categoryId && zone.categoryId !== 'cat-unclassified') score += 180;
  if (zone.name && !GENERIC_NAME_RE.test(zone.name.trim())) score += 120;
  if (zone.syncState === 'APP_ONLY') score += 80;
  const layerName = geom ? layerById.get(geom.layerId)?.name ?? '' : '';
  if (ZONING_LAYER_RE.test(layerName)) score += 60;
  if (geom?.attributes?.HATCH_PATTERN) score += 25;
  score += Math.min(20, zone.areaMeters2 * 0.01);
  return score;
}

/**
 * Audits all zones for duplicates (exact geometry or hatch+contour same room),
 * micro-zones (< minAreaM2), unclassified zones, and unnamed/generic zones.
 */
export function auditZones(
  zones: Zone[],
  geometries: EntityGeometry[],
  layers: Layer[] = [],
  options: { minAreaM2?: number; levelId?: string } = {},
): ZoneAuditReport {
  const minAreaM2 = Math.max(0, options.minAreaM2 ?? 2.0);
  const geomById = new Map<string, EntityGeometry>();
  for (const g of geometries) geomById.set(g.id, g);
  const layerById = new Map<string, Layer>();
  for (const l of layers) layerById.set(l.id, l);

  const scoped = options.levelId
    ? zones.filter((z) => z.levelId === options.levelId)
    : zones;

  // Union-Find for transitive duplicate groups
  const parent = new Map<string, string>();
  const pairReason = new Map<string, 'exact-geometry' | 'hatch-contour'>();
  const find = (id: string): string => {
    let cur = id;
    while (parent.get(cur) !== cur) {
      const p = parent.get(cur)!;
      parent.set(cur, parent.get(p)!);
      cur = p;
    }
    return cur;
  };
  const union = (a: string, b: string, reason: 'exact-geometry' | 'hatch-contour') => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    parent.set(rb, ra);
    if (reason === 'hatch-contour' || !pairReason.has(ra)) {
      pairReason.set(ra, reason);
    }
  };

  interface Entry {
    zone: Zone;
    geom: EntityGeometry;
    isHatch: boolean;
    area: number;
  }

  const areaBuckets = new Map<string, Entry[]>();
  const hatchByLevel = new Map<string, Entry[]>();
  const gridByLevel = new Map<string, Map<string, Entry[]>>();
  const CELL = 20; // meters spatial cell for hatch/contour containment lookup

  for (const z of scoped) {
    parent.set(z.id, z.id);
    const geom = getPrimaryGeom(z, geomById);
    if (!geom) continue;
    const area = Math.max(0.001, geom.areaMeters2 || z.areaMeters2 || 0.001);
    const isHatch = Boolean(geom.attributes?.HATCH_PATTERN);
    const entry: Entry = { zone: z, geom, isHatch, area };

    // 1. Logarithmic area bucket for exact geometry duplicates
    const b = Math.floor(Math.log(area) / LOG_AREA_STEP);
    const bKey = `${z.levelId}:${b}`;
    let bList = areaBuckets.get(bKey);
    if (!bList) { bList = []; areaBuckets.set(bKey, bList); }
    bList.push(entry);

    // 2. Spatial grid for hatch-vs-contour same-room checks (fast on huge plans)
    let levelGrid = gridByLevel.get(z.levelId);
    if (!levelGrid) { levelGrid = new Map(); gridByLevel.set(z.levelId, levelGrid); }
    const x0 = Math.floor(geom.bbox.minX / CELL);
    const x1 = Math.floor(geom.bbox.maxX / CELL);
    const y0 = Math.floor(geom.bbox.minY / CELL);
    const y1 = Math.floor(geom.bbox.maxY / CELL);
    // Avoid blowing up grid on gigantic terminal-wide slabs
    const span = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (span <= 64) {
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const gk = `${gx},${gy}`;
          let list = levelGrid.get(gk);
          if (!list) { list = []; levelGrid.set(gk, list); }
          list.push(entry);
        }
      }
    }
    if (isHatch) {
      let hList = hatchByLevel.get(z.levelId);
      if (!hList) { hList = []; hatchByLevel.set(z.levelId, hList); }
      hList.push(entry);
    }
  }

  // Exact duplicate scan across neighbor area buckets
  for (const [bKey, entries] of areaBuckets.entries()) {
    const colon = bKey.indexOf(':');
    const levelId = bKey.slice(0, colon);
    const b = Number(bKey.slice(colon + 1));
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      for (let d = 0; d <= 1; d++) {
        const otherList = areaBuckets.get(`${levelId}:${b + d}`);
        if (!otherList) continue;
        const startJ = d === 0 ? i + 1 : 0;
        for (let j = startJ; j < otherList.length; j++) {
          const c = otherList[j];
          if (a.zone.id === c.zone.id) continue;
          if (!bboxesOverlap(a.geom.bbox, c.geom.bbox, 0.1)) continue;
          if (isDuplicateZoneGeometry(a.geom, c.geom)) {
            union(a.zone.id, c.zone.id, 'exact-geometry');
          }
        }
      }
    }
  }

  // Hatch-vs-contour containment scan via spatial grid
  for (const [levelId, hatches] of hatchByLevel.entries()) {
    const levelGrid = gridByLevel.get(levelId);
    if (!levelGrid) continue;
    for (const h of hatches) {
      const cx = Math.floor(h.geom.centroid.x / CELL);
      const cy = Math.floor(h.geom.centroid.y / CELL);
      const checked = new Set<string>();
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const candidates = levelGrid.get(`${cx + dx},${cy + dy}`);
          if (!candidates) continue;
          for (const c of candidates) {
            if (c.zone.id === h.zone.id || checked.has(c.zone.id)) continue;
            checked.add(c.zone.id);
            if (!bboxesOverlap(h.geom.bbox, c.geom.bbox, 0.1)) continue;
            if (find(h.zone.id) === find(c.zone.id)) continue;
            if (isHatchContourSameRoom(h.geom, c.geom)) {
              union(h.zone.id, c.zone.id, 'hatch-contour');
            }
          }
        }
      }
    }
  }

  // Materialize duplicate groups
  const grouped = new Map<string, Zone[]>();
  for (const z of scoped) {
    const r = find(z.id);
    let list = grouped.get(r);
    if (!list) { list = []; grouped.set(r, list); }
    list.push(z);
  }

  const duplicateGroups: DuplicateZoneGroup[] = [];
  const duplicateZoneIdSet = new Set<string>();
  for (const [root, members] of grouped.entries()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => {
      const sa = scoreKeeperZone(a, getPrimaryGeom(a, geomById), layerById);
      const sb = scoreKeeperZone(b, getPrimaryGeom(b, geomById), layerById);
      if (sb !== sa) return sb - sa;
      return a.code.localeCompare(b.code);
    });
    const keeper = sorted[0];
    const dups = sorted.slice(1).map((z) => z.id);
    dups.forEach((id) => duplicateZoneIdSet.add(id));
    duplicateGroups.push({
      key: root,
      keepZoneId: keeper.id,
      duplicateZoneIds: dups,
      zoneIds: sorted.map((z) => z.id),
      areaMeters2: keeper.areaMeters2,
      reason: pairReason.get(root) ?? 'exact-geometry',
    });
  }
  duplicateGroups.sort((a, b) => b.areaMeters2 - a.areaMeters2);

  const microZones = scoped.filter((z) => z.areaMeters2 < minAreaM2);
  const unclassifiedZones = scoped.filter(
    (z) => !z.categoryId || z.categoryId === 'cat-unclassified',
  );
  const unnamedZones = scoped.filter(
    (z) =>
      !z.verifiedByUser &&
      (!z.name.trim() || GENERIC_NAME_RE.test(z.name.trim())),
  );

  return {
    duplicateGroups,
    duplicateZoneIds: Array.from(duplicateZoneIdSet),
    microZones,
    microZoneIds: microZones.map((z) => z.id),
    unclassifiedZones,
    unclassifiedZoneIds: unclassifiedZones.map((z) => z.id),
    unnamedZones,
    unnamedZoneIds: unnamedZones.map((z) => z.id),
    totalZones: scoped.length,
    minAreaM2,
  };
}

export interface BulkZonePatch {
  categoryId?: string;
  lotId?: string;
  accessRestriction?: AccessRestriction;
  verifiedByUser?: boolean;
  colorOverride?: string | null;
}

/** Pure batch patcher for selected zones. */
export function bulkUpdateZones(
  zones: Zone[],
  targetIds: Iterable<string>,
  patch: BulkZonePatch,
): { zones: Zone[]; updatedCount: number } {
  const idSet = new Set(targetIds);
  if (idSet.size === 0) return { zones, updatedCount: 0 };
  const now = new Date().toISOString();
  let updatedCount = 0;
  const next = zones.map((z) => {
    if (!idSet.has(z.id)) return z;
    updatedCount += 1;
    const updated: Zone = {
      ...z,
      ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
      ...(patch.lotId !== undefined ? { lotId: patch.lotId } : {}),
      ...(patch.accessRestriction !== undefined ? { accessRestriction: patch.accessRestriction } : {}),
      ...(patch.verifiedByUser !== undefined ? { verifiedByUser: patch.verifiedByUser } : {}),
      updatedAt: now,
    };
    if (patch.colorOverride === null) {
      delete updated.colorOverride;
    } else if (patch.colorOverride !== undefined) {
      updated.colorOverride = patch.colorOverride;
    }
    return updated;
  });
  return { zones: next, updatedCount };
}

function cleanCadLabel(raw: string): string {
  // Strip common DXF MTEXT formatting codes like \P, \f...;, {\H...;...}
  return raw
    .replace(/\\P/gi, ' ')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function deriveCodeFromLabel(label: string, fallback: string): string {
  const compact = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 10)
    .toUpperCase();
  return compact || fallback;
}

export interface AutoNameSummary {
  zones: Zone[];
  renamedCount: number;
  reclassifiedCount: number;
}

/**
 * Auto-names (and optionally reclassifies) zones from imported CAD texts,
 * block attributes, and layer conventions using a spatial text grid so it
 * stays fast on dense airport plans.
 */
export function autoNameZonesFromGeometries(
  zones: Zone[],
  geometries: EntityGeometry[],
  layers: Layer[],
  cadTexts: Array<DxfTextItem | CadTextRecord>,
  rules: ClassificationRule[],
  categories: Category[],
  options: {
    targetIds?: Iterable<string>;
    overwriteVerified?: boolean;
    nearestFallbackMeters?: number;
  } = {},
): AutoNameSummary {
  const targetSet = options.targetIds ? new Set(options.targetIds) : null;
  const overwriteVerified = Boolean(options.overwriteVerified);
  const nearestMaxM = options.nearestFallbackMeters ?? 4.0;

  const geomById = new Map<string, EntityGeometry>();
  for (const g of geometries) geomById.set(g.id, g);
  const layerById = new Map<string, Layer>();
  for (const l of layers) layerById.set(l.id, l);
  const validCatIds = new Set(categories.map((c) => c.id));

  // Build spatial grid of CAD texts for fast contained & nearby lookup
  const CELL = 15;
  const textGrid = new Map<string, Array<{ label: string; pos: Point2D; layer: string; levelId?: string }>>();
  for (const t of cadTexts) {
    const label = cleanCadLabel(t.text);
    if (!label || label.length < 2) continue;
    // Skip pure numeric dimensions like "12.5" or "3500"
    if (/^\d+([.,]\d+)?\s*(m|mm|cm|m2|m²)?$/i.test(label)) continue;
    const gx = Math.floor(t.position.x / CELL);
    const gy = Math.floor(t.position.y / CELL);
    const key = `${gx},${gy}`;
    let list = textGrid.get(key);
    if (!list) { list = []; textGrid.set(key, list); }
    list.push({
      label,
      pos: t.position,
      layer: t.layer,
      levelId: 'levelId' in t ? t.levelId : undefined,
    });
  }

  let renamedCount = 0;
  let reclassifiedCount = 0;
  const now = new Date().toISOString();

  const next = zones.map((zone) => {
    if (targetSet && !targetSet.has(zone.id)) return zone;
    if (zone.verifiedByUser && !overwriteVerified) return zone;
    const geom = getPrimaryGeom(zone, geomById);
    if (!geom) return zone;
    const layerName = layerById.get(geom.layerId)?.name ?? '';

    let newName: string | null = null;
    let newCode: string | null = null;
    let source = zone.identificationSource;
    let confidence = zone.identificationConfidence;
    let evidence = zone.identificationEvidence;

    // 1. Block / hatch attribute name
    const attrName = geom.attributes?.ZONE_NAME ?? geom.attributes?.NAME;
    if (attrName && attrName.trim()) {
      newName = cleanCadLabel(attrName);
      newCode = geom.attributes?.ZONE_CODE?.trim() || deriveCodeFromLabel(newName, zone.code);
      source = 'BLOCK_ATTRIBUTE';
      confidence = 0.92;
      evidence = 'Attribut CAD détecté';
    }

    // 2. Contained CAD text via spatial grid
    if (!newName && textGrid.size > 0) {
      const gx0 = Math.floor(geom.bbox.minX / CELL);
      const gx1 = Math.floor(geom.bbox.maxX / CELL);
      const gy0 = Math.floor(geom.bbox.minY / CELL);
      const gy1 = Math.floor(geom.bbox.maxY / CELL);
      const contained: Array<{ label: string; dist2: number }> = [];
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const list = textGrid.get(`${gx},${gy}`);
          if (!list) continue;
          for (const t of list) {
            if (t.levelId && t.levelId !== zone.levelId) continue;
            if (pointInRawGeometry(t.pos, geom.rawGeometry)) {
              const dx = t.pos.x - geom.centroid.x;
              const dy = t.pos.y - geom.centroid.y;
              contained.push({ label: t.label, dist2: dx * dx + dy * dy });
            }
          }
        }
      }
      if (contained.length > 0) {
        contained.sort((a, b) => a.dist2 - b.dist2);
        newName = contained[0].label;
        newCode = deriveCodeFromLabel(newName, zone.code);
        source = 'CONTAINED_TEXT';
        confidence = contained.length === 1 ? 0.9 : 0.65;
        evidence = contained.length === 1
          ? `Texte CAD contenu « ${newName} »`
          : `Texte le plus central parmi ${contained.length} textes`;
      } else if (nearestMaxM > 0) {
        // 3. Nearest text fallback within radius (for compact rooms / legends)
        const rCells = Math.ceil(nearestMaxM / CELL);
        const cx = Math.floor(geom.centroid.x / CELL);
        const cy = Math.floor(geom.centroid.y / CELL);
        let best: { label: string; dist2: number } | null = null;
        const maxDist2 = nearestMaxM * nearestMaxM;
        for (let gx = cx - rCells; gx <= cx + rCells; gx++) {
          for (let gy = cy - rCells; gy <= cy + rCells; gy++) {
            const list = textGrid.get(`${gx},${gy}`);
            if (!list) continue;
            for (const t of list) {
              if (t.levelId && t.levelId !== zone.levelId) continue;
              const dx = t.pos.x - geom.centroid.x;
              const dy = t.pos.y - geom.centroid.y;
              const d2 = dx * dx + dy * dy;
              if (d2 <= maxDist2 && (!best || d2 < best.dist2)) {
                best = { label: t.label, dist2: d2 };
              }
            }
          }
        }
        if (best) {
          newName = best.label;
          newCode = deriveCodeFromLabel(newName, zone.code);
          source = 'CONTAINED_TEXT';
          confidence = 0.55;
          evidence = `Texte CAD proche (${Math.sqrt(best.dist2).toFixed(1)} m) « ${newName} »`;
        }
      }
    }

    // 4. Layer convention fallback if name is still generic
    if (!newName && GENERIC_NAME_RE.test(zone.name.trim()) && layerName && layerName !== '0') {
      const cleaned = layerName
        .replace(/^(DASH_|ZONE_|AIR_|LAND_|BHS_|A-AREA-|Z-)/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      if (cleaned.length >= 2) {
        newName = `${cleaned} (${geom.dwgHandle.slice(-4)})`;
        newCode = deriveCodeFromLabel(`${cleaned}-${geom.dwgHandle.slice(-3)}`, zone.code);
        source = 'NAMING_CONVENTION';
        confidence = 0.62;
        evidence = `Convention calque « ${layerName} »`;
      }
    }

    const finalName = newName ?? zone.name;
    const suggestedCat = suggestCategoryId(finalName, layerName, rules);
    const shouldReclassify =
      validCatIds.has(suggestedCat) &&
      suggestedCat !== 'cat-unclassified' &&
      (zone.categoryId === 'cat-unclassified' || newName !== null) &&
      suggestedCat !== zone.categoryId;

    if (!newName && !shouldReclassify) return zone;
    if (newName && newName !== zone.name) renamedCount += 1;
    if (shouldReclassify) reclassifiedCount += 1;

    return {
      ...zone,
      ...(newName ? { name: newName, code: newCode ?? zone.code, identificationSource: source, identificationConfidence: confidence, identificationEvidence: evidence } : {}),
      ...(shouldReclassify ? { categoryId: suggestedCat } : {}),
      updatedAt: now,
    };
  });

  return { zones: next, renamedCount, reclassifiedCount };
}

function signedArea(pts: Point2D[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/**
 * Clips a simple polygon against the half-plane defined by the directed line p1 -> p2
 * using Sutherland–Hodgman. side = +1 keeps left side, side = -1 keeps right side.
 */
function clipPolygonHalfPlane(poly: Point2D[], p1: Point2D, p2: Point2D, side: 1 | -1): Point2D[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const dist = (p: Point2D) => side * (dx * (p.y - p1.y) - dy * (p.x - p1.x));
  const out: Point2D[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = dist(a);
    const db = dist(b);
    const aIn = da >= -1e-7;
    const bIn = db >= -1e-7;
    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const denom = da - db;
      if (Math.abs(denom) > 1e-12) {
        const t = da / denom;
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    } else if (!aIn && bIn) {
      const denom = da - db;
      if (Math.abs(denom) > 1e-12) {
        const t = da / denom;
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
      out.push(b);
    }
  }
  // Remove consecutive duplicates
  const cleaned: Point2D[] = [];
  for (const p of out) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-4) {
      cleaned.push(p);
    }
  }
  if (cleaned.length > 1 && Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) <= 1e-4) {
    cleaned.pop();
  }
  return cleaned;
}

export interface PolygonPiece {
  vertices: CadVertex[];
  rawGeometry: RawGeometry;
  area: number;
  perimeter: number;
  centroid: Point2D;
}

export interface PolylineSplitResult {
  pieces: PolygonPiece[];
}

const SPLIT_EPS = 1e-4;

function polygonCentroid(pts: Point2D[]): Point2D {
  const a = signedArea(pts);
  if (Math.abs(a) < 1e-9) {
    const sx = pts.reduce((s, p) => s + p.x, 0);
    const sy = pts.reduce((s, p) => s + p.y, 0);
    return { x: sx / pts.length, y: sy / pts.length };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const c = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * c;
    cy += (p.y + q.y) * c;
  }
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

function pointOnSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function pointOnPolygonBoundary(p: Point2D, ring: Point2D[], tol = SPLIT_EPS * 2): boolean {
  for (let i = 0; i < ring.length; i++) {
    if (pointOnSegmentDist(p, ring[i], ring[(i + 1) % ring.length]) <= tol) return true;
  }
  return false;
}

function pointInRing(p: Point2D, ring: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function cleanOpenPolyline(pts: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > SPLIT_EPS) {
      out.push({ x: p.x, y: p.y });
    }
  }
  return out;
}

function cleanClosedRing(pts: Point2D[]): Point2D[] {
  const out = cleanOpenPolyline(pts);
  while (
    out.length > 1 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= SPLIT_EPS
  ) {
    out.pop();
  }
  return out;
}

function getSegmentIntersections(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
): Array<{ tA: number; tB: number }> {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const lenR = Math.hypot(rx, ry);
  const lenS = Math.hypot(sx, sy);
  if (lenR < SPLIT_EPS || lenS < SPLIT_EPS) return [];

  const denom = rx * sy - ry * sx;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;

  // Non-parallel proper/endpoint intersection
  if (Math.abs(denom) > 1e-10 * lenR * lenS) {
    const tA = (qpx * sy - qpy * sx) / denom;
    const tB = (qpx * ry - qpy * rx) / denom;
    const epsA = SPLIT_EPS / lenR;
    const epsB = SPLIT_EPS / lenS;
    if (tA >= -epsA && tA <= 1 + epsA && tB >= -epsB && tB <= 1 + epsB) {
      return [
        {
          tA: Math.max(0, Math.min(1, tA)),
          tB: Math.max(0, Math.min(1, tB)),
        },
      ];
    }
    return [];
  }

  // Parallel / collinear overlap
  const crossDist = Math.abs(qpx * ry - qpy * rx) / lenR;
  if (crossDist > SPLIT_EPS * 2) return [];
  const res: Array<{ tA: number; tB: number }> = [];
  const projOnA = (p: Point2D) => ((p.x - a.x) * rx + (p.y - a.y) * ry) / (lenR * lenR);
  const projOnB = (p: Point2D) => ((p.x - c.x) * sx + (p.y - c.y) * sy) / (lenS * lenS);
  const tc0 = projOnA(c);
  if (tc0 >= 0 && tc0 <= 1) res.push({ tA: tc0, tB: 0 });
  const tc1 = projOnA(d);
  if (tc1 >= 0 && tc1 <= 1) res.push({ tA: tc1, tB: 1 });
  const ta0 = projOnB(a);
  if (ta0 >= 0 && ta0 <= 1) res.push({ tA: 0, tB: ta0 });
  const ta1 = projOnB(b);
  if (ta1 >= 0 && ta1 <= 1) res.push({ tA: 1, tB: ta1 });
  return res;
}

/**
 * Extracts a clean outer contour from a zone for polygonal splitting.
 * Supports closed Polylines and single-outer-contour `Contours` (even with complex concave shapes).
 */
function getZoneOuterContour(
  zone: Pick<Zone, 'geometryRefs'>,
  geomById: Map<string, EntityGeometry>,
): Point2D[] | null {
  const editable = getEditableZoneContour(zone, geomById);
  if (editable) {
    return cleanClosedRing(editable.vertices.map((v) => ({ x: v.x, y: v.y })));
  }
  if (zone.geometryRefs.length !== 1) return null;
  const geom = geomById.get(zone.geometryRefs[0]);
  if (!geom || geom.rawGeometry.kind !== 'Contours') return null;
  const outers = geom.rawGeometry.contours.filter((c) => c.closed && !c.isHole && c.vertices.length >= 3);
  if (outers.length !== 1) return null;
  return cleanClosedRing(outers[0].vertices.map((v) => ({ x: v.x, y: v.y })));
}

/**
 * Splits a simple polygon (convex OR concave) by an open polygonal cut line (`cutPoints`)
 * into 2 or more distinct valid polygons using planar subdivision & half-edge face tracing.
 *
 * Handles:
 * - Multi-segment zig-zag / L-shaped / curved polygonal cut lines
 * - Concave polygons (L-shape, U-shape, terminal wings, corridors)
 * - Multiple crossings producing 3, 4, or more separate zones in one operation
 * - Cut endpoints snapped onto vertices/edges OR extending outside the zone
 * - Self-intersecting cut polylines & dangling spurs (safely pruned)
 */
export function splitZoneWithPolyline(
  zone: Pick<Zone, 'geometryRefs'>,
  geomById: Map<string, EntityGeometry>,
  cutPoints: Point2D[],
): PolylineSplitResult | null {
  const polyRaw = getZoneOuterContour(zone, geomById);
  if (!polyRaw || polyRaw.length < 3) return null;
  const cut = cleanOpenPolyline(cutPoints);
  if (cut.length < 2) return null;

  // Ensure polygon ring is CCW
  const ring = signedArea(polyRaw) < 0 ? [...polyRaw].reverse() : [...polyRaw];
  const nPoly = ring.length;

  interface Seg {
    a: Point2D;
    b: Point2D;
    isCut: boolean;
    ts: number[];
  }

  const segs: Seg[] = [];
  for (let i = 0; i < nPoly; i++) {
    segs.push({ a: ring[i], b: ring[(i + 1) % nPoly], isCut: false, ts: [0, 1] });
  }
  const nCut = cut.length - 1;
  for (let i = 0; i < nCut; i++) {
    segs.push({ a: cut[i], b: cut[i + 1], isCut: true, ts: [0, 1] });
  }

  // 1. Collect all intersections between boundary<->cut and cut<->cut
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (!segs[i].isCut && !segs[j].isCut) continue; // assume simple boundary
      if (segs[i].isCut && segs[j].isCut && j === i + 1) continue; // adjacent cut segments share vertex
      const hits = getSegmentIntersections(segs[i].a, segs[i].b, segs[j].a, segs[j].b);
      for (const h of hits) {
        segs[i].ts.push(h.tA);
        segs[j].ts.push(h.tB);
      }
    }
  }

  // 2. Canonical vertex table with spatial tolerance snapping
  const verts: Point2D[] = [];
  const snapCell = Math.max(SPLIT_EPS * 5, 1e-3);
  const vGrid = new Map<string, number[]>();
  const getOrAddVertex = (p: Point2D): number => {
    const gx = Math.floor(p.x / snapCell);
    const gy = Math.floor(p.y / snapCell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = vGrid.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const id of list) {
          if (Math.hypot(verts[id].x - p.x, verts[id].y - p.y) <= SPLIT_EPS * 2) return id;
        }
      }
    }
    const id = verts.length;
    verts.push({ x: p.x, y: p.y });
    const key = `${gx},${gy}`;
    let list = vGrid.get(key);
    if (!list) { list = []; vGrid.set(key, list); }
    list.push(id);
    return id;
  };

  // Seed polygon vertices first so boundary coordinates stay exact
  for (const p of ring) getOrAddVertex(p);

  // 3. Build undirected planar graph keeping boundary edges + strictly interior cut sub-edges
  interface UEdge {
    u: number;
    v: number;
    isCut: boolean;
    alive: boolean;
  }
  const edges: UEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (u: number, v: number, isCut: boolean) => {
    if (u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ u, v, isCut, alive: true });
  };

  let hasInteriorCut = false;
  for (const seg of segs) {
    seg.ts.sort((x, y) => x - y);
    const uniqueTs: number[] = [];
    for (const t of seg.ts) {
      if (uniqueTs.length === 0 || t - uniqueTs[uniqueTs.length - 1] > 1e-6) {
        uniqueTs.push(t);
      }
    }
    for (let k = 0; k < uniqueTs.length - 1; k++) {
      const t0 = uniqueTs[k];
      const t1 = uniqueTs[k + 1];
      const p0 = { x: seg.a.x + t0 * (seg.b.x - seg.a.x), y: seg.a.y + t0 * (seg.b.y - seg.a.y) };
      const p1 = { x: seg.a.x + t1 * (seg.b.x - seg.a.x), y: seg.a.y + t1 * (seg.b.y - seg.a.y) };
      if (Math.hypot(p1.x - p0.x, p1.y - p0.y) <= SPLIT_EPS * 2) continue;
      if (seg.isCut) {
        const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        if (pointOnPolygonBoundary(mid, ring, SPLIT_EPS * 2)) continue;
        if (!pointInRing(mid, ring)) continue;
        hasInteriorCut = true;
      }
      addEdge(getOrAddVertex(p0), getOrAddVertex(p1), seg.isCut);
    }
  }

  if (!hasInteriorCut) return null;

  // 4. Iteratively prune dangling degree-1 vertices (spurs that don't close any cut)
  const degree = new Array<number>(verts.length).fill(0);
  const inc: number[][] = Array.from({ length: verts.length }, () => []);
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    degree[e.u] += 1;
    degree[e.v] += 1;
    inc[e.u].push(ei);
    inc[e.v].push(ei);
  }
  const queue: number[] = [];
  for (let vi = 0; vi < verts.length; vi++) {
    if (degree[vi] === 1) queue.push(vi);
  }
  while (queue.length > 0) {
    const vi = queue.pop()!;
    if (degree[vi] !== 1) continue;
    for (const ei of inc[vi]) {
      const e = edges[ei];
      if (!e.alive) continue;
      e.alive = false;
      const other = e.u === vi ? e.v : e.u;
      degree[vi] -= 1;
      degree[other] -= 1;
      if (degree[other] === 1) queue.push(other);
      break;
    }
  }

  const aliveCutCount = edges.filter((e) => e.alive && e.isCut).length;
  if (aliveCutCount === 0) return null;

  // 5. Build directed half-edges & sort outgoing edges CCW by angle at each vertex
  interface HalfEdge {
    u: number;
    v: number;
    ang: number;
    visited: boolean;
  }
  const halfEdges: HalfEdge[] = [];
  const outgoing: number[][] = Array.from({ length: verts.length }, () => []);
  for (const e of edges) {
    if (!e.alive) continue;
    const pu = verts[e.u];
    const pv = verts[e.v];
    const he1 = halfEdges.length;
    halfEdges.push({ u: e.u, v: e.v, ang: Math.atan2(pv.y - pu.y, pv.x - pu.x), visited: false });
    outgoing[e.u].push(he1);
    const he2 = halfEdges.length;
    halfEdges.push({ u: e.v, v: e.u, ang: Math.atan2(pu.y - pv.y, pu.x - pv.x), visited: false });
    outgoing[e.v].push(he2);
  }
  for (const list of outgoing) {
    list.sort((a, b) => halfEdges[a].ang - halfEdges[b].ang);
  }

  const TWO_PI = Math.PI * 2;
  const pickNextHalfEdge = (he: HalfEdge): number => {
    const out = outgoing[he.v];
    if (out.length === 0) return -1;
    // Incoming direction reversed points from he.v back to he.u
    const angBack = Math.atan2(verts[he.u].y - verts[he.v].y, verts[he.u].x - verts[he.v].x);
    let bestIdx = -1;
    let bestTurn = Infinity;
    for (const candIdx of out) {
      const cand = halfEdges[candIdx];
      let turn = angBack - cand.ang;
      while (turn <= 1e-12) turn += TWO_PI;
      if (cand.v === he.u && out.length > 1) turn = TWO_PI;
      if (turn < bestTurn) {
        bestTurn = turn;
        bestIdx = candIdx;
      }
    }
    return bestIdx;
  };

  // 6. Trace all minimal CCW interior faces (outer unbounded face has negative area & is skipped)
  const pieces: PolygonPiece[] = [];
  const maxSteps = halfEdges.length + 5;
  for (let start = 0; start < halfEdges.length; start++) {
    if (halfEdges[start].visited) continue;
    const loopPts: Point2D[] = [];
    let cur = start;
    let steps = 0;
    let closed = false;
    while (cur >= 0 && steps < maxSteps) {
      const he = halfEdges[cur];
      if (he.visited) {
        closed = cur === start;
        break;
      }
      he.visited = true;
      loopPts.push(verts[he.u]);
      cur = pickNextHalfEdge(he);
      steps += 1;
    }
    if (!closed || loopPts.length < 3) continue;

    // Simplify consecutive collinear vertices along the traced face
    const simplified: Point2D[] = [];
    for (let i = 0; i < loopPts.length; i++) {
      const prev = loopPts[(i - 1 + loopPts.length) % loopPts.length];
      const curr = loopPts[i];
      const next = loopPts[(i + 1) % loopPts.length];
      const ax = curr.x - prev.x;
      const ay = curr.y - prev.y;
      const bx = next.x - curr.x;
      const by = next.y - curr.y;
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      if (la <= SPLIT_EPS || lb <= SPLIT_EPS) continue;
      const cross = Math.abs(ax * by - ay * bx) / (la * lb);
      const dot = ax * bx + ay * by;
      if (cross < 1e-6 && dot > 0) continue;
      simplified.push(curr);
    }
    if (simplified.length < 3) continue;

    const area = signedArea(simplified);
    if (area < 0.05) continue; // discards negative-area unbounded exterior face & slivers

    const centroid = polygonCentroid(simplified);
    // Double-check the extracted face lies inside the original polygon
    if (!pointInRing(centroid, ring)) {
      // For sharply concave faces whose centroid falls in a notch, test first edge slightly inset
      const p0 = simplified[0];
      const p1 = simplified[1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const l = Math.hypot(dx, dy);
      const probe = { x: (p0.x + p1.x) / 2 - (dy / l) * 0.01, y: (p0.y + p1.y) / 2 + (dx / l) * 0.01 };
      if (!pointInRing(probe, ring)) continue;
    }

    const rounded: CadVertex[] = simplified.map((p) => ({
      x: Number(p.x.toFixed(4)),
      y: Number(p.y.toFixed(4)),
    }));
    const closedLoop = [...simplified, simplified[0]];
    pieces.push({
      vertices: rounded,
      rawGeometry: { kind: 'Polyline', closed: true, vertices: rounded },
      area: Number(area.toFixed(3)),
      perimeter: Number(polylineLength(closedLoop).toFixed(3)),
      centroid,
    });
  }

  if (pieces.length < 2) return null;

  // Sort deterministically left-to-right, then top-to-bottom (matching Y-up WCS)
  pieces.sort((a, b) => {
    const dx = a.centroid.x - b.centroid.x;
    if (Math.abs(dx) > 0.5) return dx;
    return b.centroid.y - a.centroid.y;
  });

  return { pieces };
}

export interface PolygonSplitResult {
  polyA: CadVertex[];
  polyB: CadVertex[];
  rawA: RawGeometry;
  rawB: RawGeometry;
  areaA: number;
  areaB: number;
  perimeterA: number;
  perimeterB: number;
}

/**
 * Splits a single-contour closed zone along a cut line (p1 -> p2).
 * Returns null if the line does not cleanly partition the contour into two valid polygons.
 */
export function splitZoneWithLine(
  zone: Pick<Zone, 'geometryRefs'>,
  geomById: Map<string, EntityGeometry>,
  p1: Point2D,
  p2: Point2D,
): PolygonSplitResult | null {
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-4) return null;
  const editable = getEditableZoneContour(zone, geomById);
  if (!editable) return null;
  const pts: Point2D[] = editable.vertices.map((v) => ({ x: v.x, y: v.y }));
  const left = clipPolygonHalfPlane(pts, p1, p2, 1);
  const right = clipPolygonHalfPlane(pts, p1, p2, -1);
  if (left.length < 3 || right.length < 3) return null;
  const areaA = Math.abs(signedArea(left));
  const areaB = Math.abs(signedArea(right));
  if (areaA < 0.05 || areaB < 0.05) return null;

  const polyA: CadVertex[] = left.map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }));
  const polyB: CadVertex[] = right.map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }));
  const closedA = [...left, left[0]];
  const closedB = [...right, right[0]];
  return {
    polyA,
    polyB,
    rawA: { kind: 'Polyline', closed: true, vertices: polyA },
    rawB: { kind: 'Polyline', closed: true, vertices: polyB },
    areaA: Number(areaA.toFixed(3)),
    areaB: Number(areaB.toFixed(3)),
    perimeterA: Number(polylineLength(closedA).toFixed(3)),
    perimeterB: Number(polylineLength(closedB).toFixed(3)),
  };
}

export interface SliverResolutionResult {
  nextZones: Zone[];
  nextGeometries: EntityGeometry[];
  sliverPairsFound: number;
  resolvedCount: number;
  skippedCount: number;
  reducedOverlapM2: number;
  affectedZoneIds: string[];
}

/**
 * Automatically resolves TopoTwin sliver overlaps on a project (or single level)
 * by snapping vertices of the smaller zone that fall inside the larger zone back
 * onto the larger zone's closest outer boundary edge (with zero deletion of zones).
 */
export function resolveTopoSlivers(
  project: AirportProject,
  options: { levelId?: string; maxSliverM2?: number; onlyFlaggedSlivers?: boolean } = {}
): SliverResolutionResult {
  const onlyFlagged = options.onlyFlaggedSlivers ?? true;
  const maxSliverM2 = options.maxSliverM2 ?? 5.0;
  const report = analyzeTopoCoverage(project, options.levelId ? { levelId: options.levelId } : undefined);

  const candidates = report.overlaps.filter((ov) =>
    onlyFlagged ? ov.isSliver : ov.isSliver || ov.overlapM2 <= maxSliverM2
  );
  if (candidates.length === 0) {
    return {
      nextZones: project.zones,
      nextGeometries: project.geometries,
      sliverPairsFound: 0,
      resolvedCount: 0,
      skippedCount: 0,
      reducedOverlapM2: 0,
      affectedZoneIds: [],
    };
  }

  const nextGeometries = project.geometries.map((g) => g);
  const geomIdxById = new Map(nextGeometries.map((g, i) => [g.id, i]));
  const geomById = new Map(nextGeometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  const zoneById = new Map(project.zones.map((z) => [z.id, z]));
  const nextZones = project.zones.map((z) => z);
  const zoneIdxById = new Map(nextZones.map((z, i) => [z.id, i]));

  let resolvedCount = 0;
  let skippedCount = 0;
  let reducedOverlapM2 = 0;
  const affected = new Set<string>();

  for (const ov of candidates) {
    const zA = zoneById.get(ov.zoneAId);
    const zB = zoneById.get(ov.zoneBId);
    if (!zA || !zB) {
      skippedCount += 1;
      continue;
    }
    const smaller = (zA.areaMeters2 ?? 0) <= (zB.areaMeters2 ?? 0) ? zA : zB;
    const larger = smaller.id === zA.id ? zB : zA;
    const editable = getEditableZoneContour(smaller, geomById);
    if (!editable) {
      skippedCount += 1;
      continue;
    }

    const largerRings = buildZoneRings(larger, geomById, factorByDrawing);
    const outerRings = largerRings.filter((r) => r.sign === 1);
    if (outerRings.length === 0) {
      skippedCount += 1;
      continue;
    }

    // Collect every vertex inside `larger` plus any vertex sitting inside a
    // tiny overlap footprint (e.g. a rectangle edge running across a corner).
    const overlapBBox = (() => {
      const allPts = ov.polygons.flat();
      if (allPts.length === 0) return null;
      return {
        minX: Math.min(...allPts.map((p) => p.x)) - 0.01,
        maxX: Math.max(...allPts.map((p) => p.x)) + 0.01,
        minY: Math.min(...allPts.map((p) => p.y)) - 0.01,
        maxY: Math.max(...allPts.map((p) => p.y)) + 0.01,
      };
    })();

    const distToLargerBoundary = (pt: Point2D): { cp: Point2D; dist: number; edgeAngle: number } => {
      let bestPt = pt;
      let bestDist = Infinity;
      let edgeAngle = 0;
      for (const ring of outerRings) {
        for (let i = 0; i < ring.points.length; i++) {
          const a = ring.points[i];
          const b = ring.points[(i + 1) % ring.points.length];
          const cp = closestPointOnSegment(pt, a, b);
          const d = Math.hypot(pt.x - cp.x, pt.y - cp.y);
          if (d < bestDist) {
            bestDist = d;
            bestPt = cp;
            edgeAngle = Math.atan2(b.y - a.y, b.x - a.x);
          }
        }
      }
      return { cp: bestPt, dist: bestDist, edgeAngle };
    };

    let movedAny = false;
    // First pass: snap strictly interior vertices to the closest outer edge of `larger`.
    const movedFlags = editable.vertices.map(() => false);
    const updatedVerts: CadVertex[] = editable.vertices.map((v, vi) => {
      const p: Point2D = { x: v.x, y: v.y };
      if (!pointInsideRings(p, largerRings)) return v;
      const { cp, dist } = distToLargerBoundary(p);
      if (dist < 1e-5) return v;
      movedAny = true;
      movedFlags[vi] = true;
      return {
        ...v,
        x: Number(cp.x.toFixed(4)),
        y: Number(cp.y.toFixed(4)),
      };
    });

    // Second pass: if a vertex sits right on an edge of `larger` (e.g. (19.8, 0) on y=0)
    // AND is inside the overlap bbox adjacent to a vertex that was snapped onto a shared edge,
    // slide it along its own edge to align with the snapped neighbor so no residual triangle remains.
    if (movedAny && overlapBBox) {
      for (let i = 0; i < updatedVerts.length; i++) {
        if (movedFlags[i]) continue;
        const p: Point2D = { x: updatedVerts[i].x, y: updatedVerts[i].y };
        const inOvBox =
          p.x >= overlapBBox.minX && p.x <= overlapBBox.maxX &&
          p.y >= overlapBBox.minY && p.y <= overlapBBox.maxY;
        if (!inOvBox) continue;
        const { dist } = distToLargerBoundary(p);
        if (dist > 0.02) continue;
        const prevIdx = (i - 1 + updatedVerts.length) % updatedVerts.length;
        const nextIdx = (i + 1) % updatedVerts.length;
        const partnerIdx = movedFlags[prevIdx] ? prevIdx : movedFlags[nextIdx] ? nextIdx : -1;
        if (partnerIdx === -1) continue;
        const partnerOrig = editable.vertices[partnerIdx];
        const partnerNew = updatedVerts[partnerIdx];
        const shiftX = partnerNew.x - partnerOrig.x;
        const shiftY = partnerNew.y - partnerOrig.y;
        const cand: Point2D = { x: p.x + shiftX, y: p.y + shiftY };
        updatedVerts[i] = {
          ...updatedVerts[i],
          x: Number(cand.x.toFixed(4)),
          y: Number(cand.y.toFixed(4)),
        };
      }
    }

    if (!movedAny) {
      skippedCount += 1;
      continue;
    }

    const pts2d = updatedVerts.map((v) => ({ x: v.x, y: v.y }));
    const newArea = Math.abs(signedArea(pts2d));
    if (newArea < 0.05) {
      skippedCount += 1;
      continue;
    }

    const gIdx = geomIdxById.get(editable.geometry.id);
    if (gIdx === undefined) {
      skippedCount += 1;
      continue;
    }
    const oldGeom = nextGeometries[gIdx];
    const minX = Math.min(...pts2d.map((p) => p.x));
    const maxX = Math.max(...pts2d.map((p) => p.x));
    const minY = Math.min(...pts2d.map((p) => p.y));
    const maxY = Math.max(...pts2d.map((p) => p.y));
    const cx = pts2d.reduce((s, p) => s + p.x, 0) / pts2d.length;
    const cy = pts2d.reduce((s, p) => s + p.y, 0) / pts2d.length;
    const newRaw: RawGeometry =
      oldGeom.rawGeometry.kind === 'Contours'
        ? {
            kind: 'Contours',
            contours: oldGeom.rawGeometry.contours.map((c, ci) =>
              ci === 0 ? { ...c, vertices: updatedVerts } : c
            ),
          }
        : { kind: 'Polyline', closed: true, vertices: updatedVerts };
    const newSvgPath = pts2d.map((p, pi) => `${pi === 0 ? 'M' : 'L'}${p.x},${-p.y}`).join(' ') + ' Z';

    const newPerim = polylineLength([...pts2d, pts2d[0]]);
    const scaleFactor = oldGeom.nativeArea > 1e-6 && oldGeom.areaMeters2 > 1e-6
      ? Math.sqrt(oldGeom.areaMeters2 / oldGeom.nativeArea)
      : 1;
    const newAreaM2 = newArea * scaleFactor * scaleFactor;
    const newPerimM = newPerim * scaleFactor;

    const updatedGeom: EntityGeometry = {
      ...oldGeom,
      svgPath: newSvgPath,
      bbox: { minX, minY, maxX, maxY },
      centroid: { x: cx, y: cy },
      nativeArea: Number(newArea.toFixed(3)),
      nativePerimeter: Number(newPerim.toFixed(3)),
      areaMeters2: Number(newAreaM2.toFixed(3)),
      perimeterMeters: Number(newPerimM.toFixed(3)),
      rawGeometry: newRaw,
    };
    nextGeometries[gIdx] = updatedGeom;
    geomById.set(updatedGeom.id, updatedGeom);

    const zIdx = zoneIdxById.get(smaller.id);
    if (zIdx !== undefined) {
      nextZones[zIdx] = {
        ...nextZones[zIdx],
        areaMeters2: Number(newAreaM2.toFixed(2)),
        updatedAt: new Date().toISOString(),
      };
    }

    resolvedCount += 1;
    reducedOverlapM2 += ov.overlapM2;
    affected.add(smaller.id);
  }

  return {
    nextZones,
    nextGeometries,
    sliverPairsFound: candidates.length,
    resolvedCount,
    skippedCount,
    reducedOverlapM2: Number(reducedOverlapM2.toFixed(2)),
    affectedZoneIds: [...affected],
  };
}

