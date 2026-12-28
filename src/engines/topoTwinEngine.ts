/**
 * TopoTwin Engine — Exact topological analysis of terminal zones (MVP).
 *
 * Replaces the former bounding-box heuristics (validation overlaps, Airside
 * Public conflicts, midpoint-only forbidden traversals, bbox adjacency) with
 * exact planar calculations on sampled polygons, in METERS:
 *   - polygon / polygon intersection area & footprint loops (concave-safe,
 *     via edge splitting at every intersection + oriented boundary assembly);
 *   - shared-boundary length & clipped shared segments between two zones;
 *   - minimum distance between two zone outlines;
 *   - polyline-vs-zone interior traversal (any sub-segment inside, not only
 *     the old first/last-point midpoint);
 *   - per-level coverage report: exact areas, pair overlaps (incl. slivers),
 *     shared boundaries / neighbours, approximate union area.
 *
 * Scope & assumptions (MVP): simple (non self-intersecting) rings. Bulges and
 * arcs are sampled by the existing geometryEngine sampler; Circle/Ellipse are
 * sampled regular polygons. Rings carry a sign (+1 outer, -1 hole) so disjoint
 * multi-contour geometries are handled by signed ring-pair intersection.
 * Pure TypeScript — zero UI dependencies.
 */
import type { AirportProject, BoundingBox, EntityGeometry, Point2D, Zone } from '../schema/types';
import {
  SpatialIndex,
  contourToSampledPolygon,
  pointInPolygon,
} from './geometryEngine';

/** A closed ring in meters. sign +1 = outer shell, -1 = hole. */
export interface TopoRing {
  points: Point2D[];
  sign: 1 | -1;
}

const BOUNDARY_TOL_M = 1e-6;
const PARAM_TOL = 1e-9;

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function cross(ax: Point2D, ay: number, bx: Point2D, by: number): number {
  return ax.x * by - ay * bx.x;
}

/** Removes consecutive duplicates and a duplicated closing vertex. */
export function cleanPolygon(points: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || dist(last, p) > PARAM_TOL) out.push({ x: p.x, y: p.y });
  }
  while (out.length > 1 && dist(out[0], out[out.length - 1]) <= PARAM_TOL) out.pop();
  return out;
}

export function polygonSignedArea(points: Point2D[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function polygonArea(points: Point2D[]): number {
  return Math.abs(polygonSignedArea(points));
}

function ensureCcw(points: Point2D[]): Point2D[] {
  return polygonSignedArea(points) < 0 ? [...points].reverse() : points;
}

export function ringsBBox(rings: TopoRing[]): BoundingBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rings) {
    for (const p of r.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

function pointSegDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= PARAM_TOL) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

function pointOnSegment(p: Point2D, a: Point2D, b: Point2D, tol = BOUNDARY_TOL_M): boolean {
  return pointSegDistance(p, a, b) <= tol;
}

function pointOnPolygonBoundary(p: Point2D, poly: Point2D[], tol = BOUNDARY_TOL_M): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (pointOnSegment(p, poly[i], poly[(i + 1) % poly.length], tol)) return true;
  }
  return false;
}

/**
 * Parameters t∈[0,1] along segment p1→p2 where it meets segment q1→q2
 * (proper crossings, touches, and collinear-overlap endpoints).
 */
