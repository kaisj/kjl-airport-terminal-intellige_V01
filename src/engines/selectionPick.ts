/**
 * Selection Pick Stack — "cyclage de sélection" (façon AutoCAD SELECTIONCYCLING).
 *
 * Quand plusieurs objets se superposent au même point (zones, segments,
 * nœuds, équipements BHS, lignes de flux, anomalies, géométries CAD
 * d'arrière-plan importées sur différentes couches), un clic ordinaire ne
 * peut sélectionner que l'objet du dessus. Ce moteur calcule donc, pour un
 * point WCS donné, la pile complète des objets touchés — ordonnée du plus
 * récent (premier plan) au plus ancien (arrière-plan), exactement dans
 * l'ordre de peinture du SVG — puis fait cycler la sélection dans cette
 * pile avec la touche Tab (Maj+Tab pour revenir en arrière).
 *
 * Fonctions pures, sans dépendance UI : testables unitairement.
 */
import type {
  AirportProject,
  CirculationNode,
  CirculationSegment,
  DrawnFlowLine,
  EntityGeometry,
  Equipment,
  LayerVisibilityState,
  Point2D,
  Zone,
} from '../schema/types';
import { contourToSampledPolygon, pointInPolygon, pointInRawGeometry } from './geometryEngine';

export type PickKind = 'ISSUE' | 'NODE' | 'FLOW_LINE' | 'EQUIPMENT' | 'SEGMENT' | 'ZONE' | 'GEOMETRY';

export interface PickTarget {
  kind: PickKind;
  id: string;
}

export function pickTargetKey(t: { kind: string; id: string }): string {
  return `${t.kind}:${t.id}`;
}

function sanitizeTolerance(toleranceMeters: number): number {
  return Number.isFinite(toleranceMeters) && toleranceMeters > 0 ? toleranceMeters : 1;
}

/** Distance euclidienne d'un point à un segment [a, b] (mètres WCS). */
export function distancePointToSegment(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(pt.x - a.x, pt.y - a.y);
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

/** Distance minimale d'un point à une polyligne (optionnellement fermée). */
export function distancePointToPolyline(pt: Point2D, pts: Point2D[], closed = false): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y);
  let min = Infinity;
  const segCount = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    const d = distancePointToSegment(pt, pts[i], pts[(i + 1) % pts.length]);
    if (d < min) min = d;
  }
  return min;
}

function bboxContainsPoint(pt: Point2D, bbox: EntityGeometry['bbox'], pad: number): boolean {
  return (
    Number.isFinite(bbox.minX) && Number.isFinite(bbox.minY) &&
    Number.isFinite(bbox.maxX) && Number.isFinite(bbox.maxY) &&
    pt.x >= bbox.minX - pad && pt.x <= bbox.maxX + pad &&
    pt.y >= bbox.minY - pad && pt.y <= bbox.maxY + pad
  );
}

/** Distance du point au contour (échantillonné, arcs bulge inclus) d'une géométrie. */
export function geometryOutlineDistance(pt: Point2D, geom: EntityGeometry): number {
  const raw = geom.rawGeometry;
  if (raw.kind === 'Circle') {
    return Math.abs(Math.hypot(pt.x - raw.center.x, pt.y - raw.center.y) - raw.radius);
  }
  if (raw.kind === 'Ellipse') {
    const pts: Point2D[] = [];
    const cosR = Math.cos(raw.rotationRad);
    const sinR = Math.sin(raw.rotationRad);
    const steps = 48;
    for (let i = 0; i < steps; i++) {
      const t = (i / steps) * Math.PI * 2;
      const lx = raw.majorRadius * Math.cos(t);
      const ly = raw.minorRadius * Math.sin(t);
      pts.push({ x: raw.center.x + lx * cosR - ly * sinR, y: raw.center.y + lx * sinR + ly * cosR });
    }
    return distancePointToPolyline(pt, pts, true);
  }
  if (raw.kind === 'Polyline') {
    const pts = contourToSampledPolygon({ closed: raw.closed, vertices: raw.vertices });
    return distancePointToPolyline(pt, pts, raw.closed);
  }
  let min = Infinity;
  for (const contour of raw.contours) {
    const pts = contourToSampledPolygon(contour);
    const d = distancePointToPolyline(pt, pts, contour.closed);
    if (d < min) min = d;
  }
  return min;
}

