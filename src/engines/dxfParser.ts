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
  PlanLegendEntry,
  Point2D,
} from '../schema/types';
import {
  analyzeRawGeometry,
  createEntityGeometry,
  hashString,
  pointInRawGeometry,
  UNIT_TO_METERS,
} from './geometryEngine';
import { DEFAULT_HATCH_PRESERVE_PATTERNS, matchesLayerPatterns } from './dxfStreamFilter';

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
  layers: Array<{ name: string; colorHex: string; count: number; closedCount: number; vertexCount?: number; suggestedLevelHint: string | null }>;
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
  /** Expand INSERT block definitions into real geometries (default true). Set false on huge plans for fast navigation. */
  expandBlocks?: boolean;
  /** Custom cap for expanded block children (default MAX_EXPANDED_CHILDREN). */
  maxExpandedChildren?: number;
  /**
   * Légende du plan détectée en amont (detectPlanLegend) : quand elle est
   * fournie, les géométries candidates correspondantes reçoivent les
   * attributs LEGEND_CODE/LEGEND_LABEL (classification par la légende côté
   * App) et les rectangles de légende sortent des zones candidates.
   * Absent = fonction désactivée (comportement historique inchangé).
   */
  legendEntries?: PlanLegendEntry[];
}

export interface DxfImportStageInfo {
  stage: 'parse' | 'expand' | 'convert' | 'finalize';
  /** Progress 0..1 overall */
  progress: number;
  /** Entities processed in current stage when known */
  done?: number;
  total?: number;
}

export interface DxfImportResult {
  drawing: Drawing;
  layers: Layer[];
  geometries: EntityGeometry[];
  texts: DxfTextItem[];
  candidateZoneGeomIds: string[];
  warnings: string[];
  detectedUnits: DrawingUnits;
  /** Entrées de légende appliquées pendant cette conversion, le cas échéant. */
  legendEntries?: PlanLegendEntry[];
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
  /** Couleur vraie du calque (groupe 420) ; -1/absent = couleur ACI. */
  trueColor?: number;
}

export interface RawDxfParseResult {
  detectedUnits: DrawingUnits;
  insunitsFound: boolean;
  layers: Map<string, RawLayerInfo>;
  entities: RawDxfEntity[];
  blockDefs: Map<string, BlockDef>;
}

/** Cède le thread principal au navigateur (barre de progression / repaint). */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Horloge monotone légère pour céder le thread toutes les ~16 ms sans surcoût. */
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const FRAME_BUDGET_MS = 16;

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

/**
 * RGB canoniques AutoCAD des premiers index ACI (primaires). La palette
 * interne ACI_HEX est volontairement adoucie pour l'affichage ; pour
 * apparier une entité en couleur vraie (FF00FF) à un rectangle de légende
 * en ACI 6, on compare aussi aux valeurs canoniques du standard.
 */
const STANDARD_ACI_HEX: Record<number, string> = {
  1: '#FF0000', 2: '#FFFF00', 3: '#00FF00', 4: '#00FFFF', 5: '#0000FF',
  6: '#FF00FF', 7: '#FFFFFF', 8: '#414141', 9: '#808080',
};