function splitParams(p1: Point2D, p2: Point2D, q1: Point2D, q2: Point2D, out: number[]): void {
  const d1x = p2.x - p1.x, d1y = p2.y - p1.y;
  const d2x = q2.x - q1.x, d2y = q2.y - q1.y;
  const len1 = Math.hypot(d1x, d1y);
  const len2 = Math.hypot(d2x, d2y);
  if (len1 <= PARAM_TOL || len2 <= PARAM_TOL) return;
  const denom = d1x * d2y - d1y * d2x;
  const rx = q1.x - p1.x;
  const ry = q1.y - p1.y;
  if (Math.abs(denom) > 1e-12 * len1 * len2) {
    const t = (rx * d2y - ry * d2x) / denom;
    const u = (rx * d1y - ry * d1x) / denom;
    if (t >= -PARAM_TOL && t <= 1 + PARAM_TOL && u >= -PARAM_TOL && u <= 1 + PARAM_TOL) {
      out.push(Math.max(0, Math.min(1, t)));
    }
    return;
  }
  // Parallel: only collinear overlaps split the segment.
  if (Math.abs(rx * d1y - ry * d1x) / len1 > BOUNDARY_TOL_M) return;
  const lenSq = len1 * len1;
  const t1 = ((q1.x - p1.x) * d1x + (q1.y - p1.y) * d1y) / lenSq;
  const t2 = ((q2.x - p1.x) * d1x + (q2.y - p1.y) * d1y) / lenSq;
  for (const t of [t1, t2]) {
    if (t > PARAM_TOL && t < 1 - PARAM_TOL) out.push(t);
  }
}

function uniqueSortedTs(ts: number[]): number[] {
  const sorted = [...new Set(ts.map((t) => Math.max(0, Math.min(1, t))))].sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) {
    if (out.length === 0 || t - out[out.length - 1] > 1e-9) out.push(t);
  }
  return out;
}

interface DirectedSeg { from: Point2D; to: Point2D }

/** Direction sign of the polygon edge containing `mid` when it is collinear with `refDir`. */
function boundarySameDirection(mid: Point2D, poly: Point2D[], refDir: Point2D): boolean | null {
  const refLen = Math.hypot(refDir.x, refDir.y);
  if (refLen <= PARAM_TOL) return null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (!pointOnSegment(mid, a, b)) continue;
    const ex = b.x - a.x, ey = b.y - a.y;
    const el = Math.hypot(ex, ey);
    if (el <= PARAM_TOL) continue;
    const sin = Math.abs((ex * refDir.y - ey * refDir.x) / (el * refLen));
    if (sin > 1e-6) continue; // boundary point at a vertex, not a collinear overlap
    return ex * refDir.x + ey * refDir.y > 0;
  }
  return null;
}

/**
 * Boundary portions of subject polygon P lying inside (or on, same-direction)
 * clip polygon Q. Both polygons must be CCW. Subject-boundary portions are
 * kept; clip-boundary portions are handled by the caller (only A kept) so
 * coincident edges are never double-counted and mere touching yields zero.
 */
function insidePortions(P: Point2D[], Q: Point2D[], keepBoundary: boolean): DirectedSeg[] {
  const segs: DirectedSeg[] = [];
  for (let i = 0; i < P.length; i++) {
    const p1 = P[i];
    const p2 = P[(i + 1) % P.length];
    const ts: number[] = [0, 1];
    for (let j = 0; j < Q.length; j++) {
      splitParams(p1, p2, Q[j], Q[(j + 1) % Q.length], ts);
    }
    const uniq = uniqueSortedTs(ts);
    for (let k = 0; k < uniq.length - 1; k++) {
      const t0 = uniq[k], t1 = uniq[k + 1];
      if (t1 - t0 <= PARAM_TOL) continue;
      const a = { x: p1.x + (p2.x - p1.x) * t0, y: p1.y + (p2.y - p1.y) * t0 };
      const b = { x: p1.x + (p2.x - p1.x) * t1, y: p1.y + (p2.y - p1.y) * t1 };
      if (dist(a, b) <= PARAM_TOL) continue;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pointOnPolygonBoundary(mid, Q)) {
        if (!keepBoundary) continue;
        const same = boundarySameDirection(mid, Q, { x: p2.x - p1.x, y: p2.y - p1.y });
        if (same) segs.push({ from: a, to: b });
        continue;
      }
      if (pointInPolygon(mid, Q)) segs.push({ from: a, to: b });
    }
  }
  return segs;
}

function pointKey(p: Point2D): string {
  return `${p.x.toFixed(6)},${p.y.toFixed(6)}`;
}

