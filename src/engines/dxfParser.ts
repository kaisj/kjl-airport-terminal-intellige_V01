/**
 * DXF ASCII Parser — Flexible multi-floor CAD importer without AutoCAD dependency.
 * Upgraded from kaisj/autocad-plan-intelligence with:
 *   - Multi-level routing (single level assignment OR auto-split by layer prefix/token)
 *   - Layer filtering/cleaning preview (for real uncleaned DXF files!)
 *   - Bulge arcs (group 42), LWPOLYLINE, POLYLINE/VERTEX, CIRCLE, ELLIPSE, LINE, ARC, TEXT, MTEXT
 *   - $INSUNITS detection with explicit Unitless warning
 *   - Exact origin offset & unit conversion
 */
import type {
  CadVertex,
  Drawing,
  DrawingUnits,
  EntityGeometry,
  Layer,
  Level,
  Point2D,
} from '../schema/types';
import {
  analyzeRawGeometry,
  createEntityGeometry,
  hashString,
  UNIT_TO_METERS,
} from './geometryEngine';

const INSUNITS_MAP: Record<number, DrawingUnits> = {
  0: 'Unitless',
  1: 'Inches',
  2: 'Feet',
  4: 'Millimeters',
  5: 'Centimeters',
  6: 'Meters',
};

const ACI_HEX: Record<number, string> = {
  1: '#EF4444', 2: '#EAB308', 3: '#22C55E', 4: '#06B6D4', 5: '#3B82F6',
  6: '#D946EF', 7: '#64748B', 8: '#475569', 9: '#94A3B8', 30: '#F97316',
  40: '#F59E0B', 140: '#0284C7',
};

export interface DxfTextItem {
  handle: string;
  layer: string;
  text: string;
  position: Point2D;
}