function trueColorToHex(n: number): string {
  return `#${(n & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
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
  extX: number; extY: number; extZ: number;
  /** Couleur vraie DXF (groupe 420, 0xRRGGBB) ; -1 = absente (couleur ACI/BYLAYER). */
  trueColor: number;
}

interface BlockDef {
  baseX: number;
  baseY: number;
  entities: RawDxfEntity[];
}

/**
 * Curseur zéro-copie sur un DXF ASCII : remplace `content.split(...)` +
 * `pairs[]` (plusieurs centaines de Mo de RAM sur un fichier de 58 Mo) par
 * une lecture directe par index avec lookahead d'une paire.
 */
class DxfPairCursor {
  private pos = 0;
  private readonly len: number;
  private _cur: ParsedPair | null = null;
  private _next: ParsedPair | null = null;

  constructor(private readonly text: string) {
    this.len = text.length;
    this._cur = this.readRawPair();
    this._next = this.readRawPair();
  }

  get eof(): boolean { return this._cur === null; }
  get code(): number { return this._cur ? this._cur.code : -1; }
  get value(): string { return this._cur ? this._cur.value : ''; }
  get nextPair(): ParsedPair | null { return this._next; }
  get progress(): number { return this.len > 0 ? Math.min(1, this.pos / this.len) : 1; }

  advance(): void {
    this._cur = this._next;
    this._next = this.readRawPair();
  }

  private nextLine(): string | null {
    if (this.pos >= this.len) return null;
    const s = this.text;
    let end = this.pos;
    while (end < this.len) {
      const ch = s.charCodeAt(end);
      if (ch === 10 || ch === 13) break;
      end++;
    }
    const line = s.slice(this.pos, end);
    if (end < this.len && s.charCodeAt(end) === 13 && end + 1 < this.len && s.charCodeAt(end + 1) === 10) {
      this.pos = end + 2;
    } else {
      this.pos = end < this.len ? end + 1 : end;
    }
    return line;
  }

  private readRawPair(): ParsedPair | null {
    while (this.pos < this.len) {
      const codeLine = this.nextLine();
      if (codeLine === null) return null;
      const valLine = this.nextLine();
      if (valLine === null) return null;
      const code = parseInt(codeLine.trim(), 10);
      if (!Number.isNaN(code)) {
        return { code, value: valLine.trim() };
      }
    }
    return null;
  }
}

function* parseDxfRawGen(content: string): Generator<number, RawDxfParseResult> {
  const cur = new DxfPairCursor(content);
  let detectedUnits: DrawingUnits = 'Unitless';
  let insunitsFound = false;
  const layers = new Map<string, RawLayerInfo>();
  const entities: RawDxfEntity[] = [];
  const blockDefs = new Map<string, BlockDef>();

  let section = '';
  let currentHeaderVar = '';

  const num = (v: string) => parseFloat(v) || 0;

  // Lit une entité DXF à partir du code 0 courant et avance au code 0 suivant.
  const readEntity = (): RawDxfEntity | null => {
    if (cur.eof || cur.code !== 0) return null;
    const type = cur.value.toUpperCase();
    let handle = `DXF_${Math.round(cur.progress * 1_000_000)}_${entities.length}`;
    let layer = '0';
    let aci = 256;
    let trueColor = -1;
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
    let extX = 0, extY = 0, extZ = 1;
    const hatchPaths: HatchPath[] = [];
    let hatchPattern = '';

    cur.advance();
    if (type === 'HATCH') {
      const pushPt = (pts: CadVertex[], pt: CadVertex) => {
        const last = pts[pts.length - 1];
        if (last && Math.abs(last.x - pt.x) < 1e-9 && Math.abs(last.y - pt.y) < 1e-9) return;
        pts.push(pt);
      };
      const isTrailingHatchCode = (code: number) =>
        code === 0 || code === 2 || code === 47 || code === 75 || code === 76 || code === 78 || code === 92 || code === 98 || code === 450;
      const atPathBoundary = () =>
        cur.eof || isTrailingHatchCode(cur.code) || cur.code === 97;
      const skipEdgeBody = () => {
        while (!cur.eof && !atPathBoundary()) {
          const np = cur.nextPair;
          if (cur.code === 72 && (np?.code === 10 || np?.code === 11 || np?.code === 94)) break;
          cur.advance();
        }
      };
      let expectedPaths = 0;
      let pathsRead = 0;
      while (!cur.eof && cur.code !== 0) {
        const c = cur.code;
        const v = cur.value;
        if (c === 5) { handle = v; cur.advance(); }
        else if (c === 8) { layer = v; cur.advance(); }
        else if (c === 62) { aci = parseInt(v, 10) || 256; cur.advance(); }
        else if (c === 420) { trueColor = parseInt(v, 10) || 0; cur.advance(); }
        else if (c === 370) { lineWeight = parseInt(v, 10); cur.advance(); }
        else if (c === 67) { paperSpace = parseInt(v, 10) === 1; cur.advance(); }
        else if (c === 210) { extX = num(v); cur.advance(); }
        else if (c === 220) { extY = num(v); cur.advance(); }
        else if (c === 230) { extZ = num(v); cur.advance(); }
        else if (c === 91) { expectedPaths = parseInt(v, 10) || 0; cur.advance(); }
        else if (c === 92 && (expectedPaths === 0 || pathsRead < expectedPaths)) {
          pathsRead += 1;
          const pathType = parseInt(v, 10) || 0;
          cur.advance();
          const isStandardPolyline = (pathType & 2) === 2;
          // Legacy synthetic DXF files sometimes emit 92=1 followed immediately by 72/73 before 93
          // for a polyline loop; real AutoCAD external edge loops emit 92=1 followed directly by 93.
          const isLegacyPolyline =
            !isStandardPolyline &&
            (pathType & 1) === 1 &&
            (cur.code === 72 || cur.code === 73);
          if (isStandardPolyline || isLegacyPolyline) {
            let closed = false;
            let vertexCount = 0;
            let hasBulge = true;
            let sawClosedFlag73 = false;
            let standard72Value = false;
            const pts: CadVertex[] = [];
            while (!atPathBoundary()) {
              const cc = cur.code;
              if (cc === 93 && vertexCount === 0) {
                vertexCount = parseInt(cur.value, 10) || 0;
                cur.advance();
                continue;
              }
              if (isStandardPolyline && cc === 72) {
                hasBulge = parseInt(cur.value, 10) === 1;
                standard72Value = hasBulge;
                cur.advance();
                continue;
              }
              if (isStandardPolyline && cc === 73) {
                closed = parseInt(cur.value, 10) === 1;
                sawClosedFlag73 = true;
                cur.advance();
                continue;
              }
              if (isLegacyPolyline && cc === 72) {
                closed = parseInt(cur.value, 10) === 1;
                cur.advance();
                continue;
              }
              if (cc === 10) {
                if (vertexCount > 0 && pts.length >= vertexCount) break;
                pts.push({ x: num(cur.value), y: 0, bulge: 0 });
                cur.advance();
                continue;
              }
              if (cc === 20 && pts.length) {
                pts[pts.length - 1].y = num(cur.value);
                cur.advance();
                continue;
              }
              if (cc === 42 && pts.length && hasBulge) {
                pts[pts.length - 1].bulge = num(cur.value);
                cur.advance();
                continue;
              }
              if (vertexCount > 0 && pts.length >= vertexCount) break;
              cur.advance();
            }
            // Writers non conformes : frontière standard sans aucun code 73,
            // fermeture portée par 72 seul → repli tolérant (73 présent fait foi).
            if (isStandardPolyline && !sawClosedFlag73 && standard72Value) closed = true;
            if (pts.length >= 2) hatchPaths.push({ points: pts, closed });
          } else {
            let edgeCountSeen = false;
            let edgeCount = 0;
            let edgesRead = 0;
            const pts: CadVertex[] = [];
            while (!atPathBoundary() && (!edgeCountSeen || edgeCount === 0 || edgesRead < edgeCount)) {
              const cc = cur.code;
              if (cc === 93 && !edgeCountSeen) {
                edgeCountSeen = true;
                edgeCount = parseInt(cur.value, 10) || 0;
                cur.advance();
                if (edgeCount === 0) break;
                continue;
              }
              if (cc !== 72) { cur.advance(); continue; }
              const edgeType = parseInt(cur.value, 10) || 0;
              edgesRead += 1;
              cur.advance();
              if (edgeType === 1) {
                let sx = 0, sy = 0, ex = 0, ey = 0;
                let hasStart = false, hasEnd = false;
                while (!atPathBoundary() && cur.code !== 72) {
                  const ec = cur.code;
                  if (ec === 10) { sx = num(cur.value); hasStart = true; }
                  else if (ec === 20) sy = num(cur.value);
                  else if (ec === 11) { ex = num(cur.value); hasEnd = true; }
                  else if (ec === 21) ey = num(cur.value);
                  cur.advance();
                }
                if (hasStart && hasEnd) {
                  const last = pts[pts.length - 1];
                  if (last && Math.hypot(last.x - ex, last.y - ey) + 1e-4 < Math.hypot(last.x - sx, last.y - sy)) {
                    pushPt(pts, { x: ex, y: ey, bulge: 0 });
                    pushPt(pts, { x: sx, y: sy, bulge: 0 });
                  } else {
                    pushPt(pts, { x: sx, y: sy, bulge: 0 });
                    pushPt(pts, { x: ex, y: ey, bulge: 0 });
                  }
                }
              } else if (edgeType === 2) {
                let cx = 0, cy = 0, r = 0, a0 = 0, a1 = 0, ccw = true;
                let hasCenter = false, hasCcw73 = false;
                while (!atPathBoundary() && cur.code !== 72) {
                  const ec = cur.code;
                  if (ec === 10) { cx = num(cur.value); hasCenter = true; }
                  else if (ec === 20) cy = num(cur.value);
                  else if (ec === 40) r = num(cur.value);
                  else if (ec === 50) a0 = num(cur.value);
                  else if (ec === 51) a1 = num(cur.value);
                  else if (ec === 73) { ccw = parseInt(cur.value, 10) === 1; hasCcw73 = true; }
                  else if (ec === 70 && !hasCcw73) ccw = parseInt(cur.value, 10) === 1;
                  cur.advance();
                }
                if (hasCenter && r > 0 && Number.isFinite(r)) {
                  let rs = (a0 * Math.PI) / 180;
                  let re = (a1 * Math.PI) / 180;
                  const last = pts[pts.length - 1];
                  if (!ccw && last) {
                    const dDirect = Math.hypot(last.x - (cx + r * Math.cos(rs)), last.y - (cy + r * Math.sin(rs)));
                    const dMirror = Math.hypot(last.x - (cx + r * Math.cos(-rs)), last.y - (cy + r * Math.sin(-rs)));
                    if (dMirror < 1e-2 && dDirect > dMirror * 10) {
                      rs = -rs;
                      re = -re;
                    }
                  }
                  if (ccw) { while (re <= rs) re += Math.PI * 2; }
                  else { while (re >= rs) re -= Math.PI * 2; }
                  const steps = Math.max(2, Math.min(48, Math.ceil(Math.abs(re - rs) / (Math.PI / 12))));
                  for (let k = 0; k <= steps; k++) {
                    const a = rs + ((re - rs) * k) / steps;
                    pushPt(pts, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), bulge: 0 });
                  }
                }
              } else if (edgeType === 3) {
                let cx = 0, cy = 0, mx = 0, my = 0, ratio = 1, a0 = 0, a1 = 360, ccw = true;
                let hasCenter = false;
                while (!atPathBoundary() && cur.code !== 72) {
                  const ec = cur.code;
                  if (ec === 10) { cx = num(cur.value); hasCenter = true; }
                  else if (ec === 20) cy = num(cur.value);
                  else if (ec === 11) mx = num(cur.value);
                  else if (ec === 21) my = num(cur.value);
                  else if (ec === 40) ratio = num(cur.value);
                  else if (ec === 50) a0 = num(cur.value);
                  else if (ec === 51) a1 = num(cur.value);
                  else if (ec === 73) ccw = parseInt(cur.value, 10) === 1;
                  cur.advance();
                }
                const rx = Math.hypot(mx, my);
                if (hasCenter && rx > 0 && ratio > 0) {
                  const rot = Math.atan2(my, mx);
                  const cosR = Math.cos(rot), sinR = Math.sin(rot);
                  let rs = (a0 * Math.PI) / 180;
                  let re = (a1 * Math.PI) / 180;
                  if (ccw) { while (re <= rs) re += Math.PI * 2; }
                  else { while (re >= rs) re -= Math.PI * 2; }
                  const steps = Math.max(4, Math.min(48, Math.ceil(Math.abs(re - rs) / (Math.PI / 12))));
                  for (let k = 0; k <= steps; k++) {
                    const t = rs + ((re - rs) * k) / steps;
                    const lx = rx * Math.cos(t);
                    const ly = rx * ratio * Math.sin(t);
                    pushPt(pts, { x: cx + lx * cosR - ly * sinR, y: cy + lx * sinR + ly * cosR, bulge: 0 });
                  }
                }
              } else if (edgeType === 4) {
                const ctrlPts: CadVertex[] = [];
                const fitPts: CadVertex[] = [];
                let inFit = false;
                let hasFitX = false;
                while (!cur.eof && !isTrailingHatchCode(cur.code) && cur.code !== 72) {
                  const ec = cur.code;
                  if (ec === 97) {
                    if (cur.nextPair?.code === 330) break;
                    inFit = true;
                    cur.advance();
                    continue;
                  }
                  if (!inFit) {
                    if (ec === 10) ctrlPts.push({ x: num(cur.value), y: 0, bulge: 0 });
                    else if (ec === 20 && ctrlPts.length) ctrlPts[ctrlPts.length - 1].y = num(cur.value);
                  } else {
                    if (ec === 11) { fitPts.push({ x: num(cur.value), y: 0, bulge: 0 }); hasFitX = true; }
                    else if (ec === 21 && hasFitX && fitPts.length) { fitPts[fitPts.length - 1].y = num(cur.value); hasFitX = false; }
                  }
                  cur.advance();
                }
                const splinePts = fitPts.length >= 2 ? fitPts : ctrlPts;
                if (splinePts.length >= 2) {
                  const last = pts[pts.length - 1];
                  const dStart = last ? Math.hypot(last.x - splinePts[0].x, last.y - splinePts[0].y) : 0;
                  const dEnd = last ? Math.hypot(last.x - splinePts[splinePts.length - 1].x, last.y - splinePts[splinePts.length - 1].y) : Infinity;
                  const ordered = last && dEnd + 1e-4 < dStart ? [...splinePts].reverse() : splinePts;
                  for (const sp of ordered) pushPt(pts, sp);
                }
              } else {
                skipEdgeBody();
              }
            }
            if (pts.length >= 2) hatchPaths.push({ points: pts, closed: true });
          }
        }
        else if (c === 2 && !hatchPattern) { hatchPattern = v; cur.advance(); }
        else cur.advance();
      }
    } else {
      while (!cur.eof && cur.code !== 0) {
        const c = cur.code;
        const v = cur.value;
        switch (c) {
          case 5: handle = v; break;
          case 8: layer = v; break;
          case 62: aci = parseInt(v, 10) || 256; break;
          case 420: trueColor = parseInt(v, 10) || 0; break;
          case 370: lineWeight = parseInt(v, 10); break;
          case 67: paperSpace = parseInt(v, 10) === 1; break;
          case 70: closedFlag = parseInt(v, 10) || 0; break;
          case 38: elevation = parseFloat(v) || 0; break;
          case 2: blockName = v; break;
          case 10: {
            const nv = parseFloat(v) || 0;
            if (type === 'LWPOLYLINE') {
              if (curV) vertices.push(curV);
              curV = { x: nv, y: 0, bulge: 0 };
            } else x1 = nv;
            break;
          }
          case 20: {
            const nv = parseFloat(v) || 0;
            if (type === 'LWPOLYLINE' && curV) curV.y = nv;
            else y1 = nv;
            break;
          }
          case 41:
            if (type === 'INSERT') scaleX = parseFloat(v) || 1;
            break;
          case 42: {
            const b = parseFloat(v) || 0;
            if (type === 'LWPOLYLINE' && curV) curV.bulge = b;
            else if (type === 'INSERT') scaleY = b || 1;
            break;
          }
          case 43:
            if (type === 'INSERT') scaleZ = parseFloat(v) || 1;
            break;
          case 11: x2 = parseFloat(v) || 0; break;
          case 21: y2 = parseFloat(v) || 0; break;
          case 40:
            if (type === 'ELLIPSE') ratio = parseFloat(v) || 1;
            else radius = parseFloat(v) || 0;
            break;
          case 50:
            if (type === 'INSERT') rotationDeg = parseFloat(v) || 0;
            else startAngle = parseFloat(v) || 0;
            break;
          case 51: endAngle = parseFloat(v) || 0; break;
          case 210: extX = parseFloat(v) || 0; break;
          case 220: extY = parseFloat(v) || 0; break;
          case 230: extZ = parseFloat(v) || 0; break;
          case 1:
          case 3: text += v; break;
        }
        cur.advance();
      }
      if (curV) vertices.push(curV);

      if (type === 'POLYLINE') {
        while (!cur.eof) {
          if (cur.code === 0 && cur.value.toUpperCase() === 'VERTEX') {
            cur.advance();
            let vx = 0, vy = 0, vb = 0;
            while (!cur.eof && cur.code !== 0) {
              if (cur.code === 10) vx = parseFloat(cur.value) || 0;
              if (cur.code === 20) vy = parseFloat(cur.value) || 0;
              if (cur.code === 42) vb = parseFloat(cur.value) || 0;
              cur.advance();
            }
            vertices.push({ x: vx, y: vy, bulge: vb });
          } else if (cur.code === 0 && cur.value.toUpperCase() === 'SEQEND') {
            cur.advance();
            while (!cur.eof && cur.code !== 0) cur.advance();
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

    // Convert OCS entities (210/220/230 != 0,0,1) into WCS immediately.
    // LINE and ELLIPSE are already stored in WCS per DXF spec; INSERT keeps
    // its extrusion vector so nested/block transforms compose OCS->WCS cleanly.
    if (!isDefaultNormal(extX, extY, extZ)) {
      const m = ocsToWcsXform(extX, extY, extZ);
      const det = m.a * m.d - m.b * m.c;
      if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
        for (let vi = 0; vi < vertices.length; vi++) {
          const [wx, wy] = applyXform(m, vertices[vi].x, vertices[vi].y);
          vertices[vi] = { x: wx, y: wy, bulge: det < 0 ? -(vertices[vi].bulge ?? 0) : (vertices[vi].bulge ?? 0) };
        }
      } else if (type === 'HATCH') {
        for (const path of hatchPaths) {
          for (let vi = 0; vi < path.points.length; vi++) {
            const [wx, wy] = applyXform(m, path.points[vi].x, path.points[vi].y);
            path.points[vi] = { x: wx, y: wy, bulge: det < 0 ? -(path.points[vi].bulge ?? 0) : (path.points[vi].bulge ?? 0) };
          }
        }
      } else if (type === 'CIRCLE' || type === 'TEXT' || type === 'MTEXT') {
        [x1, y1] = applyXform(m, x1, y1);
      } else if (type === 'ARC') {
        [x1, y1] = applyXform(m, x1, y1);
        if (Math.abs(extX) < 1e-6 && Math.abs(extY) < 1e-6 && extZ < 0) {
          const ns = 180 - endAngle;
          const ne = 180 - startAngle;
          startAngle = ns;
          endAngle = ne;
        } else {
          const a0 = (startAngle * Math.PI) / 180;
          const a1 = (endAngle * Math.PI) / 180;
          const s0x = m.a * Math.cos(a0) + m.c * Math.sin(a0);
          const s0y = m.b * Math.cos(a0) + m.d * Math.sin(a0);
          const s1x = m.a * Math.cos(a1) + m.c * Math.sin(a1);
          const s1y = m.b * Math.cos(a1) + m.d * Math.sin(a1);
          const wa0 = (Math.atan2(s0y, s0x) * 180) / Math.PI;
          const wa1 = (Math.atan2(s1y, s1x) * 180) / Math.PI;
          startAngle = det < 0 ? wa1 : wa0;
          endAngle = det < 0 ? wa0 : wa1;
        }
      }
    }

    return {
      type, handle, layer, aci, lineWeight, closed: isClosed, elevation,
      vertices, x1, y1, x2, y2, radius, startAngle, endAngle, ratio,
      text: cleanMText(text), blockName, scaleX, scaleY, scaleZ, rotationDeg,
      paperSpace, hatchPaths, hatchPattern, extX, extY, extZ, trueColor,
    };
  };

  let lastYieldMs = nowMs();
  const maybeYield = () => {
    const t = nowMs();
    if (t - lastYieldMs >= FRAME_BUDGET_MS) {
      lastYieldMs = t;
      return true;
    }
    return false;
  };

  while (!cur.eof) {
    if (maybeYield()) yield cur.progress;
    if (cur.code === 0 && cur.value === 'SECTION') {
      section = cur.nextPair?.code === 2 ? cur.nextPair.value.toUpperCase() : '';
      cur.advance();
      cur.advance();
      continue;
    }
    if (cur.code === 0 && cur.value === 'ENDSEC') {
      section = '';
      cur.advance();
      continue;
    }

    if (section === 'HEADER') {
      if (cur.code === 9) currentHeaderVar = cur.value;
      else if (currentHeaderVar === '$INSUNITS' && cur.code === 70) {
        insunitsFound = true;
        detectedUnits = INSUNITS_MAP[parseInt(cur.value, 10)] ?? 'Unitless';
      }
      cur.advance();
      continue;
    }

    if (section === 'TABLES' && cur.code === 0 && cur.value === 'LAYER') {
      let name = '0', aci = 7, flags = 0, lw = 25, trueColor = -1;
      cur.advance();
      while (!cur.eof && cur.code !== 0) {
        if (cur.code === 2) name = cur.value;
        if (cur.code === 62) aci = parseInt(cur.value, 10) || 7;
        if (cur.code === 420) trueColor = parseInt(cur.value, 10) || 0;
        if (cur.code === 70) flags = parseInt(cur.value, 10) || 0;
        if (cur.code === 370) { const parsedLw = parseInt(cur.value, 10); if (Number.isFinite(parsedLw)) lw = parsedLw; }
        cur.advance();
      }
      layers.set(name, { name, aci, flags, count: 0, closedCount: 0, lineWeight: lw, trueColor });
      continue;
    }

    if (section === 'BLOCKS' && cur.code === 0 && cur.value === 'BLOCK') {
      let bname = '';
      let bx = 0, by = 0;
      cur.advance();
      while (!cur.eof && cur.code !== 0) {
        if (cur.code === 2) bname = cur.value;
        else if (cur.code === 10) bx = num(cur.value);
        else if (cur.code === 20) by = num(cur.value);
        cur.advance();
      }
      const defEnts: RawDxfEntity[] = [];
      while (!cur.eof && cur.code === 0 && cur.value.toUpperCase() !== 'ENDBLK') {
        const ent = readEntity();
        if (maybeYield()) yield cur.progress;
        if (ent && ent.type !== 'SEQEND') defEnts.push(ent);
      }
      if (!cur.eof && cur.code === 0) cur.advance(); // ENDBLK
      while (!cur.eof && cur.code !== 0) cur.advance();
      if (bname) blockDefs.set(bname, { baseX: bx, baseY: by, entities: defEnts });
      continue;
    }

    if (section === 'ENTITIES' && cur.code === 0) {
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

    cur.advance();
  }

  return { detectedUnits, insunitsFound, layers, entities, blockDefs };
}

function parseDxfRaw(content: string): RawDxfParseResult {
  const gen = parseDxfRawGen(content);
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value;
}

export async function parseDxfRawAsync(
  content: string,
  onProgress?: (p: number) => void,
  signal?: AbortSignal,
): Promise<RawDxfParseResult> {
  if (signal?.aborted) throw new Error('Analyse DXF annulée.');
  const gen = parseDxfRawGen(content);
  let step = gen.next();
  while (!step.done) {
    if (signal?.aborted) throw new Error('Analyse DXF annulée.');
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

function isDefaultNormal(nx: number, ny: number, nz: number): boolean {
  return Math.abs(nx) < 1e-6 && Math.abs(ny) < 1e-6 && nz >= 0;
}

/**
 * Projection 2D de la transformation OCS -> WCS selon l'Arbitrary Axis Algorithm
 * d'AutoCAD DXF. Le cas le plus fréquent (blocs/polylignes retournés par miroir
 * avec 210=0, 220=0, 230=-1) correspond exactement à (x, y) -> (-x, y).
 */
function ocsToWcsXform(nx: number, ny: number, nz: number): Xform {
  const len = Math.hypot(nx, ny, nz);
  if (!(len > 1e-12)) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const x = nx / len, y = ny / len, z = nz / len;
  if (Math.abs(x) < 1e-6 && Math.abs(y) < 1e-6) {
    return z < 0
      ? { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 }
      : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  }
  let axX: number, axY: number, axZ: number;
  if (Math.abs(x) < 1 / 64 && Math.abs(y) < 1 / 64) {
    // cross((0, 1, 0), N) = (z, 0, -x)
    axX = z; axY = 0; axZ = -x;
  } else {
    // cross((0, 0, 1), N) = (-y, x, 0)
    axX = -y; axY = x; axZ = 0;
  }
  const axLen = Math.hypot(axX, axY, axZ) || 1;
  axX /= axLen; axY /= axLen; axZ /= axLen;
  // Ay = cross(N, Ax)
  const ayX = y * axZ - z * axY;
  const ayY = z * axX - x * axZ;
  return { a: axX, b: axY, c: ayX, d: ayY, e: 0, f: 0 };
}

function insertXform(ins: RawDxfEntity, baseX: number, baseY: number): Xform {
  const rot = (ins.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const sx = ins.scaleX || 1, sy = ins.scaleY || 1;
  const a = cos * sx, b = sin * sx, c = -sin * sy, d = cos * sy;
  const local: Xform = {
    a, b, c, d,
    e: ins.x1 - (a * baseX + c * baseY),
    f: ins.y1 - (b * baseX + d * baseY),
  };
  if (isDefaultNormal(ins.extX, ins.extY, ins.extZ)) return local;
  return composeXform(ocsToWcsXform(ins.extX, ins.extY, ins.extZ), local);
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
  excludedLower: ReadonlySet<string>,
  maxChildren: number,
): Generator<{ progress: number; done: number; total: number }, { entities: RawDxfEntity[]; stats: BlockExpansionStats }> {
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
    if (budget.emitted >= maxChildren || counter.n >= MAX_CHILDREN_PER_INSERT) return;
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
    if (depth > MAX_BLOCK_DEPTH || budget.emitted >= maxChildren) return;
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

  let lastYieldMs = nowMs();
  const total = entities.length;
  for (let ei = 0; ei < total; ei++) {
    if (nowMs() - lastYieldMs >= FRAME_BUDGET_MS) {
      lastYieldMs = nowMs();
      yield { progress: total > 0 ? ei / total : 1, done: ei, total };
    }
    const e = entities[ei];
    if (excludedLower.has(e.layer.toLowerCase())) continue;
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
      (counter.n >= MAX_CHILDREN_PER_INSERT || budget.emitted >= maxChildren)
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

  const vertexByLayer = new Map<string, number>();
  for (const e of entities) {
    entityCounts[e.type] = (entityCounts[e.type] ?? 0) + 1;
    const vCount = e.vertices.length + e.hatchPaths.reduce((s, hp) => s + hp.points.length, 0);
    if (vCount > 0) vertexByLayer.set(e.layer, (vertexByLayer.get(e.layer) ?? 0) + vCount);
    if (e.type === 'TEXT' || e.type === 'MTEXT') {
      textCount++;
      expand(e.x1, e.y1);
    } else if (e.closed) {
      closedContourCount++;
      if (e.type === 'CIRCLE') { expand(e.x1 - e.radius, e.y1 - e.radius); expand(e.x1 + e.radius, e.y1 + e.radius); }
      for (const v of e.vertices) expand(v.x, v.y);
    } else {
      openEntityCount++;
      if (e.type === 'INSERT' && !isDefaultNormal(e.extX, e.extY, e.extZ)) {
        const [wx, wy] = applyXform(ocsToWcsXform(e.extX, e.extY, e.extZ), e.x1, e.y1);
        expand(wx, wy);
      } else {
        expand(e.x1, e.y1);
      }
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
      vertexCount: vertexByLayer.get(l.name) ?? 0,
      suggestedLevelHint: guessLevelHint(l.name),
    })),
    warnings,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  };
}

/** Résume un DXF déjà parsé (évite un double parsing complet). */
export function summarizeDxfInspection(raw: RawDxfParseResult, fileName: string): DxfInspectionSummary {
  return summarizeInspection(raw, fileName);
}

/* ------------------------------------------------------------------ */
/* Légende du plan — détection des zones « selon la légende »          */
/* ------------------------------------------------------------------ */
/**
 * De nombreux plans de terminal portent leur propre légende dessinée dans
 * le fichier : petits rectangles colorés + textes du type
 * « 02_PASS &amp; ID CHECKING », les zones du plan étant hachurées/polylignes
 * fermées dans les mêmes couleurs (ou sur des calques codés). Ce moteur :
 *  1. détecte les couples (rectangle coloré, texte codé) → entrées de légende ;
 *  2. apparie chaque entité fermée à une entrée (couleur la plus proche sous
 *     seuil, sinon code présent dans le nom de calque, sinon motif de hachure
 *     proche du libellé).
 * Pur et indépendant de l'UI : appelé par le wizard après analyse du fichier,
 * ses entrées sont ensuite passées à la conversion (option `legendEntries`)
 * uniquement si l'utilisateur active l'option.
 */

export interface LegendMatchInput {
  colorHex: string;
  layerName: string;
  hatchPattern?: string | null;
  /** Index ACI de l'entité (1-255) si connu ; 256/absent = BYLAYER. */
  aci?: number | null;
}

function legendNorm(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function hexToRgbTriplet(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#?([0-9A-Fa-f]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** Distance euclidienne RGB entre deux couleurs hexadécimales (#RRGGBB). */
export function legendColorDistance(a: string, b: string): number {
  const ca = hexToRgbTriplet(a);
  const cb = hexToRgbTriplet(b);
  if (!ca || !cb) return Infinity;
  return Math.hypot(ca.r - cb.r, ca.g - cb.g, ca.b - cb.b);
}

/**
 * Trouve l'entrée de légende correspondant à une entité de zone.
 * Ordre : index ACI exact, couleur (exacte/plus proche ≤ 40, variantes
 * canoniques AutoCAD incluses pour les entités en couleur vraie), code en
 * token dans le nom de calque, motif de hachure proche du libellé.
 */
export function matchPlanLegendEntry(
  input: LegendMatchInput,
  entries: readonly PlanLegendEntry[],
): PlanLegendEntry | null {
  if (entries.length === 0) return null;

  // 1) Index ACI exact (insensible aux palettes adoucies / couleurs vraies).
  const inputAci =
    typeof input.aci === 'number' && input.aci >= 1 && input.aci <= 255 ? input.aci : null;
  if (inputAci !== null) {
    const byAci = entries.find((en) => en.aci === inputAci);
    if (byAci) return byAci;
  }

  // 2) Distance couleur la plus proche (≤ 40), en comparant aussi les
  //    variantes canoniques AutoCAD des index ACI connus des deux côtés.
  const inputHexes = [input.colorHex];
  if (inputAci !== null && STANDARD_ACI_HEX[inputAci]) inputHexes.push(STANDARD_ACI_HEX[inputAci]);
  let best: PlanLegendEntry | null = null;
  let bestDist = Infinity;
  for (const entry of entries) {
    if (!entry.colorHex) continue;
    const entryHexes = [entry.colorHex];
    if (typeof entry.aci === 'number' && STANDARD_ACI_HEX[entry.aci]) {
      entryHexes.push(STANDARD_ACI_HEX[entry.aci]);
    }
    for (const ih of inputHexes) {
      for (const eh of entryHexes) {
        const d = legendColorDistance(ih, eh);
        if (d < bestDist) {
          bestDist = d;
          best = entry;
        }
      }
    }
  }
  if (best && bestDist <= 40) return best;

  const layerTokens = new Set(legendNorm(input.layerName).split(' ').filter(Boolean));
  for (const entry of entries) {
    if (entry.code && layerTokens.has(legendNorm(entry.code))) return entry;
  }

  const patternNorm = legendNorm(input.hatchPattern ?? '');
  if (patternNorm.length >= 5) {
    for (const entry of entries) {
      const labelNorm = legendNorm(entry.label);
      if (labelNorm.length >= 4 && (patternNorm.includes(labelNorm) || labelNorm.includes(patternNorm))) {
        return entry;
      }
    }
  }
  return null;
}

interface LegendEntityBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function legendEntityBBox(e: RawDxfEntity): LegendEntityBBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const eat = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  if (e.type === 'CIRCLE' && e.radius > 0) {
    eat(e.x1 - e.radius, e.y1 - e.radius);
    eat(e.x1 + e.radius, e.y1 + e.radius);
  } else {
    for (const v of e.vertices) eat(v.x, v.y);
    for (const path of e.hatchPaths) for (const pt of path.points) eat(pt.x, pt.y);
    if (minX === Infinity && (e.x2 !== 0 || e.y2 !== 0)) {
      eat(e.x1, e.y1);
      eat(e.x2, e.y2);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * Détecte la légende dessinée dans le plan : textes codés (« 02_… »,
 * « A01-… ») appariés au rectangle coloré voisin (à gauche du texte en
 * priorité, aligné verticalement). Les rectangles retenus sont petits
 * par rapport à l'emprise du dessin (≤ 4,5 % en largeur/hauteur), ce qui
 * écarte les vraies zones. `matchCount` estime, sur le parse brut, le
 * nombre d'entités fermées correspondant à chaque entrée.
 */
export function detectPlanLegend(raw: RawDxfParseResult): PlanLegendEntry[] {
  const layerColorOf = (name: string): string => {
    const info = raw.layers.get(name);
    if (info && typeof info.trueColor === 'number' && info.trueColor >= 0) return trueColorToHex(info.trueColor);
    return aciToHex(Math.abs(info?.aci ?? 7));
  };
  const entityColorOf = (e: RawDxfEntity): string =>
    e.trueColor >= 0
      ? trueColorToHex(e.trueColor)
      : e.aci === 256
        ? layerColorOf(e.layer)
        : aciToHex(Math.abs(e.aci));

  // Emprise du dessin (unités brutes) : seuils relatifs, indépendants des unités.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of raw.entities) {
    const bb = legendEntityBBox(e);
    if (!bb) continue;
    if (bb.minX < minX) minX = bb.minX;
    if (bb.minY < minY) minY = bb.minY;
    if (bb.maxX > maxX) maxX = bb.maxX;
    if (bb.maxY > maxY) maxY = bb.maxY;
  }
  if (!Number.isFinite(minX)) return [];
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= 0 || height <= 0) return [];
  const diag = Math.hypot(width, height);

  const isClosedShape = (e: RawDxfEntity) =>
    e.closed || e.type === 'CIRCLE' || (e.type === 'HATCH' && e.hatchPaths.some((p) => p.closed));
  const isLegendLayerName = (name: string) => /legend|l[eé]gende|nomencl|\bkey\b/i.test(name);

  interface Swatch {
    handle: string;
    layer: string;
    bbox: LegendEntityBBox;
    w: number;
    h: number;
    cx: number;
    cy: number;
    colorHex: string;
    aci?: number;
    isHatch: boolean;
    coLocatedHandles: string[];
  }
  const sameSwatchBBox = (a: LegendEntityBBox, b: LegendEntityBBox): boolean => {
    const aw = a.maxX - a.minX;
    const ah = a.maxY - a.minY;
    const bw = b.maxX - b.minX;
    const bh = b.maxY - b.minY;
    const mw = Math.max(aw, bw);
    const mh = Math.max(ah, bh);
    if (mw <= 0 || mh <= 0) return false;
    if (Math.abs(aw - bw) > mw * 0.25 || Math.abs(ah - bh) > mh * 0.25) return false;
    const acx = (a.minX + a.maxX) / 2;
    const acy = (a.minY + a.maxY) / 2;
    const bcx = (b.minX + b.maxX) / 2;
    const bcy = (b.minY + b.maxY) / 2;
    return Math.hypot(acx - bcx, acy - bcy) <= Math.max(mw, mh) * 0.25;
  };

  const swatches: Swatch[] = [];
  for (const e of raw.entities) {
    if (!isClosedShape(e) || e.handle.includes('#')) continue;
    const bb = legendEntityBBox(e);
    if (!bb) continue;
    const w = bb.maxX - bb.minX;
    const h = bb.maxY - bb.minY;
    if (w <= 0 || h <= 0) continue;
    // Rejette les micro-fragments et les grandes zones ; garde les vrais échantillons carrés/rectangulaires.
    if (w < diag * 0.0005 || h < diag * 0.0005) continue;
    if (w > width * 0.045 || h > height * 0.045) continue;
    const ratio = w / h;
    if (ratio < 0.25 || ratio > 4.5) continue;
    const hasTrueColor = e.trueColor >= 0;
    const rawAci = !hasTrueColor && e.aci >= 1 && e.aci <= 255 ? Math.abs(e.aci) : 0;
    const layerAci = !hasTrueColor ? (raw.layers.get(e.layer)?.aci ?? 0) : 0;
    const resolvedAci = rawAci || (layerAci >= 1 && layerAci <= 255 ? Math.abs(layerAci) : 0);
    // Ne jamais utiliser ACI 7 (blanc/noir par défaut AutoCAD) comme clé d'appariement :
    // sinon tous les cadres, murs et contours du calque 0 matchent à tort cette entrée.
    const swatchAci = resolvedAci > 0 && resolvedAci !== 7 ? resolvedAci : undefined;
    swatches.push({
      handle: e.handle,
      layer: e.layer,
      bbox: bb,
      w,
      h,
      cx: (bb.minX + bb.maxX) / 2,
      cy: (bb.minY + bb.maxY) / 2,
      colorHex: entityColorOf(e),
      aci: swatchAci,
      isHatch: e.type === 'HATCH',
      coLocatedHandles: [e.handle],
    });
  }
  if (swatches.length === 0) return [];

  // Regroupe les cadres/bordures (ex. LWPOLYLINE blanche) superposés à une
  // hachure colorée au même emplacement : la hachure porte la vraie couleur
  // de la légende et le cadre est conservé uniquement pour l'exclusion.
  const shadowedBorderHandles = new Set<string>();
  for (const sw of swatches) {
    if (!sw.isHatch) continue;
    for (const other of swatches) {
      if (other === sw || other.isHatch) continue;
      if (sameSwatchBBox(sw.bbox, other.bbox)) {
        shadowedBorderHandles.add(other.handle);
        if (!sw.coLocatedHandles.includes(other.handle)) {
          sw.coLocatedHandles.push(other.handle);
        }
      }
    }
  }
  const activeSwatches = swatches.filter((sw) => !shadowedBorderHandles.has(sw.handle));

  // Titres d'ancrage (« LEGEND :- », « LÉGENDE », « AREA LEGEND »…)
  const headerRe = /^(?:(?:PLAN|ZONE|AREA|FLOOR|SYMBOL|COLOR|COLOUR)\s+)?(?:LEGEND|L[ÉE]GENDE|NOMENCLATURE|KEY)\b/i;
  interface LegendHeader { x: number; y: number; text: string; layer: string; }
  const headers: LegendHeader[] = [];
  for (const e of raw.entities) {
    if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
    const cleaned = cleanMText(e.text).trim();
    if (cleaned.length > 42 || !headerRe.test(cleaned)) continue;
    headers.push({ x: e.x1, y: e.y1, text: cleaned, layer: e.layer });
  }

  // Libellé valide : doit contenir au moins 2 lettres et ne pas être un numéro/dimension.
  const isValidLegendLabel = (label: string): boolean => {
    const t = label.trim();
    if (t.length < 2 || t.length > 72) return false;
    if (!/[A-Za-zÀ-ÖØ-öø-ÿ]{2,}/.test(t)) return false;
    if (/^\d+(?:[.,]\d+)?\s*(?:mm|cm|m|m2|m²|ft|in|km|deg|%)?$/i.test(t)) return false;
    if (headerRe.test(t) && t.length <= 24) return false;
    if (/^(?:note|scale|[eé]chelle|rev|date)\b\s*[:\-]/i.test(t)) return false;
    return true;
  };

  const textRe = /^([A-Za-z]{0,4}\d{1,3}|\d{1,3})\s*[_\-–—:.]+\s*(.+)$/;
  interface PairCandidate {
    textHandle: string;
    textLayer: string;
    textX: number;
    textY: number;
    sw: Swatch;
    code: string | null;
    label: string;
    hasCode: boolean;
    score: number;
  }

  // Appariement strict : le texte doit être juste à droite du carré et aligné verticalement.
  const pairs: PairCandidate[] = [];
  for (const e of raw.entities) {
    if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
    const cleaned = cleanMText(e.text).trim().replace(/\s+/g, ' ');
    if (!cleaned || cleaned.length < 2) continue;
    const m = textRe.exec(cleaned);
    const code = m ? m[1].toUpperCase() : null;
    const label = (m ? m[2] : cleaned).trim().replace(/\s+/g, ' ');
    if (!isValidLegendLabel(label)) continue;
    const hasCode = Boolean(m);

    for (const sw of activeSwatches) {
      const dx = e.x1 - sw.bbox.maxX;
      const dy = Math.abs(sw.cy - e.y1);
      // Strictement à droite de l'échantillon (évite les faux appariements à travers le plan).
      if (dx < -sw.w * 0.25 || dx > sw.w * 4.5 || dy > sw.h * 0.9) continue;
      const hatchBonus = sw.isHatch ? -1e-3 : 0;
      pairs.push({
        textHandle: e.handle,
        textLayer: e.layer,
        textX: e.x1,
        textY: e.y1,
        sw,
        code,
        label,
        hasCode,
        score: dx + dy * 2 + hatchBonus,
      });
    }
  }
  if (pairs.length === 0) return [];

  // Garde le meilleur appariement unique par texte (et par carré).
  pairs.sort((a, b) => a.score - b.score);
  const bestPairByText = new Set<string>();
  const bestPairBySwatch = new Set<string>();
  const uniquePairs: PairCandidate[] = [];
  for (const p of pairs) {
    if (bestPairByText.has(p.textHandle) || bestPairBySwatch.has(p.sw.handle)) continue;
    bestPairByText.add(p.textHandle);
    bestPairBySwatch.add(p.sw.handle);
    uniquePairs.push(p);
  }
  if (uniquePairs.length === 0) return [];

  // Regroupe en colonnes verticales de légende (carrés de même taille, même X, espacement régulier).
  const sortedByCol = [...uniquePairs].sort((a, b) => a.sw.cx - b.sw.cx || b.sw.cy - a.sw.cy);
  interface LegendColumn {
    items: PairCandidate[];
    avgCx: number;
    avgW: number;
    avgH: number;
    avgTextX: number;
    topY: number;
    bottomY: number;
    minX: number;
    maxX: number;
    headerAnchor: LegendHeader | null;
    legendLayerHits: number;
    codedCount: number;
    distinctColors: number;
    isRegularSpacing: boolean;
    score: number;
  }

  const rawClusters: PairCandidate[][] = [];
  for (const p of sortedByCol) {
    let target: PairCandidate[] | null = null;
    for (const cl of rawClusters) {
      const ref = cl[0];
      const wRatio = Math.min(p.sw.w, ref.sw.w) / Math.max(p.sw.w, ref.sw.w);
      const hRatio = Math.min(p.sw.h, ref.sw.h) / Math.max(p.sw.h, ref.sw.h);
      if (wRatio < 0.55 || hRatio < 0.55) continue;
      if (Math.abs(p.sw.cx - ref.sw.cx) > Math.max(p.sw.w, ref.sw.w) * 0.8) continue;
      if (Math.abs(p.textX - ref.textX) > Math.max(p.sw.w, ref.sw.w) * 2.5) continue;
      target = cl;
      break;
    }
    if (target) target.push(p);
    else rawClusters.push([p]);
  }

  // Découpe une colonne si un grand saut vertical sépare deux blocs sans rapport.
  const splitClusters: PairCandidate[][] = [];
  for (const cl of rawClusters) {
    cl.sort((a, b) => b.sw.cy - a.sw.cy);
    const avgH = cl.reduce((s, p) => s + p.sw.h, 0) / cl.length;
    let cur: PairCandidate[] = [cl[0]];
    for (let i = 1; i < cl.length; i++) {
      const gap = Math.abs(cl[i - 1].sw.cy - cl[i].sw.cy);
      if (gap > avgH * 6.0) {
        splitClusters.push(cur);
        cur = [cl[i]];
      } else {
        cur.push(cl[i]);
      }
    }
    splitClusters.push(cur);
  }

  const columns: LegendColumn[] = splitClusters.map((items) => {
    const avgCx = items.reduce((s, p) => s + p.sw.cx, 0) / items.length;
    const avgW = items.reduce((s, p) => s + p.sw.w, 0) / items.length;
    const avgH = items.reduce((s, p) => s + p.sw.h, 0) / items.length;
    const avgTextX = items.reduce((s, p) => s + p.textX, 0) / items.length;
    const topY = Math.max(...items.map((p) => p.sw.bbox.maxY));
    const bottomY = Math.min(...items.map((p) => p.sw.bbox.minY));
    const minColX = Math.min(...items.map((p) => p.sw.bbox.minX));
    const maxColX = Math.max(...items.map((p) => p.sw.bbox.maxX));

    // Cherche un titre « LEGEND / LÉGENDE » situé juste au-dessus de la colonne.
    let headerAnchor: LegendHeader | null = null;
    let bestHeaderDist = Infinity;
    for (const h of headers) {
      const dy = h.y - topY;
      const withinX = h.x >= minColX - avgW * 3 && h.x <= maxColX + avgW * 12;
      if (withinX && dy >= -avgH * 0.5 && dy <= avgH * 10) {
        const d = Math.hypot(h.x - minColX, Math.max(0, dy));
        if (d < bestHeaderDist) {
          bestHeaderDist = d;
          headerAnchor = h;
        }
      }
    }

    const legendLayerHits = items.filter((p) => isLegendLayerName(p.sw.layer) || isLegendLayerName(p.textLayer)).length;
    const codedCount = items.filter((p) => p.hasCode).length;
    const distinctColors = new Set(items.map((p) => p.sw.colorHex.toUpperCase())).size;

    let isRegularSpacing = items.length >= 2;
    if (items.length >= 3) {
      const gaps: number[] = [];
      for (let i = 1; i < items.length; i++) gaps.push(Math.abs(items[i - 1].sw.cy - items[i].sw.cy));
      const meanGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
      const maxDev = meanGap > 0 ? Math.max(...gaps.map((g) => Math.abs(g - meanGap) / meanGap)) : 1;
      isRegularSpacing = meanGap >= avgH * 0.9 && meanGap <= avgH * 4.5 && maxDev <= 0.45;
    }

    const score =
      (headerAnchor ? 1000 : 0) +
      (legendLayerHits / items.length) * 200 +
      (codedCount / items.length) * 150 +
      (isRegularSpacing ? 100 : 0) +
      Math.min(distinctColors, 12) * 12 +
      Math.min(items.length, 25) * 4;

    return {
      items,
      avgCx,
      avgW,
      avgH,
      avgTextX,
      topY,
      bottomY,
      minX: minColX,
      maxX: maxColX,
      headerAnchor,
      legendLayerHits,
      codedCount,
      distinctColors,
      isRegularSpacing,
      score,
    };
  });

  // Filtre de validité : seule une vraie colonne de légende est retenue.
  const qualified = columns.filter((col) => {
    if (col.items.length >= 2 && col.headerAnchor && col.distinctColors >= 2) return true;
    if (col.items.length >= 2 && col.legendLayerHits === col.items.length && col.codedCount >= 2 && col.distinctColors >= 2) return true;
    if (col.items.length >= 3 && col.codedCount / col.items.length >= 0.7 && col.isRegularSpacing && col.distinctColors >= 2) return true;
    return false;
  });
  if (qualified.length === 0) return [];

  qualified.sort((a, b) => b.score - a.score);
  const winner = qualified[0];

  // Inclut d'éventuelles colonnes voisines appartenant au même bloc de légende (ex. grande légende sur 2 colonnes).
  const selectedColumns: LegendColumn[] = [winner];
  if (winner.headerAnchor) {
    for (const col of qualified.slice(1)) {
      const sameHeader = col.headerAnchor === winner.headerAnchor;
      const similarSize =
        Math.min(col.avgW, winner.avgW) / Math.max(col.avgW, winner.avgW) >= 0.7 &&
        Math.min(col.avgH, winner.avgH) / Math.max(col.avgH, winner.avgH) >= 0.7;
      const verticalOverlap = col.topY >= winner.bottomY - winner.avgH * 4 && col.bottomY <= winner.topY + winner.avgH * 4;
      const nearX = Math.abs(col.avgCx - winner.avgCx) <= width * 0.25;
      if (similarSize && (sameHeader || (verticalOverlap && nearX && col.legendLayerHits > 0))) {
        selectedColumns.push(col);
      }
    }
  }

  const chosenPairs: PairCandidate[] = [];
  for (const col of selectedColumns) {
    for (const p of col.items) {
      // Hors bloc ancré par un titre LEGEND, on exige un libellé codé.
      if (!col.headerAnchor && !p.hasCode) continue;
      chosenPairs.push(p);
    }
  }
  if (chosenPairs.length === 0) return [];

  const usedSwatches = new Set<string>();
  const entries: PlanLegendEntry[] = [];
  for (const pair of chosenPairs) {
    for (const sh of pair.sw.coLocatedHandles) usedSwatches.add(sh);
    entries.push({
      code: pair.code,
      label: pair.label,
      colorHex: pair.sw.colorHex,
      aci: pair.sw.aci,
      swatchHandle: pair.sw.handle,
      swatchHandles: pair.sw.coLocatedHandles.length > 1 ? pair.sw.coLocatedHandles : undefined,
      textHandle: pair.textHandle,
      matchCount: 0,
    });
  }

  // Estimation des correspondances sur le parse brut (hors rectangles et cadres de légende).
  const tally = new Map<PlanLegendEntry, number>(entries.map((en) => [en, 0]));
  for (const e of raw.entities) {
    if (e.type === 'TEXT' || e.type === 'MTEXT' || e.handle.includes('#')) continue;
    if (usedSwatches.has(e.handle) || !isClosedShape(e)) continue;
    const matched = matchPlanLegendEntry(
      {
        colorHex: entityColorOf(e),
        layerName: e.layer,
        hatchPattern: e.hatchPattern || null,
        aci: e.trueColor >= 0 ? null : (e.aci >= 1 && e.aci <= 255 ? Math.abs(e.aci) : null),
      },
      entries,
    );
    if (matched) tally.set(matched, (tally.get(matched) ?? 0) + 1);
  }
  for (const en of entries) en.matchCount = tally.get(en) ?? 0;

  entries.sort(
    (a, b) =>
      (a.code ?? '').localeCompare(b.code ?? '', undefined, { numeric: true }) ||
      a.label.localeCompare(b.label),
  );
  return entries;
}


export function inspectDxfFile(content: string, fileName: string): DxfInspectionSummary {
  return summarizeInspection(parseDxfRaw(content), fileName);
}

/** Inspection asynchrone par morceaux pour les gros DXF (ne fige pas l'onglet). */
export async function inspectDxfFileAsync(
  content: string,
  fileName: string,
  onProgress?: (p: number) => void,
  signal?: AbortSignal,
): Promise<DxfInspectionSummary> {
  const raw = await parseDxfRawAsync(content, onProgress, signal);
  return summarizeInspection(raw, fileName);
}

/** Step 2: actually parse & convert the DXF into canonical IR v2.0 Layer-1 entities. */
function* buildImportResultGen(
  raw: RawDxfParseResult,
  fileName: string,
  contentHead: string,
  options: DxfImportOptions,
  existingLevels?: Level[],
): Generator<DxfImportStageInfo, DxfImportResult> {
  const { detectedUnits, insunitsFound, layers, entities, blockDefs } = raw;
  const units = options.overrideUnits ?? (detectedUnits === 'Unitless' ? 'Meters' : detectedUnits);
  const factor = UNIT_TO_METERS[units] * (options.scaleMultiplier ?? 1);
  const offset = options.originOffset ?? { x: 0, y: 0 };
  const excluded = new Set((options.excludedLayers ?? []).map((s) => s.toLowerCase()));
  // Légende du plan (option wizard) : attributs LEGEND_* sur les géométries
  // correspondantes + rectangles de légende exclus des zones candidates.
  const legendEntries = options.legendEntries ?? [];
  const legendSwatchHandles = new Set<string>();
  for (const en of legendEntries) {
    if (en.swatchHandle) legendSwatchHandles.add(en.swatchHandle);
    if (en.swatchHandles) {
      for (const h of en.swatchHandles) if (h) legendSwatchHandles.add(h);
    }
  }
  const applyLegend = (geom: EntityGeometry, colorHex: string, layerName: string, hatchPattern?: string, aci?: number | null) => {
    if (legendEntries.length === 0) return;
    const matched = matchPlanLegendEntry({ colorHex, layerName, hatchPattern, aci: aci ?? null }, legendEntries);
    if (matched) {
      geom.attributes = {
        ...(geom.attributes ?? {}),
        LEGEND_CODE: matched.code ?? '',
        LEGEND_LABEL: matched.label,
        LEGEND_COLOR: matched.colorHex ?? '',
      };
    }
  };
  const shouldExpandBlocks = options.expandBlocks !== false;
  const maxExpanded = Math.max(0, options.maxExpandedChildren ?? MAX_EXPANDED_CHILDREN);
  const drawingId = `dwg-dxf-${hashString(fileName + ':' + contentHead).slice(0, 10)}`;
  const warnings: string[] = [];

  if (!insunitsFound || detectedUnits === 'Unitless') {
    warnings.push(`$INSUNITS=${detectedUnits} — unité appliquée : ${units} (facteur ${factor} vers m).`);
  }

  const outLayers: Layer[] = [];
  const layerIdByName = new Map<string, string>();
  const layerColorById = new Map<string, string>();
  for (const info of layers.values()) {
    if (excluded.has(info.name.toLowerCase())) continue;
    const layerId = `lyr-${drawingId}-${hashString(info.name).slice(0, 6)}`;
    const colorHex =
      typeof info.trueColor === 'number' && info.trueColor >= 0
        ? trueColorToHex(info.trueColor)
        : aciToHex(Math.abs(info.aci));
    layerIdByName.set(info.name, layerId);
    layerColorById.set(layerId, colorHex);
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
      colorHex,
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

  // Pré-filtrage des calques exclus AVANT le dépliage des blocs :
  // décocher un calque lourd évite réellement tout coût CPU/mémoire.
  let expandedEntities: RawDxfEntity[];
  if (shouldExpandBlocks && maxExpanded > 0) {
    const expGen = expandBlockEntitiesGen(entities, blockDefs, excluded, maxExpanded);
    let expStep = expGen.next();
    while (!expStep.done) {
      yield {
        stage: 'expand',
        progress: expStep.value.progress * 0.25,
        done: expStep.value.done,
        total: expStep.value.total,
      };
      expStep = expGen.next();
    }
    expandedEntities = expStep.value.entities;
    const expansionStats = expStep.value.stats;
    if (expansionStats.cappedInsertCount > 0) {
      warnings.push(`Dépliage des blocs plafonné (budget de ${maxExpanded.toLocaleString('fr-FR')} entités générées atteint) : ${expansionStats.cappedInsertCount} INSERT tronqué(s) ou resté(s) en repère. Importez moins de calques pour en déplier davantage.`);
    }
    if (expansionStats.oversizedInsertCount > 0) {
      warnings.push(`${expansionStats.oversizedInsertCount} INSERT rattaché(s) à un bloc trop volumineux (plus de ${MAX_BLOCK_DEF_ENTITIES} entités) : non déplié(s), repère BlockReference conservé.`);
    }
  } else {
    expandedEntities = entities.filter((e) => !excluded.has(e.layer.toLowerCase()));
    const insertCount = expandedEntities.filter((e) => e.type === 'INSERT').length;
    if (insertCount > 0) {
      warnings.push(`${insertCount} blocs INSERT importés en mode rapide (repères BlockReference conservés pour la détection des ouvertures, sans dépliage de la géométrie interne).`);
    }
  }

  let lastYieldMs = nowMs();
  const totalEntities = expandedEntities.length;
  for (let ei = 0; ei < totalEntities; ei++) {
    if (nowMs() - lastYieldMs >= FRAME_BUDGET_MS) {
      lastYieldMs = nowMs();
      yield {
        stage: 'convert',
        progress: 0.25 + (totalEntities > 0 ? (ei / totalEntities) * 0.72 : 0.72),
        done: ei,
        total: totalEntities,
      };
    }
    const e = expandedEntities[ei];
    if (excluded.has(e.layer.toLowerCase())) continue;
    const layerId = layerIdByName.get(e.layer) ?? `lyr-${drawingId}-0`;
    const levelId =
      options.mode === 'SPLIT_BY_LAYER_MAP'
        ? options.layerToLevelMap?.[e.layer] ?? options.targetLevelId
        : options.targetLevelId;
    const layerColor = layerColorById.get(layerId) ?? '#64748B';
    const color =
      e.trueColor >= 0
        ? trueColorToHex(e.trueColor)
        : e.aci === 256
          ? layerColor
          : aciToHex(Math.abs(e.aci));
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
      applyLegend(geom, color, e.layer, undefined, e.trueColor >= 0 || e.aci === 256 ? null : Math.abs(e.aci));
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
      applyLegend(geom, color, e.layer, undefined, e.trueColor >= 0 || e.aci === 256 ? null : Math.abs(e.aci));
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
        applyLegend(geom, color, e.layer, e.hatchPattern || undefined, e.trueColor >= 0 || e.aci === 256 ? null : Math.abs(e.aci));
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
      let ix = e.x1;
      let iy = e.y1;
      let iRotDeg = e.rotationDeg;
      if (!isDefaultNormal(e.extX, e.extY, e.extZ)) {
        const m = ocsToWcsXform(e.extX, e.extY, e.extZ);
        [ix, iy] = applyXform(m, e.x1, e.y1);
        const rad = (e.rotationDeg * Math.PI) / 180;
        const vx = m.a * Math.cos(rad) + m.c * Math.sin(rad);
        const vy = m.b * Math.cos(rad) + m.d * Math.sin(rad);
        iRotDeg = (Math.atan2(vy, vx) * 180) / Math.PI;
      }
      const attributes: Record<string, string> = {};
      if (e.blockName) attributes.BLOCK_NAME = e.blockName;
      if (e.scaleX !== 1) attributes.BLOCK_SCALE_X = String(e.scaleX);
      if (e.scaleY !== 1) attributes.BLOCK_SCALE_Y = String(e.scaleY);
      if (e.scaleZ !== 1) attributes.BLOCK_SCALE_Z = String(e.scaleZ);
      if (iRotDeg !== 0) attributes.BLOCK_ROTATION_DEG = String(iRotDeg);
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'BlockReference',
        rawGeometry: { kind: 'Circle', center: { x: tx(ix), y: ty(iy) }, radius: 0.35 },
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
      while (a2 <= a1) a2 += Math.PI * 2;
      const dTheta = a2 - a1;
      const r = e.radius * factor;
      const cx = tx(e.x1);
      const cy = ty(e.y1);
      const vertices: CadVertex[] = dTheta > Math.PI
        ? [
            { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1), bulge: Math.tan(dTheta / 8) },
            { x: cx + r * Math.cos(a1 + dTheta / 2), y: cy + r * Math.sin(a1 + dTheta / 2), bulge: Math.tan(dTheta / 8) },
            { x: cx + r * Math.cos(a2), y: cy + r * Math.sin(a2), bulge: 0 },
          ]
        : [
            { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1), bulge: Math.tan(dTheta / 4) },
            { x: cx + r * Math.cos(a2), y: cy + r * Math.sin(a2), bulge: 0 },
          ];
      const geom = createEntityGeometry({
        dwgHandle: e.handle,
        drawingId,
        levelId,
        layerId,
        entityType: 'Arc',
        rawGeometry: {
          kind: 'Polyline',
          closed: false,
          vertices,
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

  // Dédoublonnage des zones candidates : si une hachure et son contour fermé
  // (polyligne/cercle) ont la même surface et la même emprise, on ne propose
  // qu'un seul d'entre eux comme zone.
  let finalCandidateIds = candidateZoneGeomIds;
  if (legendSwatchHandles.size > 0) {
    const handleByGeomId = new Map(geometries.map((g) => [g.id, g.dwgHandle]));
    const baseHandle = (h: string | undefined) => (h ? h.replace(/-h\d+$/, '') : '');
    finalCandidateIds = finalCandidateIds.filter((id) => {
      const h = handleByGeomId.get(id);
      return !legendSwatchHandles.has(h ?? '') && !legendSwatchHandles.has(baseHandle(h));
    });
  }
  if (finalCandidateIds.length > 1) {
    const geomById = new Map<string, EntityGeometry>();
    for (const g of geometries) geomById.set(g.id, g);
    const layerNameById = new Map<string, string>();
    for (const l of outLayers) layerNameById.set(l.id, l.name);
    const { keptIds, droppedCount } = dedupeCandidateZoneGeoms(finalCandidateIds, geomById, layerNameById);
    finalCandidateIds = keptIds;
    if (droppedCount > 0) {
      warnings.push(`${droppedCount} zone(s) en doublon ignorée(s) (contour de hachure de même surface/emprise qu'une polyligne ou zone déjà candidate).`);
    }
  }

  return {
    drawing, layers: outLayers, geometries, texts,
    candidateZoneGeomIds: finalCandidateIds, warnings, detectedUnits,
    legendEntries: legendEntries.length > 0 ? legendEntries : undefined,
  };
}

