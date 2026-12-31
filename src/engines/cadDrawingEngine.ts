/**
 * CAD Drawing, Snapping, Animated Flow Routing & Terminal Process Presets Engine.
 * Pure TypeScript — zero UI dependencies.
 */
import type {
  AccessRestriction,
  CirculationNode,
  DrawnFlowLine,
  EntityGeometry,
  FlowArrowHead,
  FlowLineStyle,
  FlowRoutingMode,
  NodeType,
  Point2D,
  RawGeometry,
  TerminalFlowCategory,
  VerticalElementCategory,
  Zone,
} from '../schema/types';
import { analyzeRawGeometry, createEntityGeometry } from './geometryEngine';

export interface SnapSettings {
  enabled: boolean;
  gridStep: number; // 0.5, 1, 2, 5 m
  snapToGrid: boolean;
  /** Extrémités : sommets des zones et des géométries DWG, points des flux. */
  snapToVertices: boolean;
  snapToNodes: boolean;
  snapToMidpoints: boolean;
  /** Intersections des traits du dessin (croisements arête × arête). */
  snapToIntersections: boolean;
  /** Point le plus proche sur un trait (« sur l'objet » façon AutoCAD). */
  snapToNearest: boolean;
  /** Alignement magnétique horizontal / vertical sur l'ancre et les sommets proches (axes X/Y). */
  snapToAxes?: boolean;
  ortho: boolean;
  /** Ouverture d'accrochage en pixels écran (convertie en WCS au fil du zoom). */
  aperturePx: number;
  toleranceMeters: number;
}

export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: true,
  gridStep: 2,
  snapToGrid: true,
  snapToVertices: true,
  snapToNodes: true,
  snapToMidpoints: true,
  snapToIntersections: true,
  snapToNearest: true,
  snapToAxes: true,
  ortho: false,
  aperturePx: 12,
  toleranceMeters: 3.2,
};

export type SnapKind = 'NONE' | 'NODE' | 'VERTEX' | 'MIDPOINT' | 'INTERSECTION' | 'NEAREST' | 'AXIS' | 'ORTHO' | 'GRID';

/**
 * Profils d'accrochage prédéfinis (onglet Paramètres & Normes) : jeu
 * complet de modes + pas de grille + ortho + ouverture. Un réglage
 * manuel qui s'écarte d'un profil retombe en « Personnalisé ».
 */
export interface SnapPreset {
  id: string;
  labelFr: string;
  labelEn: string;
  settings: SnapSettings;
}

export const SNAP_PRESETS: SnapPreset[] = [
  {
    id: 'standard',
    labelFr: 'Standard CAD',
    labelEn: 'Standard CAD',
    settings: {
      ...DEFAULT_SNAP_SETTINGS,
      enabled: true, snapToGrid: true, gridStep: 2,
      snapToVertices: true, snapToNodes: true, snapToMidpoints: true,
      snapToIntersections: true, snapToNearest: true,
      ortho: false, aperturePx: 12,
    },
  },
  {
    id: 'precis',
    labelFr: 'Précis',
    labelEn: 'Precise',
    settings: {
      ...DEFAULT_SNAP_SETTINGS,
      enabled: true, snapToGrid: false, gridStep: 2,
      snapToVertices: true, snapToNodes: true, snapToMidpoints: false,
      snapToIntersections: true, snapToNearest: false,
      ortho: false, aperturePx: 8,
    },
  },
  {
    id: 'guide',
    labelFr: 'Grille guidée',
    labelEn: 'Guided grid',
    settings: {
      ...DEFAULT_SNAP_SETTINGS,
      enabled: true, snapToGrid: true, gridStep: 1,
      snapToVertices: true, snapToNodes: false, snapToMidpoints: false,
      snapToIntersections: false, snapToNearest: false,
      ortho: true, aperturePx: 12,
    },
  },
  {
    id: 'off',
    labelFr: 'Désactivé',
    labelEn: 'Off',
    settings: {
      ...DEFAULT_SNAP_SETTINGS,
      enabled: false, snapToGrid: true, gridStep: 2,
      snapToVertices: true, snapToNodes: true, snapToMidpoints: true,
      snapToIntersections: true, snapToNearest: true,
      ortho: false, aperturePx: 12,
    },
  },
];

/** Identifiant du profil correspondant aux réglages, ou 'custom' (Personnalisé). */
export function matchSnapPreset(settings: SnapSettings): string {
  const keys: Array<keyof SnapSettings> = [
    'enabled', 'snapToGrid', 'gridStep', 'snapToVertices', 'snapToNodes',
    'snapToMidpoints', 'snapToIntersections', 'snapToNearest', 'ortho', 'aperturePx',
  ];
  for (const preset of SNAP_PRESETS) {
    if (keys.every((k) => preset.settings[k] === settings[k])) return preset.id;
  }
  return 'custom';
}

export interface SnapResult {
  point: Point2D;
  kind: SnapKind;
  label?: string;
  guideH?: number; // WCS Y horizontal guide
  guideV?: number; // WCS X vertical guide
}

/**
 * Computes precise CAD object snapping against nodes, zone/flow vertices, midpoints,
 * ortho axes (from anchor), and drafting grid.
 */