export interface DxfInspectionSummary {
  fileName: string;
  detectedUnits: DrawingUnits;
  entityCounts: Record<string, number>;
  closedContourCount: number;
  openEntityCount: number;
  textCount: number;
  layers: Array<{ name: string; colorHex: string; count: number; closedCount: number; suggestedLevelHint: string | null }>;
  warnings: string[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface DxfImportOptions {
  /** Target level when mode='SINGLE_LEVEL' */
  targetLevelId: string;
  mode: 'SINGLE_LEVEL' | 'SPLIT_BY_LAYER_MAP';
  /** Map layer name -> levelId when splitting a multi-floor DXF */
  layerToLevelMap?: Record<string, string>;
  /** Exclude layers user unchecked during cleaning step */
  excludedLayers?: string[];
  /** Override detected units (useful for Unitless DXFs!) */
  overrideUnits?: DrawingUnits;
  /** Translate imported coordinates by this offset (in target meters) */
  originOffset?: Point2D;
  /** Only turn layers matching these prefixes into candidate zones (empty = all closed) */
  zoneLayerFilter?: string[];
  /** Optional scale multiplier applied after unit conversion */
  scaleMultiplier?: number;
}

export interface DxfImportResult {
  drawing: Drawing;
  layers: Layer[];
  geometries: EntityGeometry[];
  texts: DxfTextItem[];
  candidateZoneGeomIds: string[];
  warnings: string[];
  detectedUnits: DrawingUnits;
}

/**
 * Garde-fou anti-orphelins : si le niveau cible d'un import n'existe pas dans
 * le projet récepteur (ex. assistant monté sous un ancien projet), les
 * géométries/calques importés sont rattachés au niveau de repli plutôt que
 * de devenir invisibles (le Canvas filtre strictement par niveau actif).
 */
export function sanitizeImportedLevels(
  geometries: EntityGeometry[],
  layers: Layer[],
  validLevelIds: ReadonlySet<string> | readonly string[],
  fallbackLevelId: string,
): { geometries: EntityGeometry[]; layers: Layer[] } {
  const valid = validLevelIds instanceof Set ? validLevelIds : new Set(validLevelIds);
  return {
    geometries: geometries.map((g) => (valid.has(g.levelId) ? g : { ...g, levelId: fallbackLevelId })),
    layers: layers.map((l) => (l.levelId && valid.has(l.levelId) ? l : { ...l, levelId: fallbackLevelId })),
  };
}

/** Premier niveau réellement importé (pour basculer l'éditeur dessus après import). */
export function firstImportedLevelId(geometries: EntityGeometry[], layers: Layer[]): string | null {
  return geometries[0]?.levelId ?? layers.find((l) => l.levelId)?.levelId ?? null;
}

interface ParsedPair { code: number; value: string; }

interface RawLayerInfo {
  name: string; aci: number; flags: number; count: number; closedCount: number; lineWeight: number;
}

interface RawDxfParseResult {
  detectedUnits: DrawingUnits;
  insunitsFound: boolean;
  layers: Map<string, RawLayerInfo>;
  entities: RawDxfEntity[];
  blockDefs: Map<string, BlockDef>;
}

/** Cède le thread principal au navigateur (barre de progression / repaint). */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function guessLevelHint(layerName: string): string | null {
  const u = layerName.toUpperCase();
  if (/(^|[-_\s])(BHS|SS|B1|L-1|LVL-1|UNDER|SOUS[-_\s]?SOL|BASEMENT)([-_\s]|$)/.test(u)) return 'L-1';
  if (/(^|[-_\s])(RDC|L0|LVL0|GF|GROUND|ARR|LANDSIDE)([-_\s]|$)/.test(u)) return 'L0';
  if (/(^|[-_\s])(R\+?1|L1|LVL1|F1|FIRST|DEP|AIRSIDE|ETAGE[-_\s]?1)([-_\s]|$)/.test(u)) return 'L1';
  if (/(^|[-_\s])(R\+?2|L2|LVL2|F2|MEZ|MEZZANINE|LOUNGE)([-_\s]|$)/.test(u)) return 'L2';
  return null;
}

function aciToHex(aci: number): string {
  return ACI_HEX[Math.abs(aci)] ?? '#64748B';
}

function cleanMText(raw: string): string {
  return raw
    .replace(/\\P/gi, ' ')
    .replace(/\{|\}/g, '')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface HatchPath {
  points: CadVertex[];
  closed: boolean;
}

interface RawDxfEntity {
  type: string; handle: string; layer: string; aci: number; lineWeight: number; closed: boolean;
  elevation: number; vertices: CadVertex[]; x1: number; y1: number; x2: number; y2: number;
  radius: number; startAngle: number; endAngle: number; ratio: number; text: string; blockName: string;
  scaleX: number; scaleY: number; scaleZ: number; rotationDeg: number;
  paperSpace: boolean;
  hatchPaths: HatchPath[];
  hatchPattern: string;
}

interface BlockDef {
  baseX: number;
  baseY: number;
  entities: RawDxfEntity[];
}

function* parseDxfRawGen(content: string): Generator<number, RawDxfParseResult> {
  // Construction des couples code/valeur par morceaux : sur un DXF de
  // dizaines de Mo, un split+parseInt synchrones bloquent l'onglet
  // (« Page ne répondant pas ») — le générateur rend la main régulièrement.
  const lines = content.split(/\r\n|\r|\n/);
  const pairs: ParsedPair[] = [];
  for (let li = 0; li + 1 < lines.length; li += 2) {
    const code = parseInt(lines[li].trim(), 10);
    if (!Number.isNaN(code)) pairs.push({ code, value: lines[li + 1].trim() });
    if (li > 0 && li % 200_000 === 0) yield li / lines.length;
  }
  // Le générateur conserve ses locales entre les yields : sans ceci, le
  // tableau des lignes (~3M chaînes sur 58 Mo) resterait en mémoire pendant
  // tout le parsing — pic mémoire garanti. Les couples suffisent ensuite.
  lines.length = 0;
  let detectedUnits: DrawingUnits = 'Unitless';
  let insunitsFound = false;
  const layers = new Map<string, { name: string; aci: number; flags: number; count: number; closedCount: number; lineWeight: number }>();
  const entities: RawDxfEntity[] = [];
  const blockDefs = new Map<string, BlockDef>();

  let section = '';
  let currentHeaderVar = '';
  let i = 0;

  const num = (v: string) => parseFloat(v) || 0;

  // Lit une entité DXF à partir du code 0 courant (pairs[i].code === 0) et
  // avance `i` au code 0 suivant. Cas composés gérés : POLYLINE/VERTEX et
  // frontières HATCH (boucles polyline + arêtes ligne/arc/polyline).
  const readEntity = (): RawDxfEntity | null => {
    if (i >= pairs.length || pairs[i].code !== 0) return null;
    const type = pairs[i].value.toUpperCase();
    let handle = `DXF_${i}`;
    let layer = '0';
    let aci = 256;
    let lineWeight = -1;
    let closedFlag = 0;
    let elevation = 0;
    let paperSpace = false;
    const vertices: CadVertex[] = [];
    let curV: CadVertex | null = null;
    let x1 = 0, y1 = 0, x2 = 0, y2 = 0, radius = 0, startAngle = 0, endAngle = 360, ratio = 1;
    let text = '';
    let blockName = '';
    let scaleX = 1, scaleY = 1, scaleZ = 1, rotationDeg = 0;
    const hatchPaths: HatchPath[] = [];
    let hatchPattern = '';

    i++;
    if (type === 'HATCH') {
      // Parser dédié : les frontières précèdent la définition du motif.
      const pushPt = (pts: CadVertex[], pt: CadVertex) => {
        const last = pts[pts.length - 1];
        if (last && Math.abs(last.x - pt.x) < 1e-9 && Math.abs(last.y - pt.y) < 1e-9) return;
        pts.push(pt);
      };
      const skipEdgeBody = () => {
        // Arête non gérée (ellipse/spline) : consommer jusqu'à la prochaine
        // arête (72 suivi d'un 10/11) sans avaler ce 72.
        while (i < pairs.length && pairs[i].code !== 0) {
          if (pairs[i].code === 92) break;
          if (pairs[i].code === 72 && (pairs[i + 1]?.code === 10 || pairs[i + 1]?.code === 11)) break;
          i++;
        }
      };
      // Frontières terminées au code 0, au prochain 92 (boucle suivante)
      // ou au 2 du motif (section motif, après toutes les frontières).
      const atPathBoundary = () => i >= pairs.length || pairs[i].code === 0 || pairs[i].code === 92 || pairs[i].code === 2;
      while (i < pairs.length && pairs[i].code !== 0) {
        const c = pairs[i].code;
        const v = pairs[i].value;
        if (c === 5) { handle = v; i++; }
        else if (c === 8) { layer = v; i++; }
        else if (c === 62) { aci = parseInt(v, 10) || 256; i++; }
        else if (c === 370) { lineWeight = parseInt(v, 10); i++; }
        else if (c === 67) { paperSpace = parseInt(v, 10) === 1; i++; }
        else if (c === 92) {
          const pathType = parseInt(v, 10) || 0;
          i++;
          if ((pathType & 1) === 1) {
            // Frontière polyline : 72 fermé, 93 nb sommets, 10/20/42…
            let closed = false;
            const pts: CadVertex[] = [];
            while (!atPathBoundary()) {
              const cc = pairs[i].code;
              if (cc === 72) closed = parseInt(pairs[i].value, 10) === 1;
              else if (cc === 10) pts.push({ x: num(pairs[i].value), y: 0, bulge: 0 });
              else if (cc === 20 && pts.length) pts[pts.length - 1].y = num(pairs[i].value);
              else if (cc === 42 && pts.length) pts[pts.length - 1].bulge = num(pairs[i].value);
              i++;
            }
            if (pts.length >= 2) hatchPaths.push({ points: pts, closed });
          } else {
            // Frontière par arêtes : 93 nb d'arêtes, puis 72 type + paramètres.
            let edgeCountSeen = false;
            const pts: CadVertex[] = [];
            while (!atPathBoundary()) {
              const cc = pairs[i].code;
              if (cc === 93 && !edgeCountSeen) { edgeCountSeen = true; i++; continue; }
              if (cc !== 72) { i++; continue; }
              const edgeType = parseInt(pairs[i].value, 10) || 0;
              i++;
              if (edgeType === 1) {
                let sx = 0, sy = 0, ex = 0, ey = 0;
                while (!atPathBoundary() && pairs[i].code !== 72) {
                  const ec = pairs[i].code;
                  if (ec === 10) sx = num(pairs[i].value);
                  else if (ec === 20) sy = num(pairs[i].value);
                  else if (ec === 11) ex = num(pairs[i].value);
                  else if (ec === 21) ey = num(pairs[i].value);
                  i++;
                }
                pushPt(pts, { x: sx, y: sy, bulge: 0 });
                pushPt(pts, { x: ex, y: ey, bulge: 0 });
              } else if (edgeType === 2) {
                let cx = 0, cy = 0, r = 0, a0 = 0, a1 = 0, ccw = true;
                while (!atPathBoundary() && pairs[i].code !== 72) {
                  const ec = pairs[i].code;
                  if (ec === 10) cx = num(pairs[i].value);
                  else if (ec === 20) cy = num(pairs[i].value);
                  else if (ec === 40) r = num(pairs[i].value);
                  else if (ec === 50) a0 = num(pairs[i].value);
                  else if (ec === 51) a1 = num(pairs[i].value);
                  else if (ec === 70) ccw = parseInt(pairs[i].value, 10) === 1;
                  i++;
                }
                let rs = (a0 * Math.PI) / 180;
                let re = (a1 * Math.PI) / 180;
                if (ccw) { while (re <= rs) re += Math.PI * 2; }
                else { while (re >= rs) re -= Math.PI * 2; }
                const steps = Math.max(2, Math.min(48, Math.ceil(Math.abs(re - rs) / (Math.PI / 12))));
                for (let k = 0; k <= steps; k++) {
                  const a = rs + ((re - rs) * k) / steps;
                  pushPt(pts, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), bulge: 0 });
                }
              } else if (edgeType === 5) {
                // Arête polyline : 93 nb sommets, 10/20/42…
                while (!atPathBoundary() && pairs[i].code !== 72) {
                  const ec = pairs[i].code;
                  if (ec === 10) pts.push({ x: num(pairs[i].value), y: 0, bulge: 0 });
                  else if (ec === 20 && pts.length) pts[pts.length - 1].y = num(pairs[i].value);
                  else if (ec === 42 && pts.length) pts[pts.length - 1].bulge = num(pairs[i].value);
                  i++;
                }
              } else {
                skipEdgeBody();
              }
            }
            if (pts.length >= 2) hatchPaths.push({ points: pts, closed: true });
          }
        }
        else if (c === 2 && !hatchPattern) { hatchPattern = v; i++; }
        else i++;
      }
    } else {
      while (i < pairs.length && pairs[i].code !== 0) {
        const q = pairs[i];
        switch (q.code) {
          case 5: handle = q.value; break;
          case 8: layer = q.value; break;
          case 62: aci = parseInt(q.value, 10) || 256; break;
          case 370: lineWeight = parseInt(q.value, 10); break;
          case 67: paperSpace = parseInt(q.value, 10) === 1; break;
          case 70: closedFlag = parseInt(q.value, 10) || 0; break;
          case 38: elevation = parseFloat(q.value) || 0; break;
          case 2: blockName = q.value; break;
          case 10: {
            const v = parseFloat(q.value) || 0;
            if (type === 'LWPOLYLINE') {
              if (curV) vertices.push(curV);
              curV = { x: v, y: 0, bulge: 0 };
            } else x1 = v;
            break;
          }
          case 20: {
            const v = parseFloat(q.value) || 0;
            if (type === 'LWPOLYLINE' && curV) curV.y = v;
            else y1 = v;
            break;
          }
          case 41:
            if (type === 'INSERT') scaleX = parseFloat(q.value) || 1;
            break;
          case 42: {
            const b = parseFloat(q.value) || 0;
            if (type === 'LWPOLYLINE' && curV) curV.bulge = b;
            else if (type === 'INSERT') scaleY = b || 1;
            break;
          }
          case 43:
            if (type === 'INSERT') scaleZ = parseFloat(q.value) || 1;
            break;
          case 11: x2 = parseFloat(q.value) || 0; break;
          case 21: y2 = parseFloat(q.value) || 0; break;
          case 40:
            if (type === 'ELLIPSE') ratio = parseFloat(q.value) || 1;
            else radius = parseFloat(q.value) || 0;
            break;
          case 50:
            if (type === 'INSERT') rotationDeg = parseFloat(q.value) || 0;
            else startAngle = parseFloat(q.value) || 0;
            break;
          case 51: endAngle = parseFloat(q.value) || 0; break;
          case 1:
          case 3: text += q.value; break;
        }
        i++;
      }
      if (curV) vertices.push(curV);

      // Handle classic POLYLINE ... VERTEX ... SEQEND
      if (type === 'POLYLINE') {
        while (i < pairs.length) {
          if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'VERTEX') {
            i++;
            let vx = 0, vy = 0, vb = 0;
            while (i < pairs.length && pairs[i].code !== 0) {
              if (pairs[i].code === 10) vx = parseFloat(pairs[i].value) || 0;
              if (pairs[i].code === 20) vy = parseFloat(pairs[i].value) || 0;
              if (pairs[i].code === 42) vb = parseFloat(pairs[i].value) || 0;
              i++;
            }
            vertices.push({ x: vx, y: vy, bulge: vb });
          } else if (pairs[i].code === 0 && pairs[i].value.toUpperCase() === 'SEQEND') {
            i++;
            while (i < pairs.length && pairs[i].code !== 0) i++;
            break;
          } else {
            break;
          }
        }
      }
    }

    const isClosed =
      type === 'CIRCLE' ||
      type === 'ELLIPSE' ||
      ((type === 'LWPOLYLINE' || type === 'POLYLINE') && (closedFlag & 1) === 1 && vertices.length >= 3);

    return {
      type, handle, layer, aci, lineWeight, closed: isClosed, elevation,
      vertices, x1, y1, x2, y2, radius, startAngle, endAngle, ratio,
      text: cleanMText(text), blockName, scaleX, scaleY, scaleZ, rotationDeg,
      paperSpace, hatchPaths, hatchPattern,
    };
  };