/**
 * Indique si deux géométries représentent la même zone (même niveau, même
 * surface à ±2 %, même centroïde et même emprise). Sert à éviter le doublon
 * entre un contour fermé et sa hachure intérieure.
 */
export function isDuplicateZoneGeometry(a: EntityGeometry, b: EntityGeometry): boolean {
  if (a.levelId !== b.levelId) return false;
  const maxArea = Math.max(a.areaMeters2, b.areaMeters2);
  if (maxArea < 0.5 || Math.min(a.areaMeters2, b.areaMeters2) < 0.5) return false;
  const areaDiff = Math.abs(a.areaMeters2 - b.areaMeters2);
  if (areaDiff > Math.max(0.15, maxArea * 0.02)) return false;

  const distTol = Math.max(0.25, 0.03 * Math.sqrt(maxArea));
  if (Math.hypot(a.centroid.x - b.centroid.x, a.centroid.y - b.centroid.y) > distTol) return false;

  const aw = a.bbox.maxX - a.bbox.minX;
  const ah = a.bbox.maxY - a.bbox.minY;
  const bw = b.bbox.maxX - b.bbox.minX;
  const bh = b.bbox.maxY - b.bbox.minY;
  const wTol = Math.max(0.25, 0.03 * Math.max(aw, bw));
  const hTol = Math.max(0.25, 0.03 * Math.max(ah, bh));
  return Math.abs(aw - bw) <= wTol && Math.abs(ah - bh) <= hTol;
}

