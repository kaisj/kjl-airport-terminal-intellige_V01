import { describe, expect, it } from 'vitest';
import {
  bboxIsSubPixel,
  bboxVisibleInView,
  blockMarkerSizeWorld,
  buildSpatialGeomIndex,
  cadLineWeightMm,
  cadStrokeWidthWorld,
  parseDashPattern,
  querySpatialGeomIndex,
  readableCadStrokeColor,
  strokeWorldForPx,
  visibleRectForViewBox,
} from '../src/engines/renderStrokeEngine';
import { importDxfFile } from '../src/engines/dxfParser';

describe('renderStrokeEngine — screen-space CAD strokes', () => {
  it('cadLineWeightMm defaults and caps absurd values', () => {
    expect(cadLineWeightMm(undefined)).toBe(0.18);
    expect(cadLineWeightMm(null)).toBe(0.18);
    expect(cadLineWeightMm(-1)).toBe(0.18);
    expect(cadLineWeightMm(0)).toBe(0.18);
    expect(cadLineWeightMm(0.5)).toBe(0.5);
    expect(cadLineWeightMm(99)).toBe(5);
  });

  it('clamps real lineweights to a visible ~0.7 px minimum at fit zoom', () => {
    // ppm=7 (plan de terminal ajusté à l'écran) : 0,25 mm réel = 0,00175 px,
    // donc le minimum écran de 0,7 px s'applique (0,1 m monde).
    expect(cadStrokeWidthWorld(0.25, 7)).toBeCloseTo(0.7 / 7, 9);
    expect(cadStrokeWidthWorld(undefined, 7)).toBeCloseTo(0.7 / 7, 9);
  });

  it('honours real lineweights when zoomed in, capped at maxPx', () => {
    // ppm=700 : 1 mm réel = 0,7 px (dans [0.7, 2.4]) → valeur réelle.
    expect(cadStrokeWidthWorld(1, 700)).toBeCloseTo(0.001, 9);
    expect(cadStrokeWidthWorld(2, 700)).toBeCloseTo(0.002, 9);
    // ppm=7000 : 2 mm réel = 14 px → plafonné à 2,4 px.
    expect(cadStrokeWidthWorld(2, 7000)).toBeCloseTo(2.4 / 7000, 9);
  });

  it('falls back safely when the zoom is unknown (first paint)', () => {
    expect(cadStrokeWidthWorld(0.25, 0)).toBe(0.02);
    expect(strokeWorldForPx(2.2, 7)).toBeCloseTo(2.2 / 7, 9);
    expect(strokeWorldForPx(2.2, 0)).toBeCloseTo(0.11, 9);
  });

  it('keeps true AutoCAD colors, only rescuing invisible near-black / near-white', () => {
    // Couleurs franches conservées telles quelles (bleu pur inclus).
    expect(readableCadStrokeColor('#0000FF', 'dark')).toBe('#0000FF');
    expect(readableCadStrokeColor('#FF0000', 'dark')).toBe('#FF0000');
    expect(readableCadStrokeColor('#00FF00', 'light')).toBe('#00FF00');
    expect(readableCadStrokeColor('#FFFFFF', 'dark')).toBe('#FFFFFF');
    expect(readableCadStrokeColor('#000000', 'light')).toBe('#000000');
    // Quasi-noir sur fond sombre / quasi-blanc sur fond clair → gris lisible.
    expect(readableCadStrokeColor('#050505', 'dark')).toBe('#9FB2C8');
    expect(readableCadStrokeColor('#111111', 'dark')).toBe('#9FB2C8');
    expect(readableCadStrokeColor('#FFFFFF', 'light')).toBe('#52657C');
    expect(readableCadStrokeColor('#F8F8F8', 'light')).toBe('#52657C');
    // Valeurs inexploitables → défauts de thème.
    expect(readableCadStrokeColor(undefined, 'dark')).toBe('#A8B9D0');
    expect(readableCadStrokeColor('not-a-color', 'light')).toBe('#5B6B82');
    // Couleurs sombres mais non noires sur fond sombre → éclaircies en gardant leur teinte.
    const liftedGray = readableCadStrokeColor('#333333', 'dark');
    expect(liftedGray).not.toBe('#333333');
    expect(parseInt(liftedGray.slice(1, 3), 16)).toBeGreaterThan(160);
    const liftedGreen = readableCadStrokeColor('#004000', 'dark');
    expect(parseInt(liftedGreen.slice(3, 5), 16)).toBeGreaterThan(150);
    expect(parseInt(liftedGreen.slice(3, 5), 16)).toBeGreaterThan(parseInt(liftedGreen.slice(1, 3), 16));
    const liftedNavy = readableCadStrokeColor('#000066', 'dark');
    expect(parseInt(liftedNavy.slice(5, 7), 16)).toBeGreaterThan(170);
    expect(parseInt(liftedNavy.slice(5, 7), 16)).toBeGreaterThan(parseInt(liftedNavy.slice(1, 3), 16));
  });
});

