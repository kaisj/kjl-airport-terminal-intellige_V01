/**
 * Épaisseurs de trait du canvas — qualité de rendu type AutoCAD.
 *
 * Le viewBox du plan est en mètres : une épaisseur fixe en unités monde
 * (ex. 0,45 m) donne des traits massifs à l'échelle d'un terminal.
 * Ici, les traits sont dimensionnés en **pixels écran** :
 *  - l'épaisseur réelle DXF (mm) est respectée quand elle est lisible,
 *  - bornée entre un minimum visible (~0,7 px : plus fin = aliasing gris)
 *    et un maximum sobre (~2,2 px : AutoCAD plafonne aussi l'affichage),
 *  - convertie en unités monde via le zoom courant (px par mètre).
 * Résultat : traits fins et nets à tous les zooms, zones plus présentes,
 * sélections franches — comme dans AutoCAD.
 */

/** Épaisseur utilisée quand le DXF ne donne aucune valeur exploitable. */
export const DEFAULT_CAD_LINEWEIGHT_MM = 0.18;

/** Épaisseur DXF exploitable (mm) ; défaut d'affichage sinon. */
export function cadLineWeightMm(lineWeightMm: number | undefined | null): number {
  if (typeof lineWeightMm !== 'number' || !Number.isFinite(lineWeightMm) || lineWeightMm <= 0) {
    return DEFAULT_CAD_LINEWEIGHT_MM;
  }
  return Math.min(lineWeightMm, 5);
}

function ppmUsable(pxPerMeter: number): boolean {
  return Number.isFinite(pxPerMeter) && pxPerMeter > 0;
}

/** Longueur monde (m) couvrant `px` pixels écran au zoom courant. */
export function strokeWorldForPx(px: number, pxPerMeter: number): number {
  if (!ppmUsable(pxPerMeter)) return Math.max(px * 0.05, 0.005);
  return px / pxPerMeter;
}

/**
 * Épaisseur monde (m) d'un trait CAD : épaisseur réelle (mm → m) bornée en
 * pixels écran [minPx, maxPx] pour rester visible sans devenir massif.
 */
export function cadStrokeWidthWorld(
  lineWeightMm: number | undefined | null,
  pxPerMeter: number,
  minPx = 0.7,
  maxPx = 2.4,
): number {
  const realM = cadLineWeightMm(lineWeightMm) / 1000;
  if (!ppmUsable(pxPerMeter)) return Math.max(realM, 0.02);
  const minM = minPx / pxPerMeter;
  const maxM = maxPx / pxPerMeter;
  return Math.min(Math.max(realM, minM), maxM);
}

/**
 * Taille monde (m) d'un repère BlockReference non déplié :
 * bornée à une petite emprise réelle (maxWorldM) et plafonnée en pixels écran
 * (maxPx) pour éviter les nuages de grands carrés en vue d'ensemble comme les
 * rectangles surdimensionnés en zoom rapproché.
 */
export function blockMarkerSizeWorld(
  pxPerMeter: number,
  maxWorldM = 0.28,
  maxPx = 5,
): number {
  if (!ppmUsable(pxPerMeter)) return maxWorldM;
  return Math.min(maxWorldM, maxPx / pxPerMeter);
}

const FALLBACK_DARK = '#A8B9D0';
const FALLBACK_LIGHT = '#5B6B82';
const NEAR_BLACK_ON_DARK = '#9FB2C8';
const NEAR_WHITE_ON_LIGHT = '#52657C';