/**
 * Indique si une boucle HATCH et un contour fermé représentent la même pièce
 * par contenance (ex. hachure légèrement en retrait / inset dans le contour
 * de la zone).
 */
export function isHatchContourSameRoom(hatch: EntityGeometry, contour: EntityGeometry): boolean {
  if (hatch.id === contour.id || hatch.levelId !== contour.levelId) return false;
  if (hatch.areaMeters2 < 0.5 || contour.areaMeters2 < 0.5) return false;
  // La hachure doit représenter la majorité de la surface du contour (pas un
  // petit îlot ou équipement posé dans un grand hall), tout en tolérant un
  // léger débordement géométrique (±2 %).
  if (hatch.areaMeters2 > contour.areaMeters2 * 1.02) return false;
  if (hatch.areaMeters2 < contour.areaMeters2 * 0.55) return false;

  const cw = contour.bbox.maxX - contour.bbox.minX;
  const ch = contour.bbox.maxY - contour.bbox.minY;
  const tolX = Math.max(0.25, 0.03 * cw);
  const tolY = Math.max(0.25, 0.03 * ch);
  if (
    hatch.bbox.minX < contour.bbox.minX - tolX ||
    hatch.bbox.maxX > contour.bbox.maxX + tolX ||
    hatch.bbox.minY < contour.bbox.minY - tolY ||
    hatch.bbox.maxY > contour.bbox.maxY + tolY
  ) {
    return false;
  }

  return pointInRawGeometry(hatch.centroid, contour.rawGeometry);
}