  let lastProgressI = 0;
  while (i < pairs.length) {
    if (i - lastProgressI > 30_000) {
      // Libère les couples déjà consommés (le curseur n'avance jamais en
      // arrière) pour contenir le pic mémoire des très gros DXF.
      for (let pi = lastProgressI; pi < i; pi++) (pairs as unknown as Array<ParsedPair | null>)[pi] = null;
      lastProgressI = i;
      yield i / pairs.length;
    }
    const p = pairs[i];
    if (p.code === 0 && p.value === 'SECTION') {
      section = pairs[i + 1]?.code === 2 ? pairs[i + 1].value.toUpperCase() : '';
      i += 2;
      continue;
    }
    if (p.code === 0 && p.value === 'ENDSEC') {
      section = '';
      i++;
      continue;
    }

    if (section === 'HEADER') {
      if (p.code === 9) currentHeaderVar = p.value;
      else if (currentHeaderVar === '$INSUNITS' && p.code === 70) {
        insunitsFound = true;
        detectedUnits = INSUNITS_MAP[parseInt(p.value, 10)] ?? 'Unitless';
      }
      i++;
      continue;
    }

    if (section === 'TABLES' && p.code === 0 && p.value === 'LAYER') {
      let name = '0', aci = 7, flags = 0, lw = 25;
      i++;
      while (i < pairs.length && pairs[i].code !== 0) {
        if (pairs[i].code === 2) name = pairs[i].value;
        if (pairs[i].code === 62) aci = parseInt(pairs[i].value, 10) || 7;
        if (pairs[i].code === 70) flags = parseInt(pairs[i].value, 10) || 0;
        if (pairs[i].code === 370) { const parsedLw = parseInt(pairs[i].value, 10); if (Number.isFinite(parsedLw)) lw = parsedLw; }
        i++;
      }
      layers.set(name, { name, aci, flags, count: 0, closedCount: 0, lineWeight: lw });
      continue;
    }

    if (section === 'BLOCKS' && p.code === 0 && p.value === 'BLOCK') {
      let bname = '';
      let bx = 0, by = 0;
      i++;
      while (i < pairs.length && pairs[i].code !== 0) {
        if (pairs[i].code === 2) bname = pairs[i].value;
        else if (pairs[i].code === 10) bx = num(pairs[i].value);
        else if (pairs[i].code === 20) by = num(pairs[i].value);
        i++;
      }
      const defEnts: RawDxfEntity[] = [];
      let defReadCount = 0;
      while (i < pairs.length && pairs[i].code === 0 && pairs[i].value.toUpperCase() !== 'ENDBLK') {
        const ent = readEntity();
        defReadCount++;
        if (defReadCount % 1_000 === 0) yield i / pairs.length;
        if (ent && ent.type !== 'SEQEND') defEnts.push(ent);
      }
      if (i < pairs.length && pairs[i].code === 0) i++; // ENDBLK
      while (i < pairs.length && pairs[i].code !== 0) i++;
      if (bname) blockDefs.set(bname, { baseX: bx, baseY: by, entities: defEnts });
      continue;
    }

    if (section === 'ENTITIES' && p.code === 0) {
      const ent = readEntity();
      if (ent && !ent.paperSpace) {
        if (!layers.has(ent.layer)) layers.set(ent.layer, { name: ent.layer, aci: 7, flags: 0, count: 0, closedCount: 0, lineWeight: 25 });
        const info = layers.get(ent.layer)!;
        info.count++;
        if (ent.closed) info.closedCount++;
        entities.push(ent);
      }
      continue;
    }

    i++;
  }