function parseHexChannels(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

/**
 * Couleur de trait CAD lisible sur le fond du thème : les vraies couleurs
 * AutoCAD sont conservées, sauf le quasi-noir sur fond sombre et le
 * quasi-blanc sur fond clair (remplacés par un gris lisible). Sur thème sombre,
 * les couleurs sombres mais non noires (ex. #333333, #003300, #000066) sont
 * éclaircies en préservant leur teinte pour rester nettes sur le fond CAO.
 */
export function readableCadStrokeColor(
  trueColorHex: string | undefined | null,
  theme: 'light' | 'dark',
): string {
  const fallback = theme === 'dark' ? FALLBACK_DARK : FALLBACK_LIGHT;
  if (typeof trueColorHex !== 'string') return fallback;
  const rgb = parseHexChannels(trueColorHex);
  if (!rgb) return fallback;
  const [r, g, b] = rgb;
  const peak = Math.max(r, g, b) / 255;
  const floor = Math.min(r, g, b) / 255;
  if (theme === 'dark') {
    if (peak < 0.11) return NEAR_BLACK_ON_DARK;
    // Couleurs ternes ou très sombres sur fond CAO sombre : éclaircissement en teinte préservée.
    if (peak < 0.48) {
      const targetPeak = 0.72;
      const scale = targetPeak / peak;
      const sat = peak > 0 ? (peak - floor) / peak : 0;
      // Pour les gris sombres (faible saturation), ajoute un léger voile bleu-acier lisible.
      const lift = sat < 0.18 ? 14 : 24 * sat;
      return toHex(r * scale + lift * (1 - sat * 0.5), g * scale + lift * (1 - sat * 0.3), b * scale + lift);
    }
  }
  if (theme === 'light' && floor > 0.9) return NEAR_WHITE_ON_LIGHT;
  return trueColorHex;
}

export interface VisibleRect {
  ox: number;
  oy: number;
  w: number;
  h: number;
}

/**
 * Rectangle monde réellement visible dans le SVG (espace viewBox, Y vers le
 * bas), compte tenu du `preserveAspectRatio="meet"` : aux formats d'écran
 * différents du ratio du viewBox, des bandes latérales apparaissent.
 */
export function visibleRectForViewBox(
  vb: { x: number; y: number; w: number; h: number },
  rectW: number,
  rectH: number,
): VisibleRect {
  if (!(rectW > 0) || !(rectH > 0) || !(vb.w > 0) || !(vb.h > 0)) {
    return { ox: vb.x, oy: vb.y, w: vb.w, h: vb.h };
  }
  const ppm = Math.min(rectW / vb.w, rectH / vb.h);
  const w = rectW / ppm;
  const h = rectH / ppm;
  return { ox: vb.x - (w - vb.w) / 2, oy: vb.y - (h - vb.h) / 2, w, h };
}

/**
 * Une bbox WCS (Y vers le haut) croise-t-elle la vue (Y SVG vers le bas) ?
 * Sert au culling du rendu canvas des très gros plans.
 */
export function bboxVisibleInView(
  bbox: { minX: number; minY: number; maxX: number; maxY: number },
  view: VisibleRect,
): boolean {
  const wcsMaxY = -view.oy;
  const wcsMinY = -(view.oy + view.h);
  return (
    bbox.maxX >= view.ox &&
    bbox.minX <= view.ox + view.w &&
    bbox.maxY >= wcsMinY &&
    bbox.minY <= wcsMaxY
  );
}

/**
 * Une bbox WCS est-elle plus petite que `minPx` pixels écran dans ses deux
 * dimensions ? Sert à ignorer la poussière sub-pixel quand on dézoome sur un
 * DXF très dense (visuel inchangé, CPU divisé).
 */
export function bboxIsSubPixel(
  bbox: { minX: number; minY: number; maxX: number; maxY: number },
  pxPerMeter: number,
  minPx = 0.8,
): boolean {
  if (!ppmUsable(pxPerMeter) || !(minPx > 0)) return false;
  const w = bbox.maxX - bbox.minX;
  const h = bbox.maxY - bbox.minY;
  return Math.max(w, h) * pxPerMeter < minPx;
}

const EMPTY_DASH: number[] = [];
const dashPatternCache = new Map<string, number[]>();

/**
 * Parse et met en cache un `dashArray` SVG en tableau Canvas2D (`setLineDash`).
 * Évite d'allouer plusieurs tableaux par entité et par frame.
 */
export function parseDashPattern(dashArray?: string | null): number[] {
  if (!dashArray) return EMPTY_DASH;
  let cached = dashPatternCache.get(dashArray);
  if (cached) return cached;
  const parsed = dashArray
    .split(/[\s,]+/)
    .map((s) => parseFloat(s))
    .filter((n) => Number.isFinite(n) && n > 0);
  cached = parsed.length > 0 ? parsed : EMPTY_DASH;
  if (dashPatternCache.size < 256) dashPatternCache.set(dashArray, cached);
  return cached;
}

export interface SpatialBBoxItem {
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface SpatialGeomIndex {
  gridSize: number;
  minX: number;
  minY: number;
  cellW: number;
  cellH: number;
  cells: Array<number[] | undefined>;
  overflow: number[];
  total: number;
  seenStamp: Uint32Array;
  stamp: number;
}

/**
 * Index spatial par grille uniforme pour les plans DXF très denses.
 * Les entités couvrant trop de cellules vont dans `overflow` afin de garder
 * une mémoire bornée et des requêtes O(entités visibles).
 */
export function buildSpatialGeomIndex(
  items: readonly SpatialBBoxItem[],
  gridSize?: number,
): SpatialGeomIndex {
  const total = items.length;
  const size = gridSize ?? (total > 25_000 ? 64 : 32);
  const cells: Array<number[] | undefined> = new Array(size * size);
  const overflow: number[] = [];
  const seenStamp = new Uint32Array(total);

  if (total === 0) {
    return { gridSize: size, minX: 0, minY: 0, cellW: 1, cellH: 1, cells, overflow, total, seenStamp, stamp: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < total; i++) {
    const b = items[i].bbox;
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.minY) || !Number.isFinite(b.maxX) || !Number.isFinite(b.maxY)) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY) || spanX <= 0 || spanY <= 0) {
    for (let i = 0; i < total; i++) overflow.push(i);
    return { gridSize: size, minX: 0, minY: 0, cellW: 1, cellH: 1, cells, overflow, total, seenStamp, stamp: 0 };
  }

  const cellW = spanX / size;
  const cellH = spanY / size;
  const maxIdx = size - 1;
  const MAX_CELLS_PER_ITEM = 16;

  for (let i = 0; i < total; i++) {
    const b = items[i].bbox;
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.minY) || !Number.isFinite(b.maxX) || !Number.isFinite(b.maxY)) {
      continue;
    }
    const cx0 = Math.max(0, Math.min(maxIdx, Math.floor((b.minX - minX) / cellW)));
    const cx1 = Math.max(0, Math.min(maxIdx, Math.floor((b.maxX - minX) / cellW)));
    const cy0 = Math.max(0, Math.min(maxIdx, Math.floor((b.minY - minY) / cellH)));
    const cy1 = Math.max(0, Math.min(maxIdx, Math.floor((b.maxY - minY) / cellH)));
    if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MAX_CELLS_PER_ITEM) {
      overflow.push(i);
      continue;
    }
    for (let cy = cy0; cy <= cy1; cy++) {
      const row = cy * size;
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = row + cx;
        let bucket = cells[key];
        if (!bucket) { bucket = []; cells[key] = bucket; }
        bucket.push(i);
      }
    }
  }

  return { gridSize: size, minX, minY, cellW, cellH, cells, overflow, total, seenStamp, stamp: 0 };
}