export function computeSnapPoint(
  rawWcs: Point2D,
  settings: SnapSettings,
  context: {
    anchor?: Point2D | null;
    nodes: CirculationNode[];
    geometries: EntityGeometry[];
    flowLines: DrawnFlowLine[];
    draftPoints?: Point2D[];
  }
): SnapResult {
  if (!settings.enabled) {
    return { point: { x: round2(rawWcs.x), y: round2(rawWcs.y) }, kind: 'NONE' };
  }

  const tol = Math.max(0.5, settings.toleranceMeters);
  let bestPt: Point2D | null = null;
  let bestKind: SnapKind = 'NONE';
  let bestLabel: string | undefined;
  let bestDist = tol;

  const tryCandidate = (pt: Point2D, kind: SnapKind, label: string, bonus = 1) => {
    const d = Math.hypot(pt.x - rawWcs.x, pt.y - rawWcs.y) * bonus;
    if (d <= bestDist) {
      bestDist = d;
      bestPt = { x: round2(pt.x), y: round2(pt.y) };
      bestKind = kind;
      bestLabel = label;
    }
  };

  // 1. Draft polygon first vertex (high priority to close polygon cleanly!)
  if (context.draftPoints && context.draftPoints.length >= 3) {
    tryCandidate(context.draftPoints[0], 'VERTEX', 'FERMER', 0.65);
  }

  // 2. Circulation nodes
  if (settings.snapToNodes) {
    for (const n of context.nodes) {
      tryCandidate(n.position, 'NODE', n.code, 0.78);
    }
  }

  // Pré-filtrage spatial par boîte englobante élargie : évite de balayer des
  // milliers de sommets/arêtes hors d'atteinte sur les gros DXF (60 fps).
  const bboxHits = (g: EntityGeometry): boolean => {
    const b = g.bbox;
    if (!b) return true;
    return (
      rawWcs.x >= b.minX - tol && rawWcs.x <= b.maxX + tol &&
      rawWcs.y >= b.minY - tol && rawWcs.y <= b.maxY + tol
    );
  };
  const nearGeoms =
    context.geometries.length > 64
      ? context.geometries.filter(bboxHits)
      : context.geometries;

  // 3. Zone & CAD geometry vertices + midpoints
  if (settings.snapToVertices || settings.snapToMidpoints) {
    for (const g of nearGeoms) {
      const verts: Point2D[] = [];
      if (g.rawGeometry.kind === 'Polyline') {
        verts.push(...g.rawGeometry.vertices);
        // Milieux de côtés aussi pour les polylignes (zones dessinées,
        // imports) : même traitement que les contours fermés/ouverts.
        if (settings.snapToMidpoints && g.rawGeometry.vertices.length >= 2) {
          const pv = g.rawGeometry.vertices;
          const count = g.rawGeometry.closed ? pv.length : pv.length - 1;
          for (let i = 0; i < count; i++) {
            const a = pv[i];
            const b = pv[(i + 1) % pv.length];
            tryCandidate({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 'MIDPOINT', 'MILIEU', 1.05);
          }
        }
      } else if (g.rawGeometry.kind === 'Contours') {
        for (const c of g.rawGeometry.contours) {
          verts.push(...c.vertices);
          if (settings.snapToMidpoints && c.vertices.length >= 2) {
            const count = c.closed ? c.vertices.length : c.vertices.length - 1;
            for (let i = 0; i < count; i++) {
              const a = c.vertices[i];
              const b = c.vertices[(i + 1) % c.vertices.length];
              tryCandidate({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 'MIDPOINT', 'MILIEU', 1.05);
            }
          }
        }
      }
      if (settings.snapToVertices) {
        for (const v of verts) {
          tryCandidate(v, 'VERTEX', 'SOMMET', 0.85);
        }
      }
    }

    for (const fl of context.flowLines) {
      for (let i = 0; i < fl.points.length; i++) {
        if (settings.snapToVertices) tryCandidate(fl.points[i], 'VERTEX', fl.code, 0.9);
        if (settings.snapToMidpoints && i < fl.points.length - 1) {
          const a = fl.points[i];
          const b = fl.points[i + 1];
          tryCandidate({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, 'MIDPOINT', 'MILIEU', 1.05);
        }
      }
    }
  }

  // 3b. Intersections (croisements de traits) & point le plus proche sur un
  // trait — modes OSNAP façon AutoCAD, priorité pondérée : l'extrémité et
  // le nœud restent dominants, « sur trait » n'attrape que le vide proche.
  if (settings.snapToIntersections || settings.snapToNearest) {
    const edges: Array<{ a: Point2D; b: Point2D }> = [];
    const pushEdges = (pts: Point2D[], closed: boolean) => {
      if (pts.length < 2) return;
      const count = closed ? pts.length : pts.length - 1;
      for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (
          rawWcs.x >= Math.min(a.x, b.x) - tol && rawWcs.x <= Math.max(a.x, b.x) + tol &&
          rawWcs.y >= Math.min(a.y, b.y) - tol && rawWcs.y <= Math.max(a.y, b.y) + tol
        ) {
          edges.push({ a, b });
        }
      }
    };
    for (const g of nearGeoms) {
      if (g.rawGeometry.kind === 'Polyline') {
        pushEdges(g.rawGeometry.vertices, g.rawGeometry.closed);
      } else if (g.rawGeometry.kind === 'Contours') {
        for (const c of g.rawGeometry.contours) pushEdges(c.vertices, c.closed);
      }
    }
    for (const fl of context.flowLines) pushEdges(fl.points, false);

    if (settings.snapToNearest) {
      for (const e of edges) {
        const proj = closestPointOnSegment(rawWcs, e.a, e.b);
        // Une projection sur une extrémité relève du mode Extrémités.
        if (Math.hypot(proj.x - e.a.x, proj.y - e.a.y) < 0.05) continue;
        if (Math.hypot(proj.x - e.b.x, proj.y - e.b.y) < 0.05) continue;
        tryCandidate(proj, 'NEAREST', 'SUR LIGNE', 1.6);
      }
    }

    if (settings.snapToIntersections) {
      const cap = Math.min(edges.length, 80);
      for (let i = 0; i < cap; i++) {
        for (let j = i + 1; j < cap; j++) {
          const e1 = edges[i];
          const e2 = edges[j];
          const pt = segmentIntersectionPoint(e1.a, e1.b, e2.a, e2.b);
          if (!pt) continue;
          // Un croisement confondu avec une extrémité = mode Extrémités.
          const ends = [e1.a, e1.b, e2.a, e2.b];
          if (ends.some((p) => Math.hypot(pt.x - p.x, pt.y - p.y) < 0.05)) continue;
          tryCandidate(pt, 'INTERSECTION', 'INTERSECT', 0.85);
        }
      }
    }
  }

  const picked = bestPt as Point2D | null;
  if (picked) {
    return {
      point: picked,
      kind: bestKind,
      label: bestLabel,
      guideH: context.anchor && Math.abs(picked.y - context.anchor.y) < 0.15 ? context.anchor.y : undefined,
      guideV: context.anchor && Math.abs(picked.x - context.anchor.x) < 0.15 ? context.anchor.x : undefined,
    };
  }

  // 3c. Alignement magnétique sur axes H/V (ancre et sommets de tracé)
  const axisEnabled = settings.snapToAxes !== false;
  if (axisEnabled && !settings.ortho) {
    const axisTol = tol * 0.45;
    const refs: Point2D[] = [];
    if (context.anchor) refs.push(context.anchor);
    if (context.draftPoints) {
      for (const dp of context.draftPoints) refs.push(dp);
    }
    let guideH: number | undefined;
    let guideV: number | undefined;
    let bestDy = axisTol;
    let bestDx = axisTol;
    for (const r of refs) {
      const dy = Math.abs(rawWcs.y - r.y);
      const dx = Math.abs(rawWcs.x - r.x);
      if (dy <= bestDy) { bestDy = dy; guideH = r.y; }
      if (dx <= bestDx) { bestDx = dx; guideV = r.x; }
    }
    if (guideH !== undefined || guideV !== undefined) {
      const pt: Point2D = {
        x: guideV !== undefined ? round2(guideV) : round2(rawWcs.x),
        y: guideH !== undefined ? round2(guideH) : round2(rawWcs.y),
      };
      const label = guideH !== undefined && guideV !== undefined ? 'AXE X·Y' : guideH !== undefined ? 'AXE H' : 'AXE V';
      return { point: pt, kind: 'AXIS', label, guideH, guideV };
    }
  }

  // 4. Grid fallback + Ortho lock
  let pt: Point2D = { x: rawWcs.x, y: rawWcs.y };
  let kind: SnapKind = 'NONE';
  let label: string | undefined;

  if (settings.snapToGrid && settings.gridStep > 0) {
    const s = settings.gridStep;
    pt = {
      x: Math.round(rawWcs.x / s) * s,
      y: Math.round(rawWcs.y / s) * s,
    };
    kind = 'GRID';
    label = `${s}m`;
  }

  let guideH: number | undefined;
  let guideV: number | undefined;
  if (settings.ortho && context.anchor) {
    const dx = Math.abs(pt.x - context.anchor.x);
    const dy = Math.abs(pt.y - context.anchor.y);
    if (dx >= dy) {
      pt = { x: pt.x, y: context.anchor.y };
      guideH = context.anchor.y;
    } else {
      pt = { x: context.anchor.x, y: pt.y };
      guideV = context.anchor.x;
    }
    kind = 'ORTHO';
    label = 'ORTHO 90°';
  }

  return { point: { x: round2(pt.x), y: round2(pt.y) }, kind, label, guideH, guideV };
}

export interface MeasureMetrics {
  segmentLengths: number[];
  lastSegment: number | null;
  totalLength: number;
  perimeter: number;
  areaM2: number | null;
  closed: boolean;
}

/**
 * Calcule les longueurs de segments, la distance cumulée, le périmètre et la
 * surface (formule de Gauss / shoelace) pour l'outil de mesure libre.
 */
export function computeMeasureMetrics(
  points: Point2D[],
  cursor?: Point2D | null,
  closed = false,
): MeasureMetrics {
  const effectivePts = cursor && points.length > 0 && Math.hypot(cursor.x - points[points.length - 1].x, cursor.y - points[points.length - 1].y) >= 0.01
    ? [...points, cursor]
    : points;
  const segmentLengths: number[] = [];
  let totalLength = 0;
  for (let i = 0; i < effectivePts.length - 1; i++) {
    const len = Math.hypot(effectivePts[i + 1].x - effectivePts[i].x, effectivePts[i + 1].y - effectivePts[i].y);
    segmentLengths.push(len);
    totalLength += len;
  }
  const canClose = closed && effectivePts.length >= 3;
  let perimeter = totalLength;
  let areaM2: number | null = null;
  if (canClose) {
    const closing = Math.hypot(
      effectivePts[0].x - effectivePts[effectivePts.length - 1].x,
      effectivePts[0].y - effectivePts[effectivePts.length - 1].y,
    );
    perimeter = totalLength + closing;
    let s = 0;
    for (let i = 0; i < effectivePts.length; i++) {
      const j = (i + 1) % effectivePts.length;
      s += effectivePts[i].x * effectivePts[j].y - effectivePts[j].x * effectivePts[i].y;
    }
    areaM2 = Math.abs(s) / 2;
  }
  return {
    segmentLengths,
    lastSegment: segmentLengths.length > 0 ? segmentLengths[segmentLengths.length - 1] : null,
    totalLength,
    perimeter,
    areaM2,
    closed: canClose,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Point le plus proche de p sur le segment [a,b] (projection bornée). */
function closestPointOnSegment(p: Point2D, a: Point2D, b: Point2D): Point2D {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return { x: a.x, y: a.y };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Intersection des segments [a,b] et [c,d], ou null (parallèles / hors segments). */
function segmentIntersectionPoint(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Point2D | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denom;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + t * rx, y: a.y + t * ry };
}

/**
 * Ouverture d'accrochage en unités WCS, dimensionnée en PIXELS écran
 * (standard CAD : l'ouverture est une taille à l'écran, pas une distance
 * du plan). Convertie via l'échelle courante viewBox/rect du SVG, elle
 * reste constante à l'écran quel que soient le zoom et l'échelle des
 * coordonnées (mètres ou unités mm d'un import) — une tolérance absolue
 * en mètres deviendrait insaisissable en vue « plan entier » ou énorme
 * en zoom avant. Repli sur `fallbackMeters` si la taille du SVG est
 * inconnue (premier rendu).
 */
export function snapToleranceMeters(
  viewBoxW: number,
  viewBoxH: number,
  rectW: number,
  rectH: number,
  aperturePx = 12,
  fallbackMeters = 3.2
): number {
  if (rectW > 0 && rectH > 0 && viewBoxW > 0 && viewBoxH > 0) {
    const metersPerPixel = Math.max(viewBoxW / rectW, viewBoxH / rectH);
    return metersPerPixel * aperturePx;
  }
  return Math.max(0.1, fallbackMeters);
}

/**
 * Expands WCS polyline points into orthogonal, straight, rounded-corner, or smooth bezier SVG path (Y flipped for SVG!).
 */
export function buildFlowSvgPath(points: Point2D[], routing: FlowRoutingMode, cornerRadius = 2.8): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${-points[0].y}`;

  if (routing === 'straight') {
    return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${round2(p.x)} ${round2(-p.y)}`).join(' ');
  }

  if (routing === 'orthogonal') {
    const orthoPts: Point2D[] = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const prev = orthoPts[orthoPts.length - 1];
      const curr = points[i];
      if (Math.abs(curr.x - prev.x) > 0.2 && Math.abs(curr.y - prev.y) > 0.2) {
        // Choose L-bend oriented cleanly along dominant axis
        if (Math.abs(curr.x - prev.x) >= Math.abs(curr.y - prev.y)) {
          orthoPts.push({ x: curr.x, y: prev.y });
        } else {
          orthoPts.push({ x: prev.x, y: curr.y });
        }
      }
      orthoPts.push(curr);
    }
    return buildRoundedSvgPath(orthoPts, Math.min(cornerRadius, 1.4));
  }

  if (routing === 'rounded') {
    return buildRoundedSvgPath(points, cornerRadius);
  }

  // Smooth Catmull-Rom → cubic Bezier
  if (points.length === 2) {
    return `M ${round2(points[0].x)} ${round2(-points[0].y)} L ${round2(points[1].x)} ${round2(-points[1].y)}`;
  }
  const svgPts = points.map((p) => ({ x: p.x, y: -p.y }));
  let d = `M ${round2(svgPts[0].x)} ${round2(svgPts[0].y)}`;
  for (let i = 0; i < svgPts.length - 1; i++) {
    const p0 = svgPts[Math.max(0, i - 1)];
    const p1 = svgPts[i];
    const p2 = svgPts[i + 1];
    const p3 = svgPts[Math.min(svgPts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${round2(cp1x)} ${round2(cp1y)}, ${round2(cp2x)} ${round2(cp2y)}, ${round2(p2.x)} ${round2(p2.y)}`;
  }
  return d;
}

function buildRoundedSvgPath(points: Point2D[], radius: number): string {
  if (points.length < 3 || radius <= 0) {
    return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${round2(p.x)} ${round2(-p.y)}`).join(' ');
  }
  let d = `M ${round2(points[0].x)} ${round2(-points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const l1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const l2 = Math.hypot(next.x - curr.x, next.y - curr.y);
    const r = Math.min(radius, l1 * 0.42, l2 * 0.42);
    if (r < 0.05) {
      d += ` L ${round2(curr.x)} ${round2(-curr.y)}`;
      continue;
    }
    const sx = curr.x - ((curr.x - prev.x) / l1) * r;
    const sy = curr.y - ((curr.y - prev.y) / l1) * r;
    const ex = curr.x + ((next.x - curr.x) / l2) * r;
    const ey = curr.y + ((next.y - curr.y) / l2) * r;
    d += ` L ${round2(sx)} ${round2(-sy)} Q ${round2(curr.x)} ${round2(-curr.y)} ${round2(ex)} ${round2(-ey)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${round2(last.x)} ${round2(-last.y)}`;
  return d;
}

let webZoneSeq = 0;

/** Creates Layer 1 EntityGeometry + Layer 2 Zone for a drawn rectangle, polygon, or split piece. */
export function buildZoneFromPolygon(input: {
  vertices: Point2D[];
  levelId: string;
  drawingId: string;
  layerId: string;
  code: string;
  name: string;
  categoryId: string;
  accessRestriction: AccessRestriction;
  colorOverride?: string;
  idSuffix?: string;
}): { geometry: EntityGeometry; zone: Zone } {
  webZoneSeq += 1;
  const suffix = input.idSuffix
    ? `${webZoneSeq.toString(36).toUpperCase()}-${input.idSuffix.toUpperCase()}`
    : webZoneSeq.toString(36).toUpperCase();
  const stamp = `${Date.now().toString(36).toUpperCase()}-${suffix}`;
  const handle = `WEB-${stamp}`;
  const geom = createEntityGeometry({
    dwgHandle: handle,
    drawingId: input.drawingId,
    levelId: input.levelId,
    layerId: input.layerId,
    entityType: 'LightweightPolyline',
    rawGeometry: {
      kind: 'Polyline',
      closed: true,
      vertices: input.vertices.map((v) => ({
        x: Math.round(v.x * 10000) / 10000,
        y: Math.round(v.y * 10000) / 10000,
      })),
    },
    trueColorHex: input.colorOverride ?? '#0284C7',
    syncStatus: 'APP_LOGICAL',
  });
  const zone: Zone = {
    id: `zone-web-${stamp.toLowerCase()}`,
    code: input.code,
    name: input.name,
    levelId: input.levelId,
    geometryRefs: [geom.id],
    categoryId: input.categoryId,
    areaMeters2: geom.areaMeters2,
    perimeterMeters: geom.perimeterMeters,
    theoreticalCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false },
    targetCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false },
    colorOverride: input.colorOverride,
    accessRestriction: input.accessRestriction,
    adjacentZoneIds: [],
    connectedZoneIds: [],
    observations: 'Zone tracée directement sur le plan web.',
    identificationSource: 'MANUAL',
    identificationConfidence: 1,
    verifiedByUser: true,
    syncState: 'APP_ONLY',
    updatedAt: new Date().toISOString(),
  };
  return { geometry: geom, zone };
}

export function polygonAreaAndPerimeter(pts: Point2D[]): { area: number; perimeter: number } {
  if (pts.length < 2) return { area: 0, perimeter: 0 };
  let perimeter = 0;
  let shoelace = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (i < pts.length - 1 || pts.length >= 3) {
      perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }
    if (pts.length >= 3) {
      shoelace += a.x * b.y - b.x * a.y;
    }
  }
  return { area: Math.abs(shoelace) * 0.5, perimeter };
}

/** Losslessly translates an EntityGeometry in WCS meters and recomputes svgPath, bbox, and centroid. */
export function translateEntityGeometry(
  geom: EntityGeometry,
  dx: number,
  dy: number
): EntityGeometry {
  if (dx === 0 && dy === 0) return geom;
  const r = (v: number) => Number(v.toFixed(3));
  const raw = geom.rawGeometry;
  let nextRaw: RawGeometry;
  if (raw.kind === 'Contours') {
    nextRaw = {
      kind: 'Contours',
      contours: raw.contours.map((c) => ({
        ...c,
        vertices: c.vertices.map((v) => ({ ...v, x: r(v.x + dx), y: r(v.y + dy) })),
      })),
    };
  } else if (raw.kind === 'Polyline') {
    nextRaw = {
      ...raw,
      vertices: raw.vertices.map((v) => ({ ...v, x: r(v.x + dx), y: r(v.y + dy) })),
    };
  } else {
    nextRaw = {
      ...raw,
      center: { x: r(raw.center.x + dx), y: r(raw.center.y + dy) },
    };
  }
  const analyzed = analyzeRawGeometry(nextRaw);
  return {
    ...geom,
    rawGeometry: nextRaw,
    svgPath: analyzed.svgPath,
    bbox: analyzed.bbox,
    centroid: analyzed.centroid,
    syncStatus: geom.syncStatus === 'APP_LOGICAL' ? 'APP_LOGICAL' : 'MODIFIED',
  };
}

/** Exact Terminal Flow Mapping presets matching airport flow mapping standards & attached BIA diagrams */
export interface TerminalFlowPreset {
  category: TerminalFlowCategory;
  domain: DrawnFlowLine['domain'];
  labelFr: string;
  labelEn: string;
  shortLabel: string;
  colorHex: string;
  defaultStyle: FlowLineStyle;
  defaultRouting: FlowRoutingMode;
  defaultEndHead: FlowArrowHead;
  defaultWidth: number;
  defaultSpeed: number;
  defaultGlow: boolean;
}

export const TERMINAL_FLOW_PRESETS: TerminalFlowPreset[] = [
  {
    category: 'OD_INT_DEP', domain: 'PASSENGER',
    labelFr: 'O-D Départs Internationaux (Éco)', labelEn: 'O-D Int. Departures (Economy)', shortLabel: 'Int. Dep.',
    colorHex: '#B91C1C', defaultStyle: 'solid', defaultRouting: 'orthogonal', defaultEndHead: 'arrow', defaultWidth: 1.5, defaultSpeed: 1.1, defaultGlow: false,
  },
  {
    category: 'OD_INT_DEP_BIZ', domain: 'PASSENGER',
    labelFr: 'O-D Départs Int. First / Business', labelEn: 'O-D Int. First / Business Dep.', shortLabel: 'Biz Dep.',
    colorHex: '#991B1B', defaultStyle: 'double', defaultRouting: 'rounded', defaultEndHead: 'triangle', defaultWidth: 1.6, defaultSpeed: 1.2, defaultGlow: false,
  },
  {
    category: 'OD_INT_DEP_PF', domain: 'PASSENGER',
    labelFr: 'O-D Départs (Park & Fly)', labelEn: 'O-D Departures (Park & Fly)', shortLabel: 'Park & Fly',
    colorHex: '#EC4899', defaultStyle: 'dashed', defaultRouting: 'orthogonal', defaultEndHead: 'arrow', defaultWidth: 1.4, defaultSpeed: 1.1, defaultGlow: false,
  },
  {
    category: 'OD_DOM_DEP', domain: 'PASSENGER',
    labelFr: 'O-D Départs Domestiques', labelEn: 'O-D Domestic Departures', shortLabel: 'Dom. Dep.',
    colorHex: '#DC2626', defaultStyle: 'chevron', defaultRouting: 'orthogonal', defaultEndHead: 'arrow', defaultWidth: 1.45, defaultSpeed: 1.0, defaultGlow: false,
  },
  {
    category: 'OD_INT_ARR_REMOTE', domain: 'PASSENGER',
    labelFr: 'Arrivées Int. (Porte Remote)', labelEn: 'Int. Arrival (Remote Gate)', shortLabel: 'Int. Arr. R',
    colorHex: '#0284C7', defaultStyle: 'arrows', defaultRouting: 'orthogonal', defaultEndHead: 'arrow', defaultWidth: 1.45, defaultSpeed: 1.0, defaultGlow: false,
  },
  {
    category: 'OD_INT_ARR_CONTACT', domain: 'PASSENGER',
    labelFr: 'Arrivées Int. (Contact / L3)', labelEn: 'Int. Arrival (Contact Gate L3)', shortLabel: 'Int. Arr. C',
    colorHex: '#EAB308', defaultStyle: 'dashed', defaultRouting: 'rounded', defaultEndHead: 'arrow', defaultWidth: 1.45, defaultSpeed: 1.0, defaultGlow: false,
  },
  {
    category: 'OD_DOM_ARR', domain: 'PASSENGER',
    labelFr: 'Arrivées Domestiques', labelEn: 'Domestic Arrivals', shortLabel: 'Dom. Arr.',
    colorHex: '#0EA5E9', defaultStyle: 'solid', defaultRouting: 'rounded', defaultEndHead: 'arrow', defaultWidth: 1.4, defaultSpeed: 1.0, defaultGlow: false,
  },
  {
    category: 'TRANSFER', domain: 'TRANSFER',
    labelFr: 'Passagers en Correspondance (Transfer)', labelEn: 'Transfer Passengers', shortLabel: 'Transfer',
    colorHex: '#8B5CF6', defaultStyle: 'beads', defaultRouting: 'bezier', defaultEndHead: 'arrow', defaultWidth: 1.5, defaultSpeed: 1.2, defaultGlow: true,
  },
  {
    category: 'GOODS', domain: 'GOODS',
    labelFr: 'Flux Marchandises (Goods Flow)', labelEn: 'Goods Flow', shortLabel: 'Goods',
    colorHex: '#16A34A', defaultStyle: 'dashed', defaultRouting: 'orthogonal', defaultEndHead: 'triangle', defaultWidth: 1.45, defaultSpeed: 0.9, defaultGlow: false,
  },
  {
    category: 'WASTE', domain: 'WASTE',
    labelFr: 'Flux Déchets (Waste Flow / Chutes)', labelEn: 'Waste Flow / Chutes', shortLabel: 'Waste',
    colorHex: '#9F1239', defaultStyle: 'dotted', defaultRouting: 'orthogonal', defaultEndHead: 'arrow', defaultWidth: 1.5, defaultSpeed: 0.8, defaultGlow: false,
  },
  {
    category: 'CREW_STAFF', domain: 'CREW_STAFF',
    labelFr: 'Équipage & Personnel (Crew / Staff)', labelEn: 'Crew and Staff', shortLabel: 'Crew/Staff',
    colorHex: '#22C55E', defaultStyle: 'chevron', defaultRouting: 'rounded', defaultEndHead: 'arrow', defaultWidth: 1.35, defaultSpeed: 1.0, defaultGlow: false,
  },
  {
    category: 'VVIP', domain: 'VVIP',
    labelFr: 'Parcours VVIP / Protocole', labelEn: 'VVIP / Protocol Flow', shortLabel: 'VVIP',
    colorHex: '#CA8A04', defaultStyle: 'neon', defaultRouting: 'bezier', defaultEndHead: 'dot', defaultWidth: 1.6, defaultSpeed: 1.15, defaultGlow: true,
  },
  {
    category: 'EMERGENCY', domain: 'EMERGENCY',
    labelFr: 'Évacuation d’urgence (Emergency)', labelEn: 'Emergency Egress', shortLabel: 'Emergency',
    colorHex: '#EF4444', defaultStyle: 'neon', defaultRouting: 'orthogonal', defaultEndHead: 'triangle', defaultWidth: 1.7, defaultSpeed: 1.6, defaultGlow: true,
  },
];

export const LINE_STYLE_OPTIONS: Array<{ id: FlowLineStyle; labelFr: string; labelEn: string }> = [
  { id: 'solid', labelFr: 'Plein continu', labelEn: 'Solid' },
  { id: 'dashed', labelFr: 'Tirets animés', labelEn: 'Dashed' },
  { id: 'dotted', labelFr: 'Pointillés', labelEn: 'Dotted' },
  { id: 'double', labelFr: 'Double rail', labelEn: 'Double' },
  { id: 'chevron', labelFr: 'Chevrons', labelEn: 'Chevron' },
  { id: 'neon', labelFr: 'Néon lumineux', labelEn: 'Neon glow' },
  { id: 'beads', labelFr: 'Perles / Flux', labelEn: 'Beads' },
  { id: 'arrows', labelFr: 'Flèches glissantes', labelEn: 'Arrows' },
];

export interface VerticalElementPreset {
  category: VerticalElementCategory;
  labelFr: string;
  labelEn: string;
  colorHex: string;
  textColorHex: string;
  defaultPrefix: string;
  defaultType: NodeType;
  defaultFunction: string;
}

export const VERTICAL_ELEMENT_PRESETS: VerticalElementPreset[] = [
  {
    category: 'PAX', labelFr: 'Passagers (PAX)', labelEn: 'Passengers (PAX)',
    colorHex: '#38BDF8', textColorHex: '#0C4A6E', defaultPrefix: 'ESC-A', defaultType: 'ESCALATOR',
    defaultFunction: 'Transports passengers between levels',
  },
  {
    category: 'STAFF', labelFr: 'Staff / Marchandises / Déchets', labelEn: 'Staff / Goods / Waste',
    colorHex: '#22C55E', textColorHex: '#052E16', defaultPrefix: 'SL-A', defaultType: 'ELEVATOR',
    defaultFunction: 'Service lift / Access controlled staircase',
  },
  {
    category: 'VVIP', labelFr: 'VVIP / Protocole', labelEn: 'VVIP / Protocol',
    colorHex: '#EAB308', textColorHex: '#422006', defaultPrefix: 'VVIPL-A', defaultType: 'ELEVATOR',
    defaultFunction: 'Transports VVIP passengers',
  },
  {
    category: 'EMERGENCY', labelFr: 'Escalier d’urgence', labelEn: 'Emergency Staircase',
    colorHex: '#DC2626', textColorHex: '#FFFFFF', defaultPrefix: 'STB-A', defaultType: 'STAIRCASE',
    defaultFunction: 'Emergency Staircase',
  },
];

export interface ProcessStepTemplate {
  stepNumber: number;
  label: string;
  shape: 'step' | 'decision' | 'transition' | 'endpoint';
  note?: string;
}

export interface FlowProcessTemplate {
  id: string;
  category: TerminalFlowCategory;
  titleFr: string;
  titleEn: string;
  subtitleFr: string;
  subtitleEn: string;
  colorHex: string;
  calloutFrom?: string;
  calloutTo?: string;
  steps: ProcessStepTemplate[];
}

/** Ready-to-deploy Passenger, Transfer, Goods, Waste & Crew process charts (adapted from BIA slides) */
export const FLOW_PROCESS_TEMPLATES: FlowProcessTemplate[] = [
  {
    id: 'tpl-int-dep-eco',
    category: 'OD_INT_DEP',
    titleFr: 'O-D Départs Internationaux (Éco)',
    titleEn: 'O-D International Departures (Economy)',
    subtitleFr: '10 étapes · Du trottoir départs à la porte d’embarquement',
    subtitleEn: '10 steps · Departure kerb to boarding gate',
    colorHex: '#B91C1C',
    calloutFrom: 'Departure Kerb',
    calloutTo: 'To Remote / Contact Gates',
    steps: [
      { stepNumber: 1, label: 'Departure Kerb / Entry', shape: 'endpoint' },
      { stepNumber: 2, label: 'Pre-screening', shape: 'step' },
      { stepNumber: 3, label: 'Check-in / Self Kiosks', shape: 'decision' },
      { stepNumber: 4, label: 'Bag Drop', shape: 'step' },
      { stepNumber: 5, label: 'Security Check', shape: 'step' },
      { stepNumber: 6, label: 'E-gates Travel Auth.', shape: 'step' },
      { stepNumber: 7, label: 'Passport Control', shape: 'step' },
      { stepNumber: 8, label: 'Duty Free', shape: 'step' },
      { stepNumber: 9, label: 'Departure Concourse', shape: 'step' },
      { stepNumber: 10, label: 'Boarding Pass Control', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-int-dep-biz',
    category: 'OD_INT_DEP_BIZ',
    titleFr: 'O-D Départs Int. First / Business',
    titleEn: 'O-D Int. First / Business Departures',
    subtitleFr: '7 étapes · Circuit dédié prioritaire & salon',
    subtitleEn: '7 steps · Dedicated fast-track & lounge',
    colorHex: '#991B1B',
    calloutFrom: 'Priority Kerb',
    calloutTo: 'Towards Level 1 Remote gates',
    steps: [
      { stepNumber: 1, label: 'Terminal Entry', shape: 'endpoint' },
      { stepNumber: 2, label: 'Pre-screening', shape: 'step' },
      { stepNumber: 3, label: 'Dedicated Check-in', shape: 'step' },
      { stepNumber: 4, label: 'Passport Control', shape: 'step' },
      { stepNumber: 5, label: 'Security Check', shape: 'step' },
      { stepNumber: 6, label: 'Business Class Lounge', shape: 'step' },
      { stepNumber: 7, label: 'Boarding Pass Control', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-dom-dep',
    category: 'OD_DOM_DEP',
    titleFr: 'O-D Départs Domestiques',
    titleEn: 'O-D Domestic Departures',
    subtitleFr: '9 étapes · Sans contrôle passeport',
    subtitleEn: '9 steps · Domestic retail & holdroom',
    colorHex: '#DC2626',
    calloutFrom: 'Departure Kerb',
    calloutTo: 'To Level 1 Remote gates',
    steps: [
      { stepNumber: 1, label: 'Departure Kerb', shape: 'endpoint' },
      { stepNumber: 2, label: 'Pre-screening', shape: 'step' },
      { stepNumber: 3, label: 'Check-in / Kiosks', shape: 'decision' },
      { stepNumber: 4, label: 'Bag Drop', shape: 'step' },
      { stepNumber: 5, label: 'Security Check', shape: 'step' },
      { stepNumber: 6, label: 'E-gates', shape: 'step' },
      { stepNumber: 7, label: 'Domestic Retail / F&B', shape: 'step' },
      { stepNumber: 8, label: 'Departure Concourse', shape: 'step' },
      { stepNumber: 9, label: 'Boarding Pass Control', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-int-arr',
    category: 'OD_INT_ARR_REMOTE',
    titleFr: 'O-D Arrivées Internationales',
    titleEn: 'O-D International Arrivals',
    subtitleFr: '7 étapes · Contact (L3) & Remote (L1)',
    subtitleEn: '7 steps · Contact (L3) & Remote (L1)',
    colorHex: '#0284C7',
    calloutFrom: 'From Level 3 / Remote',
    calloutTo: 'Arrival Exit / Kerb',
    steps: [
      { stepNumber: 1, label: 'Arrival Gate (L3/L1)', shape: 'transition' },
      { stepNumber: 2, label: 'Visa on Arrival?', shape: 'decision' },
      { stepNumber: 3, label: 'Inbound Passport Control', shape: 'step' },
      { stepNumber: 4, label: 'Hand Luggage Screening', shape: 'step' },
      { stepNumber: 5, label: 'Baggage Reclaim?', shape: 'decision' },
      { stepNumber: 6, label: 'Customs (Green / Red)', shape: 'decision' },
      { stepNumber: 7, label: 'Arrival Exit & Kerb', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-dom-arr',
    category: 'OD_DOM_ARR',
    titleFr: 'O-D Arrivées Domestiques',
    titleEn: 'O-D Domestic Arrivals',
    subtitleFr: '3 étapes · Circuit direct bagages → sortie',
    subtitleEn: '3 steps · Direct baggage reclaim to exit',
    colorHex: '#0EA5E9',
    calloutFrom: 'From Level 3 / Remote',
    calloutTo: 'Arrival Kerb',
    steps: [
      { stepNumber: 1, label: 'Domestic Arrival Gate', shape: 'transition' },
      { stepNumber: 2, label: 'Baggage Reclaim', shape: 'decision' },
      { stepNumber: 3, label: 'Arrival Exit & Kerb', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-transfer',
    category: 'TRANSFER',
    titleFr: 'Transfer Passengers (Correspondances)',
    titleEn: 'Transfer Passengers',
    subtitleFr: '5 étapes · Int↔Int & transition inter-niveaux',
    subtitleEn: '5 steps · Airside transit & security',
    colorHex: '#8B5CF6',
    calloutFrom: 'Arrival Transfer Corridor',
    calloutTo: 'Departure Concourse',
    steps: [
      { stepNumber: 1, label: 'Deplaning / Transit Ramp', shape: 'transition' },
      { stepNumber: 2, label: 'Transfer Desk', shape: 'step' },
      { stepNumber: 3, label: 'Transfer Security Screening', shape: 'step' },
      { stepNumber: 4, label: 'Level Change (ESC / PL)', shape: 'transition' },
      { stepNumber: 5, label: 'Connecting Gate', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-waste',
    category: 'WASTE',
    titleFr: 'Flux Déchets Airside (Waste Flow)',
    titleEn: 'Airside Waste Flow',
    subtitleFr: '4 étapes · Chutes L3/L2 → Screening L1 → Bâtiment déchets',
    subtitleEn: '4 steps · Chutes L3/L2 → L1 Screening → Waste facility',
    colorHex: '#9F1239',
    calloutFrom: 'To L1 through chutes',
    calloutTo: 'To Waste facility building',
    steps: [
      { stepNumber: 1, label: 'F&B / Duty Free Bin Room', shape: 'endpoint' },
      { stepNumber: 2, label: 'Chutes / Service Lift SL', shape: 'transition' },
      { stepNumber: 3, label: 'L1 Waste Screening', shape: 'step' },
      { stepNumber: 4, label: 'Waste Facility Building', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-goods',
    category: 'GOODS',
    titleFr: 'Flux Marchandises (Goods Flow)',
    titleEn: 'Goods & Catering Flow',
    subtitleFr: '4 étapes · Quai → Contrôle → Monte-charges → Boutiques',
    subtitleEn: '4 steps · Loading bay → Screening → Service lift → Retail',
    colorHex: '#16A34A',
    calloutFrom: 'Loading / Unloading Bay',
    calloutTo: 'Retail / F&B Airside',
    steps: [
      { stepNumber: 1, label: 'Loading / Unloading Bay', shape: 'endpoint' },
      { stepNumber: 2, label: 'Goods Screening', shape: 'step' },
      { stepNumber: 3, label: 'Service Lift (SL / FL / DL)', shape: 'transition' },
      { stepNumber: 4, label: 'Retail / Duty Free Storage', shape: 'endpoint' },
    ],
  },
  {
    id: 'tpl-crew',
    category: 'CREW_STAFF',
    titleFr: 'Crew & Staff Flow',
    titleEn: 'Crew & Staff Flow',
    subtitleFr: '4 étapes · Accès contrôlé personnel & équipage',
    subtitleEn: '4 steps · Access-controlled staff corridor',
    colorHex: '#22C55E',
    calloutFrom: 'Staff Entrance',
    calloutTo: 'Airside Operations / Gates',
    steps: [
      { stepNumber: 1, label: 'Staff / Crew Entrance', shape: 'endpoint' },
      { stepNumber: 2, label: 'Staff Screening & Badge', shape: 'step' },
      { stepNumber: 3, label: 'Service Stair (STB-B04/A02)', shape: 'transition' },
      { stepNumber: 4, label: 'Airside Briefing / Gates', shape: 'endpoint' },
    ],
  },
];

/** Builds a ready-to-render DrawnFlowLine placed neatly across the visible active plan area */
export function instantiateFlowTemplate(
  tpl: FlowProcessTemplate,
  levelId: string,
  centerWcs: Point2D,
  spanWidth = 56
): DrawnFlowLine {
  const preset = TERMINAL_FLOW_PRESETS.find((p) => p.category === tpl.category) ?? TERMINAL_FLOW_PRESETS[0];
  const n = Math.max(2, tpl.steps.length);
  const startX = centerWcs.x - spanWidth / 2;
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const wave = i % 2 === 0 ? 4 : -4;
    pts.push({
      x: round2(startX + t * spanWidth),
      y: round2(centerWcs.y + (i === 0 || i === n - 1 ? 0 : wave * 0.65)),
    });
  }
  const id = `fl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  return {
    id,
    code: `${preset.shortLabel.toUpperCase().replace(/[^A-Z0-9]/g, '')}-${Math.floor(10 + Math.random() * 89)}`,
    name: tpl.titleFr,
    levelId,
    category: tpl.category,
    domain: preset.domain,
    points: pts,
    colorHex: tpl.colorHex,
    width: preset.defaultWidth,
    opacity: 0.94,
    lineStyle: preset.defaultStyle,
    routing: preset.defaultRouting,
    startHead: 'dot',
    endHead: preset.defaultEndHead,
    animated: true,
    animationDir: 'forward',
    animationSpeed: preset.defaultSpeed,
    glow: preset.defaultGlow,
    showStepNumbers: true,
    calloutFrom: tpl.calloutFrom,
    calloutTo: tpl.calloutTo,
    visible: true,
    createdAt: new Date().toISOString(),
    steps: tpl.steps.map((s, idx) => ({
      id: `${id}-s${s.stepNumber}`,
      stepNumber: s.stepNumber,
      label: s.label,
      position: pts[idx],
      levelId,
      nodeShape: s.shape,
      note: s.note,
    })),
  };
}