describe('dxfParser — lineweight capture (code 370)', () => {
  const dxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$INSUNITS', '70', '6',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    // Calque WALLS : rouge ACI 1, épaisseur 0,50 mm (370 = 50).
    '0', 'LAYER', '2', 'WALLS', '62', '1', '70', '0', '370', '50',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // Entité avec épaisseur explicite 1,00 mm (370 = 100).
    '0', 'LWPOLYLINE', '5', 'A1', '8', 'WALLS', '70', '1', '62', '1', '370', '100',
    '10', '0', '20', '0', '10', '20', '20', '0', '10', '20', '20', '10', '10', '0', '20', '10',
    // Entité BYLAYER → hérite des 0,50 mm du calque.
    '0', 'LWPOLYLINE', '5', 'B2', '8', 'WALLS', '70', '1',
    '10', '30', '20', '0', '10', '40', '20', '0', '10', '40', '20', '10', '10', '30', '20', '10',
    // Hairline explicite (370 = 0) sur un calque inconnu → 0,13 mm.
    '0', 'LINE', '5', 'C3', '8', 'UNKNOWN', '370', '0',
    '10', '0', '20', '20', '11', '5', '21', '25',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  it('stores entity/BYLAYER lineweights in millimetres on geometries', () => {
    const res = importDxfFile(dxf, 'lw.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SINGLE_LEVEL',
      excludedLayers: [],
      originOffset: { x: 0, y: 0 },
    });
    const byHandle = new Map(res.geometries.map((g) => [g.dwgHandle, g]));
    expect(byHandle.get('A1')?.lineWeight).toBeCloseTo(1.0, 9);
    expect(byHandle.get('B2')?.lineWeight).toBeCloseTo(0.5, 9);
    expect(byHandle.get('C3')?.lineWeight).toBeCloseTo(0.13, 9);
    // Plus d'épaisseur monde figée (0,45 m) injectée par le parser.
    expect(res.geometries.every((g) => g.strokeWidth === undefined)).toBe(true);
  });
});