/**
 * Un point « touche » une géométrie si :
 *  - il est à l'intérieur de la forme fermée (remplissage), ou
 *  - il est à moins de `toleranceMeters` du contour/trait (entités ouvertes :
 *    lignes, polylignes ouvertes, arcs — cas typique des couches DWG/DXF).
 * La bbox élargie de la tolérance filtre d'abord la grande majorité des
 * entités d'un plan importé dense.
 */
export function pointHitsGeometry(pt: Point2D, geom: EntityGeometry, toleranceMeters: number): boolean {
  const tol = sanitizeTolerance(toleranceMeters);
  if (!bboxContainsPoint(pt, geom.bbox, tol)) return false;
  if (pointInRawGeometry(pt, geom.rawGeometry)) return true;
  return geometryOutlineDistance(pt, geom) <= tol;
}

/** Empreinte rectangulaire tournée d'un équipement BHS (même convention SVG que le rendu). */
export function pointHitsEquipment(pt: Point2D, eq: Equipment, toleranceMeters: number): boolean {
  const tol = sanitizeTolerance(toleranceMeters);
  const vx = pt.x - eq.position.x;
  const vySvg = -pt.y + eq.position.y; // repère SVG : y inversé
  const rad = (eq.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = cos * vx + sin * vySvg;
  const lySvg = -sin * vx + cos * vySvg;
  return Math.abs(lx) <= eq.lengthM / 2 + tol && Math.abs(lySvg) <= eq.widthM / 2 + tol;
}

export interface CollectPickStackOptions {
  /** Point WCS testé (dernier clic ou position du curseur). */
  point: Point2D;
  /** Tolérance de touché en mètres (convertie depuis ~10 px écran côté UI). */
  toleranceMeters: number;
  activeLevelId: string;
  visibility: LayerVisibilityState;
  /** Collections déjà filtrées par niveau/scénario par l'appelant (optionnel). */
  zones?: Zone[];
  segments?: CirculationSegment[];
  equipment?: Equipment[];
  nodes?: CirculationNode[];
  flowLines?: DrawnFlowLine[];
  nodeById?: Map<string, CirculationNode>;
  geomById?: Map<string, EntityGeometry>;
  /** Domaines réellement rendus à l'écran (landside/airside/vehicles/bhs). */
  isFlowRelevant?: (flowDomain: string) => boolean;
}

/**
 * Pile des objets touchés au point, du premier plan vers l'arrière-plan —
 * l'inverse exact de l'ordre de peinture SVG du PlanCanvas :
 * anomalies > nœuds > lignes de flux > équipements > segments > zones >
 * géométries CAD d'arrière-plan. Dans chaque famille, le dernier rendu
 * (dessus) passe en premier. Les familles masquées par les réglages de
 * visibilité sont exclues : on ne cycle jamais vers un objet invisible.
 */
export function collectPickStackAtPoint(project: AirportProject, opts: CollectPickStackOptions): PickTarget[] {
  const pt = opts.point;
  const tol = sanitizeTolerance(opts.toleranceMeters);
  const levelId = opts.activeLevelId;
  const vis = opts.visibility;
  const stack: PickTarget[] = [];

  const nodeById = opts.nodeById ?? new Map(project.nodes.map((n) => [n.id, n]));
  const geomById = opts.geomById ?? new Map(project.geometries.map((g) => [g.id, g]));

  // 1) Anomalies / conflits (rendues en dernier = premier plan)
  if (vis.anomalies) {
    const issues = project.validationIssues.filter(
      (i) => i.status === 'OPEN' && i.levelId === levelId && i.locationWcs
    );
    for (let i = issues.length - 1; i >= 0; i--) {
      const loc = issues[i].locationWcs!;
      if (Math.hypot(pt.x - loc.x, pt.y - loc.y) <= Math.max(3.1, tol)) {
        stack.push({ kind: 'ISSUE', id: issues[i].id });
      }
    }
  }

  // 2) Nœuds de circulation (rayon rendu 1.55–2.4 m)
  const nodes = (opts.nodes ?? project.nodes).filter((n) => n.levelId === levelId);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (Math.hypot(pt.x - n.position.x, pt.y - n.position.y) <= Math.max(2.4, tol)) {
      stack.push({ kind: 'NODE', id: n.id });
    }
  }

  // 3) Lignes de flux dessinées (zone de touché transparente rendue large)
  const flowLines = (opts.flowLines ?? project.drawnFlowLines ?? []).filter((fl) => fl.levelId === levelId && fl.visible);
  for (let i = flowLines.length - 1; i >= 0; i--) {
    const fl = flowLines[i];
    if (fl.points.length < 2) continue;
    const hitHalfWidth = Math.max(4.5, Math.max(0.55, fl.width) * 3) / 2;
    if (distancePointToPolyline(pt, fl.points) <= Math.max(hitHalfWidth, tol)) {
      stack.push({ kind: 'FLOW_LINE', id: fl.id });
    }
  }

  // 4) Équipements BHS
  if (vis.equipment) {
    const equipment = (opts.equipment ?? project.equipment).filter((e) => e.levelId === levelId);
    for (let i = equipment.length - 1; i >= 0; i--) {
      if (pointHitsEquipment(pt, equipment[i], tol)) {
        stack.push({ kind: 'EQUIPMENT', id: equipment[i].id });
      }
    }
  }

  // 5) Segments de circulation (trait transparent de touché : 3.5 m de large)
  const segments = (opts.segments ?? project.segments)
    .filter((s) => s.levelId === levelId && !s.isVerticalTransition)
    .filter((s) => (opts.isFlowRelevant ? opts.isFlowRelevant(s.flowDomain) : true));
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const from = nodeById.get(seg.fromNodeId);
    const to = nodeById.get(seg.toNodeId);
    if (!from || !to) continue;
    const pts: Point2D[] = [from.position, ...(seg.waypoints ?? []), to.position];
    if (distancePointToPolyline(pt, pts) <= Math.max(1.75, tol)) {
      stack.push({ kind: 'SEGMENT', id: seg.id });
    }
  }

  // 6) Zones fonctionnelles (rendues par remplissage de leurs géométries)
  if (vis.functionalZoning || vis.constructionZones || vis.heatmap) {
    const zones = (opts.zones ?? project.zones).filter((z) => z.levelId === levelId);
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      const hit = z.geometryRefs.some((ref) => {
        const g = geomById.get(ref);
        return g ? pointHitsGeometry(pt, g, tol) : false;
      });
      if (hit) stack.push({ kind: 'ZONE', id: z.id });
    }
  }

  // 7) Géométries CAD d'arrière-plan (couches DWG/DXF non rattachées à une
  //    zone) — tout au fond de la pile, mais désormais sélectionnables et
  //    atteignables au Tab quand une zone/segment les recouvre.
  if (vis.dwgGeometry) {
    const zoneGeomIds = new Set(project.zones.flatMap((z) => z.geometryRefs));
    const bgGeoms = project.geometries.filter((g) => g.levelId === levelId && !zoneGeomIds.has(g.id));
    for (let i = bgGeoms.length - 1; i >= 0; i--) {
      if (pointHitsGeometry(pt, bgGeoms[i], tol)) {
        stack.push({ kind: 'GEOMETRY', id: bgGeoms[i].id });
      }
    }
  }

  return stack;
}