/** Chains directed boundary segments into closed loops (best effort; area is authoritative). */
function assembleLoops(segs: DirectedSeg[]): Point2D[][] {
  const outgoing = new Map<string, number[]>();
  segs.forEach((s, idx) => {
    const k = pointKey(s.from);
    const list = outgoing.get(k) ?? [];
    list.push(idx);
    outgoing.set(k, list);
  });
  const used = new Array<boolean>(segs.length).fill(false);
  const loops: Point2D[][] = [];
  for (let start = 0; start < segs.length; start++) {
    if (used[start]) continue;
    const loop: Point2D[] = [segs[start].from];
    let cur = start;
    let closed = false;
    for (let guard = 0; guard <= segs.length; guard++) {
      used[cur] = true;
      loop.push(segs[cur].to);
      const candidates = outgoing.get(pointKey(segs[cur].to)) ?? [];
      const next = candidates.find((c) => !used[c]);
      if (pointKey(segs[cur].to) === pointKey(loop[0])) { closed = true; break; }
      if (next === undefined) break;
      cur = next;
    }
    if (!closed) continue;
    const cleaned = cleanPolygon(loop);
    if (cleaned.length >= 3 && polygonArea(cleaned) > 1e-9) loops.push(cleaned);
  }
  return loops;
}

export interface PolygonIntersection {
  areaM2: number;
  /** Intersection footprint loops (CCW, meters). Empty when polygons only touch. */
  polygons: Point2D[][];
}

/** Exact intersection of two simple polygons (concave allowed), both in meters. */
export function intersectPolygons(Ain: Point2D[], Bin: Point2D[]): PolygonIntersection {
  const A0 = cleanPolygon(Ain);
  const B0 = cleanPolygon(Bin);
  if (A0.length < 3 || B0.length < 3) return { areaM2: 0, polygons: [] };
  if (polygonArea(A0) <= 1e-12 || polygonArea(B0) <= 1e-12) return { areaM2: 0, polygons: [] };
  const A = ensureCcw(A0);
  const B = ensureCcw(B0);
  const aParts = insidePortions(A, B, true);
  const bParts = insidePortions(B, A, false);
  const segs = [...aParts, ...bParts];
  let shoelace2 = 0;
  for (const s of segs) shoelace2 += s.from.x * s.to.y - s.to.x * s.from.y;
  const areaM2 = Math.abs(shoelace2) / 2;
  if (areaM2 <= 1e-9) return { areaM2: 0, polygons: [] };
  return { areaM2, polygons: assembleLoops(segs) };
}

// ---------------------------------------------------------------------------
// Geometry / Zone → rings (meters)
// ---------------------------------------------------------------------------

/**
 * Unit factor for a geometry. The factor INFERRED from declared areas wins:
 * DXF-imported geometries are already converted to meters (their drawing
 * factor would double-apply), while native CAD geometries (e.g. mm) infer
 * exactly their drawing factor from nativeArea vs areaMeters2. The drawing
 * factor is only a fallback for degenerate (zero-area) geometries.
 */
export function geometryUnitToMeters(geom: EntityGeometry, drawingFactor?: number): number {
  if (geom.nativeArea > 1e-9 && geom.areaMeters2 > 0) {
    return Math.sqrt(geom.areaMeters2 / geom.nativeArea);
  }
  if (drawingFactor !== undefined && Number.isFinite(drawingFactor) && drawingFactor > 0) return drawingFactor;
  return 1;
}

function scaleRing(points: Point2D[], factor: number): Point2D[] {
  if (factor === 1) return points.map((p) => ({ x: p.x, y: p.y }));
  return points.map((p) => ({ x: p.x * factor, y: p.y * factor }));
}