/**
 * Remplit `out` avec les indices candidats intersectant la vue `view`
 * (zéro allocation de `Set`, dédoublonnage par compteur d'époque).
 */
export function querySpatialGeomIndex(
  index: SpatialGeomIndex,
  view: VisibleRect,
  out: number[] = [],
): number[] {
  out.length = 0;
  if (index.total === 0) return out;

  index.stamp += 1;
  if (index.stamp >= 0xfffffff0) {
    index.seenStamp.fill(0);
    index.stamp = 1;
  }
  const stamp = index.stamp;
  const seen = index.seenStamp;

  for (let k = 0; k < index.overflow.length; k++) {
    const idx = index.overflow[k];
    if (seen[idx] !== stamp) {
      seen[idx] = stamp;
      out.push(idx);
    }
  }

  const size = index.gridSize;
  const maxIdx = size - 1;
  const vMinX = view.ox;
  const vMaxX = view.ox + view.w;
  const vMaxY = -view.oy;
  const vMinY = -(view.oy + view.h);

  const cx0 = Math.max(0, Math.min(maxIdx, Math.floor((vMinX - index.minX) / index.cellW)));
  const cx1 = Math.max(0, Math.min(maxIdx, Math.floor((vMaxX - index.minX) / index.cellW)));
  const cy0 = Math.max(0, Math.min(maxIdx, Math.floor((vMinY - index.minY) / index.cellH)));
  const cy1 = Math.max(0, Math.min(maxIdx, Math.floor((vMaxY - index.minY) / index.cellH)));

  if (
    vMaxX < index.minX ||
    vMinX > index.minX + index.cellW * size ||
    vMaxY < index.minY ||
    vMinY > index.minY + index.cellH * size
  ) {
    return out;
  }

  for (let cy = cy0; cy <= cy1; cy++) {
    const row = cy * size;
    for (let cx = cx0; cx <= cx1; cx++) {
      const bucket = index.cells[row + cx];
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const idx = bucket[k];
        if (seen[idx] !== stamp) {
          seen[idx] = stamp;
          out.push(idx);
        }
      }
    }
  }
  return out;
}