/**
 * Candidat suivant dans la pile (direction +1 = Tab, -1 = Maj+Tab), avec
 * retournement aux extrémités. Si la sélection courante n'est pas dans la
 * pile, Tab démarre sur le premier plan, Maj+Tab sur l'arrière-plan.
 */
export function cyclePickTarget<T extends { kind: string; id: string }>(
  candidates: T[],
  current: T | null | undefined,
  direction: 1 | -1
): T | null {
  if (candidates.length === 0) return null;
  const dir = direction < 0 ? -1 : 1;
  const idx = current ? candidates.findIndex((c) => c.kind === current.kind && c.id === current.id) : -1;
  const nextIdx = idx >= 0
    ? (idx + dir + candidates.length) % candidates.length
    : (dir > 0 ? 0 : candidates.length - 1);
  return candidates[nextIdx];
}

// ---------------------------------------------------------------------------
// Sélection par fenêtre (façon AutoCAD) : glisser gauche→droite = fenêtre
// « inclus » (seuls les objets entièrement contenus), droite→gauche =
// fenêtre « croisement » (tout objet touché par la fenêtre). Ctrl+A réutilise
// la même collecte avec un rectangle couvrant tout le niveau.
// ---------------------------------------------------------------------------

export type WindowSelectMode = 'IN' | 'CROSS';