/**
 * Élimine les zones candidates en doublon (hachure + contour fermé identique).
 * Priorité : calque de zonage > contour natif (polyligne/cercle) > boucle HATCH.
 */
export function dedupeCandidateZoneGeoms(
  candidateIds: readonly string[],
  geomById: ReadonlyMap<string, EntityGeometry>,
  layerNameById?: ReadonlyMap<string, string>,
  zoningPatterns: readonly string[] = DEFAULT_HATCH_PRESERVE_PATTERNS,
): { keptIds: string[]; droppedCount: number } {
  const rank = (g: EntityGeometry): number => {
    const layerName = layerNameById?.get(g.layerId) ?? '';
    const isZoning = layerName ? matchesLayerPatterns(layerName, zoningPatterns) : false;
    const isHatch = Boolean(g.attributes?.HATCH_PATTERN);
    return (isZoning ? 2 : 0) + (isHatch ? 0 : 1);
  };

  // Tri par priorité décroissante puis surface croissante pour des comparaisons rapides.
  const entries: Array<{ id: string; geom: EntityGeometry; r: number }> = [];
  for (const id of candidateIds) {
    const geom = geomById.get(id);
    if (geom) entries.push({ id, geom, r: rank(geom) });
  }
  entries.sort((a, b) => b.r - a.r || a.geom.areaMeters2 - b.geom.areaMeters2);

  // Regroupement par niveau + tranche de surface logarithmique (évite O(N²)).
  const kept: EntityGeometry[] = [];
  const keptSet = new Set<string>();
  const keptNative: EntityGeometry[] = [];
  const keptHatch: EntityGeometry[] = [];
  const buckets = new Map<string, EntityGeometry[]>();
  let droppedCount = 0;

  const bucketKey = (levelId: string, bIdx: number) => `${levelId}:${bIdx}`;
  const areaBucket = (area: number) => Math.floor(Math.log(Math.max(area, 0.5)) / Math.log(1.05));

  const transferLegendAttributes = (target: EntityGeometry, source: EntityGeometry) => {
    const srcLabel = source.attributes?.LEGEND_LABEL;
    const srcCode = source.attributes?.LEGEND_CODE;
    if (!srcLabel && !srcCode) return;
    if (target.attributes?.LEGEND_LABEL || target.attributes?.LEGEND_CODE) return;
    target.attributes = {
      ...(target.attributes ?? {}),
      LEGEND_CODE: srcCode ?? '',
      LEGEND_LABEL: srcLabel ?? '',
      LEGEND_COLOR: source.attributes?.LEGEND_COLOR ?? '',
    };
  };

  for (const entry of entries) {
    const g = entry.geom;
    const bi = areaBucket(g.areaMeters2);
    let duplicateOf: EntityGeometry | null = null;
    for (let d = -1; d <= 1 && !duplicateOf; d++) {
      const list = buckets.get(bucketKey(g.levelId, bi + d));
      if (!list) continue;
      for (const existing of list) {
        if (isDuplicateZoneGeometry(existing, g)) {
          duplicateOf = existing;
          break;
        }
      }
    }
    if (duplicateOf) {
      transferLegendAttributes(duplicateOf, g);
      droppedCount++;
      continue;
    }
    // Même pièce par contenance (hachure inset face à son contour natif).
    const entryIsHatch = Boolean(g.attributes?.HATCH_PATTERN);
    const coveringGeom = entryIsHatch
      ? keptNative.find((n) => isHatchContourSameRoom(g, n))
      : keptHatch.find((h) => isHatchContourSameRoom(h, g));
    if (coveringGeom) {
      transferLegendAttributes(coveringGeom, g);
      droppedCount++;
      continue;
    }
    if (entryIsHatch) keptHatch.push(g);
    else keptNative.push(g);
    kept.push(g);
    keptSet.add(entry.id);
    const key = bucketKey(g.levelId, bi);
    const list = buckets.get(key);
    if (list) list.push(g);
    else buckets.set(key, [g]);
  }

  // Conserve l'ordre initial parmi les identifiants retenus.
  const keptIds = candidateIds.filter((id) => keptSet.has(id));
  return { keptIds, droppedCount };
}