/** Sampled closed rings (meters) of one CAD geometry; open geometries yield []. */
export function geometryToRings(geom: EntityGeometry, drawingFactor?: number): TopoRing[] {
  const factor = geometryUnitToMeters(geom, drawingFactor);
  const raw = geom.rawGeometry;
  const rings: TopoRing[] = [];
  const push = (pts: Point2D[], sign: 1 | -1) => {
    const cleaned = cleanPolygon(scaleRing(pts, factor));
    if (cleaned.length >= 3 && polygonArea(cleaned) > 1e-12) rings.push({ points: cleaned, sign });
  };

  if (raw.kind === 'Polyline') {
    if (raw.closed) push(contourToSampledPolygon({ closed: true, vertices: raw.vertices }), 1);
    return rings;
  }
  if (raw.kind === 'Circle') {
    const pts: Point2D[] = [];
    const steps = 64;
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      pts.push({ x: raw.center.x + raw.radius * Math.cos(t), y: raw.center.y + raw.radius * Math.sin(t) });
    }
    push(pts, 1);
    return rings;
  }
  if (raw.kind === 'Ellipse') {
    const pts: Point2D[] = [];
    const steps = 64;
    const cosR = Math.cos(raw.rotationRad);
    const sinR = Math.sin(raw.rotationRad);
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const lx = raw.majorRadius * Math.cos(t);
      const ly = raw.minorRadius * Math.sin(t);
      pts.push({ x: raw.center.x + lx * cosR - ly * sinR, y: raw.center.y + lx * sinR + ly * cosR });
    }
    push(pts, 1);
    return rings;
  }
  for (const contour of raw.contours) {
    if (!contour.closed) continue;
    push(contourToSampledPolygon(contour), contour.isHole ? -1 : 1);
  }
  return rings;
}

/** All rings (meters) referenced by a zone. */
export function buildZoneRings(
  zone: Zone,
  geomById: ReadonlyMap<string, EntityGeometry>,
  drawingFactorById?: ReadonlyMap<string, number>
): TopoRing[] {
  const rings: TopoRing[] = [];
  for (const ref of zone.geometryRefs) {
    const g = geomById.get(ref);
    if (!g) continue;
    rings.push(...geometryToRings(g, drawingFactorById?.get(g.drawingId)));
  }
  return rings;
}

/** Signed exact area from rings (outer − holes, disjoint shells add up), clamped ≥ 0. */
export function ringsAreaM2(rings: TopoRing[]): number {
  let total = 0;
  for (const r of rings) total += r.sign * polygonArea(r.points);
  return Math.max(0, total);
}

export function zoneExactAreaM2(
  zone: Zone,
  geomById: ReadonlyMap<string, EntityGeometry>,
  drawingFactorById?: ReadonlyMap<string, number>
): number {
  return ringsAreaM2(buildZoneRings(zone, geomById, drawingFactorById));
}

/** Signed ring-pair intersection area between two ring sets (meters²), clamped ≥ 0. */
export function ringsIntersectionAreaM2(A: TopoRing[], B: TopoRing[]): number {
  let total = 0;
  for (const ra of A) {
    for (const rb of B) {
      total += ra.sign * rb.sign * intersectPolygons(ra.points, rb.points).areaM2;
    }
  }
  return Math.max(0, total);
}

export function zonesExactOverlapM2(
  zoneA: Zone,
  zoneB: Zone,
  geomById: ReadonlyMap<string, EntityGeometry>,
  drawingFactorById?: ReadonlyMap<string, number>
): number {
  const ringsA = buildZoneRings(zoneA, geomById, drawingFactorById);
  const ringsB = buildZoneRings(zoneB, geomById, drawingFactorById);
  if (ringsA.length === 0 || ringsB.length === 0) return 0;
  return ringsIntersectionAreaM2(ringsA, ringsB);
}

// ---------------------------------------------------------------------------
// Shared boundaries & distances
// ---------------------------------------------------------------------------

function segmentsIntersectOrTouch(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const ts: number[] = [];
  splitParams(a1, a2, b1, b2, ts);
  if (ts.length > 0) return true;
  // Collinear equal-length overlaps yield no interior split param; catch any
  // endpoint lying on the other segment (touching / overlapping outlines).
  return (
    pointOnSegment(a1, b1, b2) ||
    pointOnSegment(a2, b1, b2) ||
    pointOnSegment(b1, a1, a2) ||
    pointOnSegment(b2, a1, a2)
  );
}

function segSegDistance(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): number {
  if (segmentsIntersectOrTouch(a1, a2, b1, b2)) return 0;
  return Math.min(
    pointSegDistance(a1, b1, b2),
    pointSegDistance(a2, b1, b2),
    pointSegDistance(b1, a1, a2),
    pointSegDistance(b2, a1, a2)
  );
}

