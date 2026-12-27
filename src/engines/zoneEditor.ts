/**
 * Zone Editor — édition directe des sommets d'une zone (double-clic CAD).
 *
 * Une zone est éditable au sommet si elle référence exactement une
 * géométrie dont la forme est un unique contour fermé sans trou
 * (Polyline fermée des zones tracées/importées, ou Contours à un seul
 * contour externe). Les zones multi-parties/multi-contours restent
 * déplaçables en bloc mais ne sont pas déformables sommet par sommet.
 * Fonctions pures : la reconstruction svgPath/bbox/surface est assurée
 * par analyzeRawGeometry côté App au moment du commit.
 */
import type { CadVertex, EntityGeometry, Point2D, RawGeometry, Zone } from '../schema/types';

export interface EditableZoneContour {
  geometry: EntityGeometry;
  /** -1 = Polyline directe ; >= 0 = index du contour dans raw.kind === 'Contours'. */
  contourIndex: number;
  vertices: CadVertex[];
}

export function getEditableZoneContour(
  zone: Pick<Zone, 'geometryRefs'>,
  geomById: Map<string, EntityGeometry>
): EditableZoneContour | null {
  if (zone.geometryRefs.length !== 1) return null;
  const geom = geomById.get(zone.geometryRefs[0]);
  if (!geom) return null;
  const raw = geom.rawGeometry;
  if (raw.kind === 'Polyline') {
    if (!raw.closed || raw.vertices.length < 3) return null;
    return { geometry: geom, contourIndex: -1, vertices: raw.vertices };
  }
  if (raw.kind === 'Contours') {
    if (raw.contours.length !== 1) return null;
    const contour = raw.contours[0];
    if (!contour.closed || contour.isHole || contour.vertices.length < 3) return null;
    return { geometry: geom, contourIndex: 0, vertices: contour.vertices };
  }
  return null;
}

/** Reconstruit la RawGeometry avec le contour édité remplacé (les autres contours sont préservés). */
export function buildEditedRawGeometry(
  geom: EntityGeometry,
  contourIndex: number,
  vertices: CadVertex[]
): RawGeometry {
  const raw = geom.rawGeometry;
  if (raw.kind === 'Polyline') {
    return { kind: 'Polyline', closed: true, vertices };
  }
  if (raw.kind === 'Contours') {
    return {
      kind: 'Contours',
      contours: raw.contours.map((c, i) => (i === contourIndex ? { ...c, closed: true, vertices } : c)),
    };
  }
  return raw;
}

/** Déplace un sommet (le bulge éventuel est conservé). */
export function moveVertex(vertices: CadVertex[], index: number, point: Point2D): CadVertex[] {
  return vertices.map((v, i) => (i === index ? { ...v, x: point.x, y: point.y } : v));
}

export function edgeMidpoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Insère un sommet au milieu du côté i (de vertices[i] vers vertices[i+1], boucle comprise). */
export function insertVertexOnEdge(
  vertices: CadVertex[],
  edgeIndex: number
): { vertices: CadVertex[]; index: number } {
  if (edgeIndex < 0 || edgeIndex >= vertices.length || vertices.length === 0) {
    return { vertices, index: -1 };
  }
  const a = vertices[edgeIndex];
  const b = vertices[(edgeIndex + 1) % vertices.length];
  const mid = edgeMidpoint(a, b);
  const inserted: CadVertex = { x: mid.x, y: mid.y };
  const next = [...vertices];
  next.splice(edgeIndex + 1, 0, inserted);
  return { vertices: next, index: edgeIndex + 1 };
}

/**
 * Demi-taille des poignées de sommets, dimensionnée en PIXELS écran
 * (convertie en unités WCS via l'échelle courante du viewBox) : les
 * poignées gardent la même taille apparente quel que soient le zoom et
 * l'échelle des coordonnées du plan (mètres, ou unités mm d'un import).
 * Un dimensionnement absolu en mètres les rendait invisibles en vue
 * « plan entier » sur les grands terminaux. Repli viewBox si la taille
 * du SVG est inconnue (premier rendu).
 */
export function vertexHandleHalfSize(
  viewBoxW: number,
  viewBoxH: number,
  rectW: number,
  rectH: number,
  targetPx = 8
): number {
  if (rectW > 0 && rectH > 0 && viewBoxW > 0 && viewBoxH > 0) {
    const metersPerPixel = Math.max(viewBoxW / rectW, viewBoxH / rectH);
    return metersPerPixel * targetPx;
  }
  return Math.max(0.55, Math.min(2.4, viewBoxW * 0.0075));
}

/** Supprime un sommet ; refuse sous 3 sommets (un polygone fermé en exige au moins 3). */
export function removeVertex(vertices: CadVertex[], index: number): CadVertex[] | null {
  if (index < 0 || index >= vertices.length || vertices.length <= 3) return null;
  return vertices.filter((_, i) => i !== index);
}