describe('renderStrokeEngine — visible rect & canvas culling', () => {
  it('visibleRectForViewBox matches the meet letterboxing of clientToWcs', () => {
    // ViewBox 100×50 m dans un écrans 800×800 px : ppm = min(8, 16) = 8,
    // hauteur visible = 100 m → débordement vertical de 25 m de chaque côté.
    const v = visibleRectForViewBox({ x: 0, y: -50, w: 100, h: 50 }, 800, 800);
    expect(v).toEqual({ ox: 0, oy: -75, w: 100, h: 100 });
    // Écran au ratio du viewBox : aucun débordement.
    const fit = visibleRectForViewBox({ x: 10, y: 20, w: 100, h: 50 }, 1000, 500);
    expect(fit).toEqual({ ox: 10, oy: 20, w: 100, h: 50 });
    // Dimensions inexploitables → le viewBox lui-même.
    expect(visibleRectForViewBox({ x: 1, y: 2, w: 10, h: 10 }, 0, 0)).toEqual({ ox: 1, oy: 2, w: 10, h: 10 });
  });

  it('bboxVisibleInView handles the WCS/SVG Y flip', () => {
    // Vue SVG oy=-75 h=100 : WCS visibles Y ∈ [-25, 75].
    const view = { ox: 0, oy: -75, w: 100, h: 100 };
    expect(bboxVisibleInView({ minX: 10, minY: 10, maxX: 20, maxY: 20 }, view)).toBe(true);
    expect(bboxVisibleInView({ minX: -50, minY: 10, maxX: -10, maxY: 20 }, view)).toBe(false);
    expect(bboxVisibleInView({ minX: 10, minY: 80, maxX: 20, maxY: 90 }, view)).toBe(false);
    expect(bboxVisibleInView({ minX: 10, minY: -40, maxX: 20, maxY: -30 }, view)).toBe(false);
    // Chevauchement partiel en bord de vue → visible.
    expect(bboxVisibleInView({ minX: 95, minY: 70, maxX: 120, maxY: 80 }, view)).toBe(true);
    expect(bboxVisibleInView({ minX: 10, minY: 70, maxX: 20, maxY: 90 }, view)).toBe(true);
  });

  it('blockMarkerSizeWorld stays bounded in world meters and screen pixels', () => {
    // Vue d'ensemble (ppm=2) : plafonné à 0,28 m (0,56 px écran → masqué < 1,5 px).
    expect(blockMarkerSizeWorld(2)).toBeCloseTo(0.28, 9);
    // Zoom intermédiaire (ppm=15) : 0,28 m = 4,2 px (propre, non envahissant).
    expect(blockMarkerSizeWorld(15)).toBeCloseTo(0.28, 9);
    // Zoom rapproché (ppm=50) : plafonné à 5 px (0,10 m).
    expect(blockMarkerSizeWorld(50)).toBeCloseTo(5 / 50, 9);
    // Zoom extrême (ppm=200) : reste 5 px (0,025 m), ne grossit jamais.
    expect(blockMarkerSizeWorld(200)).toBeCloseTo(5 / 200, 9);
    // Zoom inconnu : repli sûr.
    expect(blockMarkerSizeWorld(0)).toBeCloseTo(0.28, 9);
  });

  it('bboxIsSubPixel culls tiny screen-space entities when zoomed out', () => {
    expect(bboxIsSubPixel({ minX: 0, minY: 0, maxX: 0.2, maxY: 0.1 }, 2, 0.8)).toBe(true);
    expect(bboxIsSubPixel({ minX: 0, minY: 0, maxX: 0.2, maxY: 0.1 }, 10, 0.8)).toBe(false);
    expect(bboxIsSubPixel({ minX: 0, minY: 0, maxX: 1, maxY: 0.01 }, 2, 0.8)).toBe(false);
    expect(bboxIsSubPixel({ minX: 0, minY: 0, maxX: 0.1, maxY: 0.1 }, 0, 0.8)).toBe(false);
  });

  it('parseDashPattern caches parsed arrays and returns a shared empty array for solid lines', () => {
    const emptyA = parseDashPattern('');
    const emptyB = parseDashPattern(undefined);
    expect(emptyA).toEqual([]);
    expect(emptyA).toBe(emptyB);

    const d1 = parseDashPattern('4 2, 1');
    const d2 = parseDashPattern('4 2, 1');
    expect(d1).toEqual([4, 2, 1]);
    expect(d1).toBe(d2);
  });

  it('spatial grid index returns visible and overflow items without duplicates (WCS/SVG Y flip)', () => {
    const items = [
      { bbox: { minX: 0, minY: 0, maxX: 10, maxY: 10 } },     // 0: bottom-left
      { bbox: { minX: 90, minY: 90, maxX: 100, maxY: 100 } }, // 1: top-right
      { bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 } },   // 2: oversized → overflow
      { bbox: { minX: 40, minY: 40, maxX: 60, maxY: 60 } },   // 3: center spanning multiple cells
    ];
    const index = buildSpatialGeomIndex(items, 8);
    expect(index.overflow).toContain(2);

    // Vue SVG couvrant WCS X ∈ [0, 20], Y ∈ [0, 20] (SVG oy = -20, h = 20)
    const out: number[] = [];
    querySpatialGeomIndex(index, { ox: 0, oy: -20, w: 20, h: 20 }, out);
    expect(out).toContain(0);
    expect(out).toContain(2);
    expect(out).not.toContain(1);
    expect(out).not.toContain(3);

    // Vue couvrant le centre : l'item 3 ne doit apparaître qu'une seule fois.
    querySpatialGeomIndex(index, { ox: 35, oy: -65, w: 30, h: 30 }, out);
    expect(out.filter((i) => i === 3)).toHaveLength(1);
    expect(out).toContain(2);
    expect(out).not.toContain(0);
    expect(out).not.toContain(1);
  });
});