/** Collinear overlap sub-segment of edge a covered by edge b (within tolerance), or null. */
function collinearOverlap(
  a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, tolDistM: number
): DirectedSeg | null {
  const ax = a2.x - a1.x, ay = a2.y - a1.y;
  const lenA = Math.hypot(ax, ay);
  const bx = b2.x - b1.x, by = b2.y - b1.y;
  const lenB = Math.hypot(bx, by);
  if (lenA <= PARAM_TOL || lenB <= PARAM_TOL) return null;
  const sin = Math.abs((ax * by - ay * bx) / (lenA * lenB));
  if (sin > 0.02) return null;
  if (pointSegDistance(b1, a1, a2) > tolDistM || pointSegDistance(b2, a1, a2) > tolDistM) return null;
  const ux = ax / lenA, uy = ay / lenA;
  const s1 = (b1.x - a1.x) * ux + (b1.y - a1.y) * uy;
  const s2 = (b2.x - a1.x) * ux + (b2.y - a1.y) * uy;
  const lo = Math.max(0, Math.min(s1, s2));
  const hi = Math.min(lenA, Math.max(s1, s2));
  if (hi - lo <= 1e-9) return null;
  return {
    from: { x: a1.x + ux * lo, y: a1.y + uy * lo },
    to: { x: a1.x + ux * hi, y: a1.y + uy * hi },
  };
}

export interface SharedBoundaryResult {
  lengthM: number;
  segments: Array<[Point2D, Point2D]>;
}

/** Coincident (collinear-overlapping) boundary length between two ring sets. */
export function ringsSharedBoundary(A: TopoRing[], B: TopoRing[], tolDistM = 0.02): SharedBoundaryResult {
  const segments: Array<[Point2D, Point2D]> = [];
  let lengthM = 0;
  for (const ra of A) {
    for (let i = 0; i < ra.points.length; i++) {
      const a1 = ra.points[i];
      const a2 = ra.points[(i + 1) % ra.points.length];
      for (const rb of B) {
        for (let j = 0; j < rb.points.length; j++) {
          const ov = collinearOverlap(a1, a2, rb.points[j], rb.points[(j + 1) % rb.points.length], tolDistM);
          if (ov) {
            segments.push([ov.from, ov.to]);
            lengthM += dist(ov.from, ov.to);
          }
        }
      }
    }
  }
  return { lengthM, segments };
}

/** Minimum distance (m) between two ring sets; 0 when outlines touch/cross. */
export function ringsMinDistanceM(A: TopoRing[], B: TopoRing[]): number {
  let best = Infinity;
  for (const ra of A) {
    for (const rb of B) {
      // Cheap bbox reject for this ring pair.
      const bbA = ringsBBox([ra]);
      const bbB = ringsBBox([rb]);
      const gapX = Math.max(bbA.minX - bbB.maxX, bbB.minX - bbA.maxX, 0);
      const gapY = Math.max(bbA.minY - bbB.maxY, bbB.minY - bbA.maxY, 0);
      if (Math.hypot(gapX, gapY) >= best) continue;
      for (let i = 0; i < ra.points.length; i++) {
        const a1 = ra.points[i];
        const a2 = ra.points[(i + 1) % ra.points.length];
        for (let j = 0; j < rb.points.length; j++) {
          const d = segSegDistance(a1, a2, rb.points[j], rb.points[(j + 1) % rb.points.length]);
          if (d < best) best = d;
          if (best <= PARAM_TOL) return 0;
        }
      }
    }
  }
  return Number.isFinite(best) ? best : Infinity;
}

// ---------------------------------------------------------------------------
// Polyline traversal (exact interior hit)
// ---------------------------------------------------------------------------

export function pointInsideRings(p: Point2D, rings: TopoRing[]): boolean {
  let inOuter = false;
  for (const r of rings) {
    if (r.sign === 1 && pointInPolygon(p, r.points)) inOuter = true;
    if (r.sign === -1 && pointInPolygon(p, r.points)) return false;
  }
  return inOuter;
}

