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
import { contourToSampledPolygon, pointInRawGeometry } from './geometryEngine';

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