export function importDxfFile(content: string, fileName: string, options: DxfImportOptions, existingLevels?: Level[]): DxfImportResult {
  const raw = parseDxfRaw(content);
  const gen = buildImportResultGen(raw, fileName, content.slice(0, 512), options, existingLevels);
  let step = gen.next();
  while (!step.done) step = gen.next();
  return step.value;
}

/**
 * Conversion asynchrone par paliers d'un DXF déjà parsé (évite le double
 * parsing entre l'étape d'inspection et l'import effectif).
 */
export async function importFromParsedDxfAsync(
  raw: RawDxfParseResult,
  fileName: string,
  contentHead: string,
  options: DxfImportOptions,
  existingLevels?: Level[],
  callbacks?: {
    onProgress?: (p: number) => void;
    onStage?: (info: DxfImportStageInfo) => void;
    signal?: AbortSignal;
  },
): Promise<DxfImportResult> {
  if (callbacks?.signal?.aborted) throw new Error('Import DXF interrompu.');
  const gen = buildImportResultGen(raw, fileName, contentHead, options, existingLevels);
  let step = gen.next();
  while (!step.done) {
    if (callbacks?.signal?.aborted) throw new Error('Import DXF interrompu.');
    callbacks?.onProgress?.(step.value.progress);
    callbacks?.onStage?.(step.value);
    await tick();
    step = gen.next();
  }
  callbacks?.onProgress?.(1);
  callbacks?.onStage?.({ stage: 'finalize', progress: 1 });
  return step.value;
}