  return { detectedUnits, insunitsFound, layers, entities, blockDefs };
}

function parseDxfRaw(content: string): RawDxfParseResult {
  const gen = parseDxfRawGen(content);
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value;
}

async function parseDxfRawAsync(
  content: string,
  onProgress?: (p: number) => void,
): Promise<RawDxfParseResult> {
  const gen = parseDxfRawGen(content);
  let step = gen.next();
  while (!step.done) {
    onProgress?.(step.value);
    await tick();
    step = gen.next();
  }
  onProgress?.(1);
  return step.value;
}

// --- Expansion des références de blocs (INSERT) en espace DXF brut ---
// Les définitions de blocs (section BLOCKS) sont instanciées à leur
// transformation d'insertion (base, échelle, rotation, translation).
// Les enfants reçoivent un handle « <insert>#<n> » : le marqueur INSERT
// d'origine reste présent (détection d'ouvertures), les enfants portent
// le vrai dessin (rectangle de poteau, battant de porte, mobilier…).

interface Xform { a: number; b: number; c: number; d: number; e: number; f: number }

function composeXform(m: Xform, n: Xform): Xform {
  // Applique d'abord n, puis m.
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

function applyXform(m: Xform, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

function insertXform(ins: RawDxfEntity, baseX: number, baseY: number): Xform {
  const rot = (ins.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const sx = ins.scaleX || 1, sy = ins.scaleY || 1;
  const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
  return { a, b, c, d, e: ins.x1 - (a * baseX + c * baseY), f: ins.y1 - (b * baseX + d * baseY) };
}

const MAX_BLOCK_DEPTH = 6;
// Plafonds anti-crash pour les très gros plans (ex. PTB 13 : 58 Mo, ~9 000
// INSERT) : sans plafond, le dépliage peut générer des centaines de milliers
// de géométries et figer l'onglet pendant l'import. Au-delà du budget, les
// INSERT restent des repères BlockReference (le plan reste navigable).
export const MAX_EXPANDED_CHILDREN = 150_000;
const MAX_CHILDREN_PER_INSERT = 2_000;
const MAX_BLOCK_DEF_ENTITIES = 2_000;

export interface BlockExpansionStats {
  expandedCount: number;
  cappedInsertCount: number;
  oversizedInsertCount: number;
}

function* expandBlockEntitiesGen(
  entities: RawDxfEntity[],
  blockDefs: Map<string, BlockDef>,
): Generator<number, { entities: RawDxfEntity[]; stats: BlockExpansionStats }> {
  const out: RawDxfEntity[] = [];
  const stats: BlockExpansionStats = { expandedCount: 0, cappedInsertCount: 0, oversizedInsertCount: 0 };
  const budget = { emitted: 0 };

  const emitTransformed = (
    src: RawDxfEntity,
    m: Xform,
    topHandle: string,
    counter: { n: number },
    layerContext: string,
  ): void => {
    if (budget.emitted >= MAX_EXPANDED_CHILDREN || counter.n >= MAX_CHILDREN_PER_INSERT) return;
    budget.emitted++;
    // Calque « 0 » d'une définition = calque de l'INSERT (règle AutoCAD).
    const layer = src.layer === '0' ? layerContext : src.layer;
    const pt = (x: number, y: number): [number, number] => applyXform(m, x, y);
    const [x1, y1] = pt(src.x1, src.y1);
    const [x2, y2] = pt(src.x2, src.y2);
    const det = m.a * m.d - m.b * m.c;
    const mapVerts = (list: CadVertex[]): CadVertex[] => list.map((v) => {
      const [vx, vy] = pt(v.x, v.y);
      return { x: vx, y: vy, bulge: det < 0 ? -(v.bulge ?? 0) : (v.bulge ?? 0) };
    });
    const base: RawDxfEntity = {
      ...src,
      handle: `${topHandle}#${counter.n++}`,
      layer, x1, y1, x2, y2,
      vertices: mapVerts(src.vertices),
      hatchPaths: src.hatchPaths.map((path) => ({ closed: path.closed, points: mapVerts(path.points) })),
    };

    if (src.type === 'CIRCLE' && src.radius > 0) {
      const pts: CadVertex[] = [];
      for (let k = 0; k < 32; k++) {
        const a = (2 * Math.PI * k) / 32;
        const [px, py] = pt(src.x1 + src.radius * Math.cos(a), src.y1 + src.radius * Math.sin(a));
        pts.push({ x: px, y: py, bulge: 0 });
      }
      out.push({ ...base, type: 'LWPOLYLINE', vertices: pts, closed: true });
      return;
    }
    if (src.type === 'ARC' && src.radius > 0) {
      const a0 = (src.startAngle * Math.PI) / 180;
      let a1 = (src.endAngle * Math.PI) / 180;
      if (a1 <= a0) a1 += Math.PI * 2;
      const steps = Math.max(2, Math.min(64, Math.ceil((((a1 - a0) * 180) / Math.PI) / 10)));
      const pts: CadVertex[] = [];
      for (let k = 0; k <= steps; k++) {
        const a = a0 + ((a1 - a0) * k) / steps;
        const [px, py] = pt(src.x1 + src.radius * Math.cos(a), src.y1 + src.radius * Math.sin(a));
        pts.push({ x: px, y: py, bulge: 0 });
      }
      out.push({ ...base, type: 'LWPOLYLINE', vertices: pts, closed: false });
      return;
    }
    if (src.type === 'ELLIPSE') {
      const ratio = Math.max(0, Math.min(1, src.ratio || 1));
      const minorX = -src.y2 * ratio, minorY = src.x2 * ratio;
      const pts: CadVertex[] = [];
      for (let k = 0; k < 32; k++) {
        const a = (2 * Math.PI * k) / 32;
        const [px, py] = pt(
          src.x1 + src.x2 * Math.cos(a) + minorX * Math.sin(a),
          src.y1 + src.y2 * Math.cos(a) + minorY * Math.sin(a),
        );
        pts.push({ x: px, y: py, bulge: 0 });
      }
      out.push({ ...base, type: 'LWPOLYLINE', vertices: pts, closed: true });
      return;
    }
    out.push(base);
  };

  const expandDef = (
    def: BlockDef,
    m: Xform,
    topHandle: string,
    counter: { n: number },
    layerContext: string,
    depth: number,
  ): void => {
    if (depth > MAX_BLOCK_DEPTH || budget.emitted >= MAX_EXPANDED_CHILDREN) return;
    for (const child of def.entities) {
      if (child.type === 'INSERT') {
        const nested = blockDefs.get(child.blockName);
        if (!nested) continue;
        const childLayer = child.layer === '0' ? layerContext : child.layer;
        const sub = insertXform(child, nested.baseX, nested.baseY);
        expandDef(nested, composeXform(m, sub), topHandle, counter, childLayer, depth + 1);
        continue;
      }
      emitTransformed(child, m, topHandle, counter, layerContext);
    }
  };

  let insertScanCount = 0;
  for (const e of entities) {
    if (e.type === 'INSERT') {
      insertScanCount++;
      if (insertScanCount % 1_000 === 0) yield insertScanCount / Math.max(1, entities.length);
    }
    out.push(e);
    if (e.type !== 'INSERT') continue;
    const def = blockDefs.get(e.blockName);
    if (!def) continue;
    if (def.entities.length > MAX_BLOCK_DEF_ENTITIES) {
      stats.oversizedInsertCount++;
      continue;
    }
    const counter = { n: 0 };
    const before = budget.emitted;
    expandDef(def, insertXform(e, def.baseX, def.baseY), e.handle, counter, e.layer, 1);
    const emittedHere = budget.emitted - before;
    stats.expandedCount += emittedHere;
    if (
      def.entities.length > 0 &&
      (counter.n >= MAX_CHILDREN_PER_INSERT || budget.emitted >= MAX_EXPANDED_CHILDREN)
    ) {
      stats.cappedInsertCount++;
    }
  }
  return { entities: out, stats };
}

/** Step 1 of the cleaning wizard: inspect a DXF before importing so the user can filter layers & verify units/floors. */
function summarizeInspection(raw: RawDxfParseResult, fileName: string): DxfInspectionSummary {
  const { detectedUnits, insunitsFound, layers, entities } = raw;
  const entityCounts: Record<string, number> = {};
  let closedContourCount = 0;
  let openEntityCount = 0;
  let textCount = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };

  for (const e of entities) {
    entityCounts[e.type] = (entityCounts[e.type] ?? 0) + 1;
    if (e.type === 'TEXT' || e.type === 'MTEXT') {
      textCount++;
      expand(e.x1, e.y1);
    } else if (e.closed) {
      closedContourCount++;
      if (e.type === 'CIRCLE') { expand(e.x1 - e.radius, e.y1 - e.radius); expand(e.x1 + e.radius, e.y1 + e.radius); }
      for (const v of e.vertices) expand(v.x, v.y);
    } else {
      openEntityCount++;
      expand(e.x1, e.y1);
      if (e.type === 'LINE') expand(e.x2, e.y2);
      for (const v of e.vertices) expand(v.x, v.y);
    }
  }

  const warnings: string[] = [];
  if (!insunitsFound || detectedUnits === 'Unitless') {
    warnings.push('Unité $INSUNITS absente ou "Unitless" : veuillez confirmer l’unité réelle du dessin (mm / cm / m / ft) avant import.');
  }
  const layerArr = Array.from(layers.values()).sort((a, b) => b.count - a.count);
  const floorHints = new Set(layerArr.map((l) => guessLevelHint(l.name)).filter(Boolean));
  if (floorHints.size > 1) {
    warnings.push(`Plusieurs niveaux détectés potentiellement dans les noms de calques (${Array.from(floorHints).join(', ')}) — vous pouvez répartir les calques par étage.`);
  }
  if (closedContourCount === 0) {
    warnings.push('Aucune polyligne fermée détectée : les entités seront importées en fond de plan (utilisez le module Zonage pour vérifier les contours ouverts).');
  }
  if (entityCounts['XREF'] || entityCounts['INSERT']) {
    warnings.push(`Présence de ${entityCounts['INSERT'] ?? 0} blocs INSERT — dépliés en géométries réelles (plafond anti-crash : ${MAX_EXPANDED_CHILDREN.toLocaleString('fr-FR')} entités générées, les blocs au-delà restent des repères) ; les blocs porte/door alimentent les ouvertures TopoTwin.`);
  }

  return {
    fileName,
    detectedUnits,
    entityCounts,
    closedContourCount,
    openEntityCount,
    textCount,
    layers: layerArr.map((l) => ({
      name: l.name,
      colorHex: aciToHex(Math.abs(l.aci)),
      count: l.count,
      closedCount: l.closedCount,
      suggestedLevelHint: guessLevelHint(l.name),
    })),
    warnings,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  };
}

export function inspectDxfFile(content: string, fileName: string): DxfInspectionSummary {
  return summarizeInspection(parseDxfRaw(content), fileName);
}

/** Inspection asynchrone par morceaux pour les gros DXF (ne fige pas l'onglet). */
export async function inspectDxfFileAsync(
  content: string,
  fileName: string,
  onProgress?: (p: number) => void,
): Promise<DxfInspectionSummary> {
  const raw = await parseDxfRawAsync(content, onProgress);
  return summarizeInspection(raw, fileName);
}

/** Step 2: actually parse & convert the DXF into canonical IR v2.0 Layer-1 entities. */
function* buildImportResultGen(
  raw: RawDxfParseResult,
  fileName: string,
  contentHead: string,
  options: DxfImportOptions,
  existingLevels?: Level[],
): Generator<number, DxfImportResult> {
  const { detectedUnits, insunitsFound, layers, entities, blockDefs } = raw;
  const units = options.overrideUnits ?? (detectedUnits === 'Unitless' ? 'Meters' : detectedUnits);
  const factor = UNIT_TO_METERS[units] * (options.scaleMultiplier ?? 1);
  const offset = options.originOffset ?? { x: 0, y: 0 };
  const excluded = new Set((options.excludedLayers ?? []).map((s) => s.toLowerCase()));
  const drawingId = `dwg-dxf-${hashString(fileName + ':' + contentHead).slice(0, 10)}`;
  const warnings: string[] = [];

  if (!insunitsFound || detectedUnits === 'Unitless') {
    warnings.push(`$INSUNITS=${detectedUnits} — unité appliquée : ${units} (facteur ${factor} vers m).`);
  }

  const outLayers: Layer[] = [];
  const layerIdByName = new Map<string, string>();
  for (const info of layers.values()) {
    if (excluded.has(info.name.toLowerCase())) continue;
    const layerId = `lyr-${drawingId}-${hashString(info.name).slice(0, 6)}`;
    layerIdByName.set(info.name, layerId);
    const assignedLevel =
      options.mode === 'SPLIT_BY_LAYER_MAP'
        ? options.layerToLevelMap?.[info.name] ?? options.targetLevelId
        : options.targetLevelId;
    outLayers.push({
      id: layerId,
      drawingId,
      levelId: assignedLevel,
      name: info.name,
      category: info.name.startsWith('DASH_') ? info.name.slice(5) : 'DXF Layer',
      colorHex: aciToHex(Math.abs(info.aci)),
      aciColor: Math.abs(info.aci),
      visible: info.aci >= 0,
      locked: (info.flags & 4) !== 0,
      frozen: (info.flags & 1) !== 0,
      isBackground: false,
      entityCount: info.count,
    });
  }

  const geometries: EntityGeometry[] = [];
  const texts: DxfTextItem[] = [];
  const candidateZoneGeomIds: string[] = [];
  const prefixFilter = (options.zoneLayerFilter ?? []).map((s) => s.toUpperCase()).filter(Boolean);

  const tx = (x: number) => x * factor + offset.x;
  const ty = (y: number) => y * factor + offset.y;

  // Blocs instanciés : les définitions sont développées en entités réelles
  // (les marqueurs INSERT d'origine restent pour la détection d'ouvertures).
  // Dépliage par morceaux : sur ~9 000 INSERT, cette étape peut prendre
  // plusieurs secondes — jamais de bloc synchrone silencieux ici.
  const egen = expandBlockEntitiesGen(entities, blockDefs);
  let estep = egen.next();
  while (!estep.done) {
    yield estep.value * 0.3;
    estep = egen.next();
  }
  const { entities: expandedEntities, stats: expansionStats } = estep.value;
  if (expansionStats.cappedInsertCount > 0) {
    warnings.push(`Dépliage des blocs plafonné (budget de ${MAX_EXPANDED_CHILDREN.toLocaleString('fr-FR')} entités générées atteint) : ${expansionStats.cappedInsertCount} INSERT tronqué(s) ou resté(s) en repère. Importez moins de calques pour en déplier davantage.`);
  }
  if (expansionStats.oversizedInsertCount > 0) {
    warnings.push(`${expansionStats.oversizedInsertCount} INSERT rattaché(s) à un bloc trop volumineux (plus de ${MAX_BLOCK_DEF_ENTITIES} entités) : non déplié(s), repère BlockReference conservé.`);
  }

  const layerColorById = new Map(outLayers.map((l) => [l.id, l.colorHex]));
  const expandedSlots = expandedEntities as Array<RawDxfEntity | null>;
  for (let ei = 0; ei < expandedSlots.length; ei++) {
    if (ei > 0 && ei % 8_000 === 0) yield 0.3 + 0.7 * (ei / expandedSlots.length);
    const e = expandedSlots[ei];
    expandedSlots[ei] = null; // libère l'entité brute (et ses sommets) dès conversion
    if (!e) continue;
    if (excluded.has(e.layer.toLowerCase())) continue;
    const layerId = layerIdByName.get(e.layer) ?? `lyr-${drawingId}-0`;
    const levelId =
      options.mode === 'SPLIT_BY_LAYER_MAP'
        ? options.layerToLevelMap?.[e.layer] ?? options.targetLevelId
        : options.targetLevelId;
    const layerColor = layerColorById.get(layerId) ?? '#64748B';
    const color = e.aci === 256 ? layerColor : aciToHex(Math.abs(e.aci));
    // Épaisseur réelle : entité (370) sinon calque (BYLAYER), en mm.
    // 0 = hairline DXF (~0,13 mm) ; absent partout = 0,25 mm par défaut.
    const lwX100 = e.lineWeight >= 0 ? e.lineWeight : (layers.get(e.layer)?.lineWeight ?? 25);
    const lineWeightMm = lwX100 <= 0 ? 0.13 : Math.min(lwX100 / 100, 5);

    if (e.type === 'TEXT' || e.type === 'MTEXT') {
      if (e.text) {
        texts.push({ handle: e.handle, layer: e.layer, text: e.text, position: { x: tx(e.x1), y: ty(e.y1) } });
      }
      continue;
    }

    if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
      if (e.vertices.length < 2) continue;
      const verts: CadVertex[] = e.vertices.map((v) => ({ x: tx(v.x), y: ty(v.y), bulge: v.bulge ?? 0 }));
      const rawGeometry = e.closed
        ? { kind: 'Contours' as const, contours: [{ closed: true, vertices: verts }] }
        : { kind: 'Polyline' as const, closed: false, vertices: verts };
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: e.type === 'LWPOLYLINE' ? 'LightweightPolyline' : 'Polyline',
        rawGeometry,
        unitToMeters: 1, // already converted to meters!
        aciColor: e.aci === 256 ? 7 : Math.abs(e.aci),
        trueColorHex: color, lineWeight: lineWeightMm,
        elevation: e.elevation * factor,
      });
      geometries.push(geom);
      const layerOk = prefixFilter.length === 0 || prefixFilter.some((pf) => e.layer.toUpperCase().startsWith(pf));
      if (e.closed && layerOk && geom.areaMeters2 >= 0.5 && !e.handle.includes('#')) candidateZoneGeomIds.push(geom.id);
      continue;
    }

    if (e.type === 'CIRCLE' && e.radius > 0) {
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'Circle',
        rawGeometry: { kind: 'Circle', center: { x: tx(e.x1), y: ty(e.y1) }, radius: e.radius * factor },
        unitToMeters: 1,
        trueColorHex: color, lineWeight: lineWeightMm,
      });
      geometries.push(geom);
      const layerOk = prefixFilter.length === 0 || prefixFilter.some((pf) => e.layer.toUpperCase().startsWith(pf));
      if (layerOk && geom.areaMeters2 >= 0.5 && !e.handle.includes('#')) candidateZoneGeomIds.push(geom.id);
      continue;
    }

    if (e.type === 'ELLIPSE') {
      const maj = Math.hypot(e.x2, e.y2) * factor;
      const min = maj * Math.max(0.05, Math.min(1, e.ratio));
      if (maj > 0) {
        const geom = createEntityGeometry({
          dwgHandle: e.handle,
          drawingId,
          levelId,
          layerId,
          entityType: 'Ellipse',
          rawGeometry: {
            kind: 'Ellipse',
            center: { x: tx(e.x1), y: ty(e.y1) },
            majorRadius: maj,
            minorRadius: min,
            rotationRad: Math.atan2(e.y2, e.x2),
          },
          unitToMeters: 1,
          trueColorHex: color, lineWeight: lineWeightMm,
        });
        geometries.push(geom);
      }
      continue;
    }

    if (e.type === 'LINE') {
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'Line',
        rawGeometry: {
          kind: 'Polyline',
          closed: false,
          vertices: [{ x: tx(e.x1), y: ty(e.y1) }, { x: tx(e.x2), y: ty(e.y2) }],
        },
        unitToMeters: 1,
        trueColorHex: color, lineWeight: lineWeightMm,
      });
      geometries.push(geom);
      continue;
    }

    if (e.type === 'HATCH' && e.hatchPaths.length > 0) {
      // Frontières de hachure (lots déjà dessinés et classés dans AutoCAD) :
      // chaque boucle devient une géométrie ; la plus grande boucle est
      // proposée comme zone candidate, les autres restent du fond de plan.
      const layerOkH = prefixFilter.length === 0 || prefixFilter.some((pf) => e.layer.toUpperCase().startsWith(pf));
      let bestId: string | null = null;
      let bestArea = -1;
      e.hatchPaths.forEach((path, idx) => {
        const verts: CadVertex[] = path.points.map((v) => ({ x: tx(v.x), y: ty(v.y), bulge: v.bulge ?? 0 }));
        if (verts.length < 2) return;
        const rawGeometry = path.closed && verts.length >= 3
          ? { kind: 'Contours' as const, contours: [{ closed: true, vertices: verts }] }
          : { kind: 'Polyline' as const, closed: false, vertices: verts };
        const geom = createEntityGeometry({
          dwgHandle: `${e.handle}-h${idx}`,
          drawingId,
          levelId,
          layerId,
          entityType: 'Polyline',
          rawGeometry,
          unitToMeters: 1,
          aciColor: e.aci === 256 ? 7 : Math.abs(e.aci),
          trueColorHex: color, lineWeight: lineWeightMm,
          elevation: e.elevation * factor,
          attributes: { HATCH_PATTERN: e.hatchPattern || 'SOLID' },
        });
        geometries.push(geom);
        if (path.closed && geom.areaMeters2 > bestArea) { bestArea = geom.areaMeters2; bestId = geom.id; }
      });
      if (bestId && layerOkH && bestArea >= 0.5 && !e.handle.includes('#')) candidateZoneGeomIds.push(bestId);
      continue;
    }

    if (e.type === 'INSERT') {
      // Block reference: kept as a small marker geometry at the insertion point,
      // carrying the block name + insert transform. Door/porte blocks feed the
      // TopoTwin opening detection (openingEngine); never a zone candidate.
      const attributes: Record<string, string> = {};
      if (e.blockName) attributes.BLOCK_NAME = e.blockName;
      if (e.scaleX !== 1) attributes.BLOCK_SCALE_X = String(e.scaleX);
      if (e.scaleY !== 1) attributes.BLOCK_SCALE_Y = String(e.scaleY);
      if (e.scaleZ !== 1) attributes.BLOCK_SCALE_Z = String(e.scaleZ);
      if (e.rotationDeg !== 0) attributes.BLOCK_ROTATION_DEG = String(e.rotationDeg);
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'BlockReference',
        rawGeometry: { kind: 'Circle', center: { x: tx(e.x1), y: ty(e.y1) }, radius: 0.35 },
        unitToMeters: 1,
        trueColorHex: color, lineWeight: lineWeightMm,
        textValue: e.blockName || undefined,
        blockName: e.blockName || undefined,
        attributes,
      });
      geometries.push(geom);
      continue;
    }

    if (e.type === 'ARC' && e.radius > 0) {
      const a1 = (e.startAngle * Math.PI) / 180;
      let a2 = (e.endAngle * Math.PI) / 180;
      if (a2 <= a1) a2 += Math.PI * 2;
      const dTheta = a2 - a1;
      const r = e.radius * factor;
      const cx = tx(e.x1);
      const cy = ty(e.y1);
      const bulge = Math.tan(dTheta / 4);
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'Arc',
        rawGeometry: {
          kind: 'Polyline',
          closed: false,
          vertices: [
            { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1), bulge },
            { x: cx + r * Math.cos(a2), y: cy + r * Math.sin(a2), bulge: 0 },
          ],
        },
        unitToMeters: 1,
        trueColorHex: color, lineWeight: lineWeightMm,
      });
      geometries.push(geom);
    }
  }

  // Verify geometry bbox sanity
  if (geometries.length > 0) {
    const sample = analyzeRawGeometry(geometries[0].rawGeometry);
    if (!Number.isFinite(sample.centroid.x)) warnings.push('Coordonnées non finies détectées dans la première entité.');
  }

  const levelSummary = existingLevels?.map((l) => l.code).join(', ');
  const drawing: Drawing = {
    id: drawingId,
    name: fileName.replace(/\.dxf$/i, ''),
    fileName,
    sourceType: 'IMPORTED_DXF',
    units,
    unitToMetersFactor: factor,
    isUnitlessFallback: detectedUnits === 'Unitless',
    coordinateFrame: {
      targetSystem: 'WCS',
      yAxisSvgInverted: true,
      ucsOrigin: { x: offset.x, y: offset.y, z: 0 },
      ucsXAxis: { x: 1, y: 0, z: 0 },
      ucsYAxis: { x: 0, y: 1, z: 0 },
      ucsZAxis: { x: 0, y: 0, z: 1 },
    },
    revision: 1,
    extractedAt: new Date().toISOString(),
    isReadOnly: true,
    notes: levelSummary ? `Import DXF nettoyé vers niveaux: ${levelSummary}` : 'Import DXF local (lecture seule)',
  };

  return { drawing, layers: outLayers, geometries, texts, candidateZoneGeomIds, warnings, detectedUnits };
}

export function importDxfFile(content: string, fileName: string, options: DxfImportOptions, existingLevels?: Level[]): DxfImportResult {
  const raw = parseDxfRaw(content);
  const gen = buildImportResultGen(raw, fileName, content.slice(0, 512), options, existingLevels);
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value;
}

/**
 * Import asynchrone par morceaux pour les gros DXF : le parsing puis la
 * conversion rendent la main au navigateur entre chaque morceau, avec une
 * progression 0→1 (0–50 % parsing, 50–65 % dépliage des blocs, 65–100 % conversion) pour l'assistant.
 */
export async function importDxfFileAsync(
  content: string,
  fileName: string,
  options: DxfImportOptions,
  existingLevels?: Level[],
  onProgress?: (p: number) => void,
): Promise<DxfImportResult> {
  onProgress?.(0);
  const raw = await parseDxfRawAsync(content, (p) => onProgress?.(p * 0.5));
  const gen = buildImportResultGen(raw, fileName, content.slice(0, 512), options, existingLevels);
  let step = gen.next();
  while (!step.done) {
    onProgress?.(0.5 + step.value * 0.5);
    await tick();
    step = gen.next();
  }
  onProgress?.(1);
  return step.value;
}
