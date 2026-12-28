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

const FALLBACK_DARK = '#93A5BD';
const FALLBACK_LIGHT = '#5B6B82';
const NEAR_BLACK_ON_DARK = '#9FB2C8';
const NEAR_WHITE_ON_LIGHT = '#52657C';

function parseHexChannels(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Couleur de trait CAD lisible sur le fond du thème : les vraies couleurs
 * AutoCAD sont conservées, sauf le quasi-noir sur fond sombre et le
 * quasi-blanc sur fond clair (invisibles), remplacés par un gris lisible.
 * Le critère porte sur le canal le plus fort / le plus faible, pas sur la
 * luminance : un bleu pur AutoCAD reste bleu sur fond sombre.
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
  if (theme === 'dark' && peak < 0.11) return NEAR_BLACK_ON_DARK;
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