export interface WindowRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function normalizeWindowRect(a: Point2D, b: Point2D): WindowRect {
  return {
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

function pointInRect(pt: Point2D, rect: WindowRect): boolean {
  return pt.x >= rect.minX && pt.x <= rect.maxX && pt.y >= rect.minY && pt.y <= rect.maxY;
}

function bboxInsideRect(bbox: EntityGeometry['bbox'], rect: WindowRect): boolean {
  return (
    Number.isFinite(bbox.minX) && Number.isFinite(bbox.minY) &&
    Number.isFinite(bbox.maxX) && Number.isFinite(bbox.maxY) &&
    bbox.minX >= rect.minX && bbox.minY >= rect.minY &&
    bbox.maxX <= rect.maxX && bbox.maxY <= rect.maxY
  );
}

function bboxOverlapsRect(bbox: EntityGeometry['bbox'], rect: WindowRect): boolean {
  return !(
    bbox.maxX < rect.minX || bbox.minX > rect.maxX ||
    bbox.maxY < rect.minY || bbox.minY > rect.maxY
  );
}

function crossZ(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function onSegmentInclusive(a: Point2D, p: Point2D, b: Point2D): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - 1e-9 && p.x <= Math.max(a.x, b.x) + 1e-9 &&
    p.y >= Math.min(a.y, b.y) - 1e-9 && p.y <= Math.max(a.y, b.y) + 1e-9
  );
}

/** Intersection de segments inclusive (chevauchements et contacts comptent). */
function segmentsIntersect(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): boolean {
  const d1 = crossZ(p3, p4, p1);
  const d2 = crossZ(p3, p4, p2);
  const d3 = crossZ(p1, p2, p3);
  const d4 = crossZ(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (Math.abs(d1) < 1e-12 && onSegmentInclusive(p3, p1, p4)) return true;
  if (Math.abs(d2) < 1e-12 && onSegmentInclusive(p3, p2, p4)) return true;
  if (Math.abs(d3) < 1e-12 && onSegmentInclusive(p1, p3, p2)) return true;
  if (Math.abs(d4) < 1e-12 && onSegmentInclusive(p1, p4, p2)) return true;
  return false;
}

function segmentIntersectsRect(a: Point2D, b: Point2D, rect: WindowRect): boolean {
  if (pointInRect(a, rect) || pointInRect(b, rect)) return true;
  const corners: Point2D[] = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  for (let i = 0; i < 4; i++) {
    if (segmentsIntersect(a, b, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

function polylineCrossesRect(pts: Point2D[], rect: WindowRect, closed: boolean): boolean {
  if (pts.length === 0) return false;
  if (pts.length === 1) return pointInRect(pts[0], rect);
  if (pts.some((p) => pointInRect(p, rect))) return true;
  const segCount = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    if (segmentIntersectsRect(pts[i], pts[(i + 1) % pts.length], rect)) return true;
  }
  // Fenêtre entièrement à l'intérieur d'un polygone fermé.
  if (closed) {
    const corners: Point2D[] = [
      { x: rect.minX, y: rect.minY },
      { x: rect.maxX, y: rect.minY },
      { x: rect.maxX, y: rect.maxY },
      { x: rect.minX, y: rect.maxY },
    ];
    if (corners.some((c) => pointInPolygon(c, pts))) return true;
  }
  return false;
}

interface SampledPoly {
  pts: Point2D[];
  closed: boolean;
  isHole: boolean;
}

function rawGeometryPolygons(geom: EntityGeometry): SampledPoly[] {
  const raw = geom.rawGeometry;
  if (raw.kind === 'Circle') {
    const pts: Point2D[] = [];
    for (let i = 0; i < 48; i++) {
      const t = (i / 48) * Math.PI * 2;
      pts.push({ x: raw.center.x + raw.radius * Math.cos(t), y: raw.center.y + raw.radius * Math.sin(t) });
    }
    return [{ pts, closed: true, isHole: false }];
  }
  if (raw.kind === 'Ellipse') {
    const pts: Point2D[] = [];
    const cosR = Math.cos(raw.rotationRad);
    const sinR = Math.sin(raw.rotationRad);
    for (let i = 0; i < 48; i++) {
      const t = (i / 48) * Math.PI * 2;
      const lx = raw.majorRadius * Math.cos(t);
      const ly = raw.minorRadius * Math.sin(t);
      pts.push({ x: raw.center.x + lx * cosR - ly * sinR, y: raw.center.y + lx * sinR + ly * cosR });
    }
    return [{ pts, closed: true, isHole: false }];
  }
  if (raw.kind === 'Polyline') {
    return [{ pts: contourToSampledPolygon({ closed: raw.closed, vertices: raw.vertices }), closed: raw.closed, isHole: false }];
  }
  return raw.contours.map((c) => ({
    pts: contourToSampledPolygon(c),
    closed: c.closed,
    isHole: !!c.isHole,
  }));
}

function geometryCrossesWindow(geom: EntityGeometry, rect: WindowRect): boolean {
  if (!bboxOverlapsRect(geom.bbox, rect)) return false;
  for (const poly of rawGeometryPolygons(geom)) {
    if (poly.isHole) continue;
    if (polylineCrossesRect(poly.pts, rect, poly.closed)) return true;
  }
  // Coin de fenêtre dans la matière (formes fermées avec trous, etc.).
  const corners: Point2D[] = [
    { x: rect.minX, y: rect.minY },
    { x: rect.maxX, y: rect.minY },
    { x: rect.maxX, y: rect.maxY },
    { x: rect.minX, y: rect.maxY },
  ];
  return corners.some((c) => pointInRawGeometry(c, geom.rawGeometry));
}

function equipmentCorners(eq: Equipment): Point2D[] {
  const rad = (eq.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hl = eq.lengthM / 2;
  const hw = eq.widthM / 2;
  const locals: Array<[number, number]> = [[hl, hw], [hl, -hw], [-hl, -hw], [-hl, hw]];
  return locals.map(([lx, lySvg]) => {
    const vx = cos * lx - sin * lySvg;
    const vySvg = sin * lx + cos * lySvg;
    return { x: eq.position.x + vx, y: eq.position.y - vySvg };
  });
}

export interface CollectWindowOptions {
  rect: WindowRect;
  mode: WindowSelectMode;
  activeLevelId: string;
  visibility: LayerVisibilityState;
  zones?: Zone[];
  segments?: CirculationSegment[];
  equipment?: Equipment[];
  nodes?: CirculationNode[];
  flowLines?: DrawnFlowLine[];
  nodeById?: Map<string, CirculationNode>;
  geomById?: Map<string, EntityGeometry>;
  isFlowRelevant?: (flowDomain: string) => boolean;
}

/**
 * Objets sélectionnés par une fenêtre de sélection sur le niveau actif,
 * dans le même ordre premier-plan → arrière-plan que la pile de Tab.
 * Mode IN : entièrement contenus ; mode CROSS : touchés/croisés.
 * Les familles masquées par la visibilité sont exclues, comme au Tab.
 */
export function collectSelectionInWindow(project: AirportProject, opts: CollectWindowOptions): PickTarget[] {
  const { rect, mode, activeLevelId: levelId, visibility: vis } = opts;
  const inside = mode === 'IN';
  const stack: PickTarget[] = [];
  const nodeById = opts.nodeById ?? new Map(project.nodes.map((n) => [n.id, n]));
  const geomById = opts.geomById ?? new Map(project.geometries.map((g) => [g.id, g]));

  if (vis.anomalies) {
    const issues = project.validationIssues.filter(
      (i) => i.status === 'OPEN' && i.levelId === levelId && i.locationWcs
    );
    for (let i = issues.length - 1; i >= 0; i--) {
      if (pointInRect(issues[i].locationWcs!, rect)) stack.push({ kind: 'ISSUE', id: issues[i].id });
    }
  }

  const nodes = (opts.nodes ?? project.nodes).filter((n) => n.levelId === levelId);
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (pointInRect(nodes[i].position, rect)) stack.push({ kind: 'NODE', id: nodes[i].id });
  }

  const flowLines = (opts.flowLines ?? project.drawnFlowLines ?? []).filter((fl) => fl.levelId === levelId && fl.visible);
  for (let i = flowLines.length - 1; i >= 0; i--) {
    const fl = flowLines[i];
    if (fl.points.length < 2) continue;
    const hit = inside
      ? fl.points.every((p) => pointInRect(p, rect))
      : polylineCrossesRect(fl.points, rect, false);
    if (hit) stack.push({ kind: 'FLOW_LINE', id: fl.id });
  }

  if (vis.equipment) {
    const equipment = (opts.equipment ?? project.equipment).filter((e) => e.levelId === levelId);
    for (let i = equipment.length - 1; i >= 0; i--) {
      const corners = equipmentCorners(equipment[i]);
      const hit = inside
        ? corners.every((c) => pointInRect(c, rect))
        : polylineCrossesRect(corners, rect, true);
      if (hit) stack.push({ kind: 'EQUIPMENT', id: equipment[i].id });
    }
  }

  const segments = (opts.segments ?? project.segments)
    .filter((s) => s.levelId === levelId && !s.isVerticalTransition)
    .filter((s) => (opts.isFlowRelevant ? opts.isFlowRelevant(s.flowDomain) : true));
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    const from = nodeById.get(seg.fromNodeId);
    const to = nodeById.get(seg.toNodeId);
    if (!from || !to) continue;
    const pts: Point2D[] = [from.position, ...(seg.waypoints ?? []), to.position];
    const hit = inside
      ? pts.every((p) => pointInRect(p, rect))
      : polylineCrossesRect(pts, rect, false);
    if (hit) stack.push({ kind: 'SEGMENT', id: seg.id });
  }

  if (vis.functionalZoning || vis.constructionZones || vis.heatmap) {
    const zones = (opts.zones ?? project.zones).filter((z) => z.levelId === levelId);
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      const geoms = z.geometryRefs
        .map((ref) => geomById.get(ref))
        .filter((g): g is EntityGeometry => !!g);
      if (geoms.length === 0) continue;
      const hit = inside
        ? geoms.every((g) => bboxInsideRect(g.bbox, rect))
        : geoms.some((g) => geometryCrossesWindow(g, rect));
      if (hit) stack.push({ kind: 'ZONE', id: z.id });
    }
  }

  if (vis.dwgGeometry) {
    const zoneGeomIds = new Set(project.zones.flatMap((z) => z.geometryRefs));
    const bgGeoms = project.geometries.filter((g) => g.levelId === levelId && !zoneGeomIds.has(g.id));
    for (let i = bgGeoms.length - 1; i >= 0; i--) {
      const g = bgGeoms[i];
      const hit = inside ? bboxInsideRect(g.bbox, rect) : geometryCrossesWindow(g, rect);
      if (hit) stack.push({ kind: 'GEOMETRY', id: g.id });
    }
  }

  return stack;
}

/**
 * Ctrl+A : tous les objets sélectionnables du niveau actif (mêmes portes de
 * visibilité que la fenêtre). Implémenté comme une fenêtre IN couvrant
 * l'emprise complète du niveau.
 */
export function collectAllSelectableTargets(
  project: AirportProject,
  opts: Omit<CollectWindowOptions, 'rect' | 'mode'>
): PickTarget[] {
  const levelId = opts.activeLevelId;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x: number, y: number, pad = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x - pad < minX) minX = x - pad;
    if (y - pad < minY) minY = y - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y + pad > maxY) maxY = y + pad;
  };
  for (const g of project.geometries) {
    if (g.levelId !== levelId) continue;
    expand(g.bbox.minX, g.bbox.minY);
    expand(g.bbox.maxX, g.bbox.maxY);
  }
  for (const n of project.nodes) {
    if (n.levelId === levelId) expand(n.position.x, n.position.y, 3);
  }
  for (const e of opts.equipment ?? project.equipment) {
    if (e.levelId !== levelId) continue;
    const pad = Math.hypot(e.lengthM, e.widthM) / 2;
    expand(e.position.x, e.position.y, pad);
  }
  for (const fl of opts.flowLines ?? project.drawnFlowLines ?? []) {
    if (fl.levelId !== levelId || !fl.visible) continue;
    for (const p of fl.points) expand(p.x, p.y);
  }
  for (const iss of project.validationIssues) {
    if (iss.levelId === levelId && iss.locationWcs) expand(iss.locationWcs.x, iss.locationWcs.y, 4);
  }
  if (!Number.isFinite(minX)) return [];
  const rect: WindowRect = { minX: minX - 1, minY: minY - 1, maxX: maxX + 1, maxY: maxY + 1 };
  return collectSelectionInWindow(project, { ...opts, rect, mode: 'IN' });
}

/** Index du candidat suivant (même logique que cyclePickTarget, pour l'affichage « 2/5 »). */
export function nextPickIndex<T extends { kind: string; id: string }>(
  candidates: T[],
  current: T | null | undefined,
  direction: 1 | -1
): number {
  if (candidates.length === 0) return -1;
  const next = cyclePickTarget(candidates, current, direction);
  return next ? candidates.findIndex((c) => c.kind === next.kind && c.id === next.id) : -1;
}