/**
 * Import asynchrone par morceaux pour les gros DXF : le parsing puis la
 * conversion rendent la main au navigateur entre chaque tranche de ~16 ms,
 * avec une progression 0→1 (0–50 % parsing, 50–100 % dépliage/conversion).
 */
export async function importDxfFileAsync(
  content: string,
  fileName: string,
  options: DxfImportOptions,
  existingLevels?: Level[],
  onProgress?: (p: number) => void,
  callbacks?: {
    onStage?: (info: DxfImportStageInfo) => void;
    signal?: AbortSignal;
  },
): Promise<DxfImportResult> {
  onProgress?.(0);
  callbacks?.onStage?.({ stage: 'parse', progress: 0 });
  const raw = await parseDxfRawAsync(
    content,
    (p) => {
      onProgress?.(p * 0.5);
      callbacks?.onStage?.({ stage: 'parse', progress: p * 0.5 });
    },
    callbacks?.signal,
  );
  return importFromParsedDxfAsync(raw, fileName, content.slice(0, 512), options, existingLevels, {
    onProgress: (p) => onProgress?.(0.5 + p * 0.5),
    onStage: (info) => callbacks?.onStage?.({ ...info, progress: 0.5 + info.progress * 0.5 }),
    signal: callbacks?.signal,
  });
}
