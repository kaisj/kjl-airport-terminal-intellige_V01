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