/**
 * First point where a polyline runs through the INTERIOR of a ring set
 * (metrics), or null. Splits every polyline segment at all ring-edge
 * intersections, then tests each sub-segment midpoint — so clipping a corner
 * counts, while grazing along a boundary does not.
 */
export function findPolylineInteriorHit(points: Point2D[], rings: TopoRing[]): Point2D | null {
  if (points.length < 2 || rings.length === 0) return null;
  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const ts: number[] = [0, 1];
    for (const r of rings) {
      for (let j = 0; j < r.points.length; j++) {
        splitParams(p1, p2, r.points[j], r.points[(j + 1) % r.points.length], ts);
      }
    }
    const uniq = uniqueSortedTs(ts);
    for (let k = 0; k < uniq.length - 1; k++) {
      const t0 = uniq[k], t1 = uniq[k + 1];
      if (t1 - t0 <= PARAM_TOL) continue;
      const tm = (t0 + t1) / 2;
      const mid = { x: p1.x + (p2.x - p1.x) * tm, y: p1.y + (p2.y - p1.y) * tm };
      if (pointOnPolygonBoundary(mid, rings.flatMap((r) => r.points))) continue;
      if (pointInsideRings(mid, rings)) return mid;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Project-level coverage analysis
// ---------------------------------------------------------------------------

export interface TopoPairOverlap {
  zoneAId: string;
  zoneBId: string;
  levelId: string;
  overlapM2: number;
  /** Share of the smaller zone's exact area, 0..1. */
  pctOfSmaller: number;
  pctOfA: number;
  pctOfB: number;
  centroid: Point2D | null;
  /** Footprint loops of the overlap (outer shells), meters. */
  polygons: Point2D[][];
  /** Overlap below significance: likely a sliver / drafting residue. */
  isSliver: boolean;
}

export interface TopoSharedBoundary {
  zoneAId: string;
  zoneBId: string;
  levelId: string;
  sharedLengthM: number;
  minDistanceM: number;
  segments: Array<[Point2D, Point2D]>;
}

export interface TopoZoneStatus {
  zoneId: string;
  levelId: string;
  exactAreaM2: number;
  declaredAreaM2: number;
  totalOverlapM2: number;
  overlapCount: number;
  sharedBoundaryLengthM: number;
  neighborZoneIds: string[];
}

export interface TopoLevelSummary {
  levelId: string;
  zoneCount: number;
  grossAreaM2: number;
  overlapPairSumM2: number;
  /** Gross minus pair overlaps; exact only when no triple overlaps exist. */
  unionEstimateM2: number;
  sliverPairCount: number;
}

export interface TopoCoverageReport {
  overlaps: TopoPairOverlap[];
  sharedBoundaries: TopoSharedBoundary[];
  zoneStatus: TopoZoneStatus[];
  levels: TopoLevelSummary[];
}

export interface TopoCoverageOptions {
  levelId?: string;
  /** Pairs below this exact overlap (m²) are dropped from the report. Default 0.01. */
  minOverlapM2?: number;
  /** pctOfSmaller at/below this (and overlap ≤ minSignificantM2) counts as sliver. Default 0.01. */
  sliverRatio?: number;
  minSignificantM2?: number;
  /** Neighbours reported when outlines are within this distance (m). Default 1.5. */
  adjacencyToleranceM?: number;
  /** Skip shared-boundary / distance work (validation fast path). Default true. */
  computeSharedBoundaries?: boolean;
}

export function analyzeTopoCoverage(project: AirportProject, options: TopoCoverageOptions = {}): TopoCoverageReport {
  const minOverlapM2 = options.minOverlapM2 ?? 0.01;
  const sliverRatio = options.sliverRatio ?? 0.01;
  const minSignificantM2 = options.minSignificantM2 ?? 0.5;
  const adjacencyToleranceM = options.adjacencyToleranceM ?? 1.5;
  const withShared = options.computeSharedBoundaries ?? true;

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const factorByDrawing = new Map(project.drawings.map((d) => [d.id, d.unitToMetersFactor]));
  const zones = options.levelId ? project.zones.filter((z) => z.levelId === options.levelId) : project.zones;

  interface ZoneTopo { zone: Zone; rings: TopoRing[]; bbox: BoundingBox; areaM2: number }
  const entries: ZoneTopo[] = [];
  const statusById = new Map<string, TopoZoneStatus>();
  for (const z of zones) {
    const rings = buildZoneRings(z, geomById, factorByDrawing);
    const areaM2 = ringsAreaM2(rings);
    entries.push({ zone: z, rings, bbox: ringsBBox(rings), areaM2 });
    statusById.set(z.id, {
      zoneId: z.id,
      levelId: z.levelId,
      exactAreaM2: areaM2,
      declaredAreaM2: z.areaMeters2,
      totalOverlapM2: 0,
      overlapCount: 0,
      sharedBoundaryLengthM: 0,
      neighborZoneIds: [],
    });
  }

  const overlaps: TopoPairOverlap[] = [];
  const sharedBoundaries: TopoSharedBoundary[] = [];

  const byLevel = new Map<string, ZoneTopo[]>();
  for (const e of entries) {
    const list = byLevel.get(e.zone.levelId) ?? [];
    list.push(e);
    byLevel.set(e.zone.levelId, list);
  }

  const expandBudget = withShared ? adjacencyToleranceM : 0;
  for (const [levelId, list] of byLevel) {
    const idx = new SpatialIndex(25);
    idx.build(list.map((e) => ({ id: e.zone.id, bbox: e.bbox })));
    const entryById = new Map(list.map((e) => [e.zone.id, e]));
    const seen = new Set<string>();
    for (const a of list) {
      if (a.rings.length === 0) continue;
      const near = idx.queryBBox(a.bbox, expandBudget);
      for (const cand of near) {
        if (cand.id === a.zone.id) continue;
        const pairKey = [a.zone.id, cand.id].sort().join('|');
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const b = entryById.get(cand.id);
        if (!b || b.rings.length === 0) continue;

        // Exact overlap: signed ring pairs; loops collected from outer shells.
        let overlapM2 = 0;
        const polygons: Point2D[][] = [];
        for (const ra of a.rings) {
          for (const rb of b.rings) {
            const inter = intersectPolygons(ra.points, rb.points);
            overlapM2 += ra.sign * rb.sign * inter.areaM2;
            if (ra.sign === 1 && rb.sign === 1) polygons.push(...inter.polygons);
          }
        }
        overlapM2 = Math.max(0, overlapM2);

        if (overlapM2 > minOverlapM2) {
          const minArea = Math.min(a.areaM2, b.areaM2);
          const pctOfSmaller = minArea > 1e-9 ? overlapM2 / minArea : 0;
          let centroid: Point2D | null = null;
          if (polygons.length > 0) {
            let cx = 0, cy = 0, wSum = 0;
            for (const poly of polygons) {
              const w = polygonArea(poly);
              let px = 0, py = 0;
              for (const p of poly) { px += p.x; py += p.y; }
              if (poly.length > 0 && w > 0) {
                cx += (px / poly.length) * w;
                cy += (py / poly.length) * w;
                wSum += w;
              }
            }
            if (wSum > 0) centroid = { x: cx / wSum, y: cy / wSum };
          }
          // Sliver = negligible share, tiny absolute area, or a thin strip
          // (estimated width = overlap / longest side of the smaller zone).
          const smaller = a.areaM2 <= b.areaM2 ? a : b;
          const maxDimSmaller = Math.max(smaller.bbox.maxX - smaller.bbox.minX, smaller.bbox.maxY - smaller.bbox.minY, 1e-9);
          const estimatedWidthM = overlapM2 / maxDimSmaller;
          const isSliver = pctOfSmaller <= sliverRatio || overlapM2 <= minSignificantM2 || estimatedWidthM < 0.75;
          overlaps.push({
            zoneAId: a.zone.id,
            zoneBId: b.zone.id,
            levelId,
            overlapM2,
            pctOfSmaller,
            pctOfA: a.areaM2 > 1e-9 ? overlapM2 / a.areaM2 : 0,
            pctOfB: b.areaM2 > 1e-9 ? overlapM2 / b.areaM2 : 0,
            centroid,
            polygons,
            isSliver,
          });
          const sa = statusById.get(a.zone.id)!;
          const sb = statusById.get(b.zone.id)!;
          sa.totalOverlapM2 += overlapM2; sa.overlapCount += 1;
          sb.totalOverlapM2 += overlapM2; sb.overlapCount += 1;
        }

        if (withShared) {
          const shared = ringsSharedBoundary(a.rings, b.rings);
          const minDistanceM = shared.lengthM > 1e-9 ? 0 : ringsMinDistanceM(a.rings, b.rings);
          if (shared.lengthM >= 0.05 || minDistanceM <= adjacencyToleranceM) {
            sharedBoundaries.push({
              zoneAId: a.zone.id,
              zoneBId: b.zone.id,
              levelId,
              sharedLengthM: shared.lengthM,
              minDistanceM,
              segments: shared.segments,
            });
            const sa = statusById.get(a.zone.id)!;
            const sb = statusById.get(b.zone.id)!;
            sa.sharedBoundaryLengthM += shared.lengthM;
            sb.sharedBoundaryLengthM += shared.lengthM;
            if (!sa.neighborZoneIds.includes(b.zone.id)) sa.neighborZoneIds.push(b.zone.id);
            if (!sb.neighborZoneIds.includes(a.zone.id)) sb.neighborZoneIds.push(a.zone.id);
          }
        }
      }
    }
  }

  overlaps.sort((x, y) => y.overlapM2 - x.overlapM2);

  const levels: TopoLevelSummary[] = [];
  for (const [levelId, list] of byLevel) {
    const grossAreaM2 = list.reduce((s, e) => s + e.areaM2, 0);
    const levelOverlaps = overlaps.filter((o) => o.levelId === levelId);
    const overlapPairSumM2 = levelOverlaps.reduce((s, o) => s + o.overlapM2, 0);
    levels.push({
      levelId,
      zoneCount: list.length,
      grossAreaM2,
      overlapPairSumM2,
      unionEstimateM2: Math.max(0, grossAreaM2 - overlapPairSumM2),
      sliverPairCount: levelOverlaps.filter((o) => o.isSliver).length,
    });
  }
  levels.sort((a, b) => a.levelId.localeCompare(b.levelId));

  return {
    overlaps,
    sharedBoundaries,
    zoneStatus: entries.map((e) => statusById.get(e.zone.id)!),
    levels,
  };
}

// ---------------------------------------------------------------------------
// Small exported geometry helpers (Openings engine & canvas glyphs)
// ---------------------------------------------------------------------------

/** Closest point to `p` on segment a→b. */
export function closestPointOnSegment(p: Point2D, a: Point2D, b: Point2D): Point2D {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= PARAM_TOL) return { x: a.x, y: a.y };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Distance from a point to a segment (meters). */
export function pointToSegmentDistanceM(p: Point2D, a: Point2D, b: Point2D): number {
  return pointSegDistance(p, a, b);
}

/** Minimum distance from a point to any ring outline (meters); Infinity when no rings. */
export function ringsOutlineDistanceM(p: Point2D, rings: TopoRing[]): number {
  let best = Infinity;
  for (const r of rings) {
    for (let i = 0; i < r.points.length; i++) {
      const d = pointSegDistance(p, r.points[i], r.points[(i + 1) % r.points.length]);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * First intersection point of segments a→b and c→d (crossing, touch, or the
 * nearest end of a collinear overlap), or null when they do not meet.
 */
export function segmentIntersectionPoint(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): Point2D | null {
  const ts: number[] = [];
  splitParams(a1, a2, b1, b2, ts);
  if (ts.length > 0) {
    const t = Math.min(...ts);
    return { x: a1.x + (a2.x - a1.x) * t, y: a1.y + (a2.y - a1.y) * t };
  }
  const overlap = collinearOverlap(a1, a2, b1, b2, 0.02);
  if (overlap) {
    return { x: (overlap.from.x + overlap.to.x) / 2, y: (overlap.from.y + overlap.to.y) / 2 };
  }
  return null;
}
