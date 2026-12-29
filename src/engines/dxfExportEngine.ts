/**
 * Pure TypeScript ASCII DXF (AC1015 / AutoCAD R2000) exporter.
 * Produces clean layered vector drawings directly readable in AutoCAD,
 * LibreCAD, DraftSight, QCAD, and BricsCAD — zero backend required.
 */
import type { AirportProject, EntityGeometry, Point2D } from '../schema/types';
import { getRequiredSecurityBadgeForZone } from './airsideSecurityEngine';
import { PMR_DEFAULT_MIN_WIDTH_M } from './pmrGraphEngine';

function extractGeometryPoints(g: EntityGeometry): Point2D[] {
  const raw = g.rawGeometry;
  if (raw.kind === 'Contours') {
    const outer = raw.contours.find((c) => !c.isHole) ?? raw.contours[0];
    return outer ? outer.vertices.map((v) => ({ x: v.x, y: v.y })) : [];
  }
  if (raw.kind === 'Polyline') {
    return raw.vertices.map((v) => ({ x: v.x, y: v.y }));
  }
  if (raw.kind === 'Circle') {
    const pts: Point2D[] = [];
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      pts.push({ x: raw.center.x + Math.cos(a) * raw.radius, y: raw.center.y + Math.sin(a) * raw.radius });
    }
    return pts;
  }
  if (raw.kind === 'Ellipse') {
    const pts: Point2D[] = [];
    const cr = Math.cos(raw.rotationRad);
    const sr = Math.sin(raw.rotationRad);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const lx = Math.cos(a) * raw.majorRadius;
      const ly = Math.sin(a) * raw.minorRadius;
      pts.push({ x: raw.center.x + lx * cr - ly * sr, y: raw.center.y + lx * sr + ly * cr });
    }
    return pts;
  }
  return [];
}

export interface DxfExportOptions {
  /** Export only this levelId, or 'ALL' for every level stacked side by side. */
  levelId: string | 'ALL';
  title?: string;
  scenarioLabel?: string;
  includeZones?: boolean;
  includeOpenings?: boolean;
  includeSegments?: boolean;
  includeNodes?: boolean;
  includeEquipment?: boolean;
  includeCartouche?: boolean;
}

interface LayerDef {
  name: string;
  color: number; // AutoCAD ACI color index (1=red,2=yellow,3=green,4=cyan,5=blue,6=magenta,7=white,8=gray,30=orange)
}

const DXF_LAYERS: LayerDef[] = [
  { name: '0', color: 7 },
  { name: 'ZONES', color: 4 },
  { name: 'ZONES_TEXT', color: 7 },
  { name: 'ZONES_AIRSIDE', color: 1 },
  { name: 'OPENINGS', color: 3 },
  { name: 'OPENINGS_PMR_WARN', color: 1 },
  { name: 'OPENINGS_TEXT', color: 2 },
  { name: 'SEGMENTS', color: 5 },
  { name: 'NODES', color: 30 },
  { name: 'BHS_EQUIPMENT', color: 6 },
  { name: 'CARTOUCHE', color: 7 },
];

function sanitizeDxfText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E\u00C0-\u017F]/g, '')
    .trim();
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(4) : '0.0000';
}

function pair(code: number, value: string | number): string {
  return `${code}\n${value}\n`;
}

function dxfLayerTable(): string {
  let out = pair(0, 'TABLE') + pair(2, 'LAYER') + pair(70, DXF_LAYERS.length);
  for (const layer of DXF_LAYERS) {
    out +=
      pair(0, 'LAYER') +
      pair(2, layer.name) +
      pair(70, 0) +
      pair(62, layer.color) +
      pair(6, 'CONTINUOUS');
  }
  out += pair(0, 'ENDTAB');
  return out;
}

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number, color?: number): string {
  let out = pair(0, 'LINE') + pair(8, layer);
  if (color !== undefined) out += pair(62, color);
  out +=
    pair(10, fmt(x1)) +
    pair(20, fmt(y1)) +
    pair(30, 0) +
    pair(11, fmt(x2)) +
    pair(21, fmt(y2)) +
    pair(31, 0);
  return out;
}

function dxfLwPolyline(layer: string, points: Point2D[], closed: boolean, color?: number): string {
  if (points.length < 2) return '';
  let out =
    pair(0, 'LWPOLYLINE') +
    pair(8, layer) +
    pair(90, points.length) +
    pair(70, closed ? 1 : 0);
  if (color !== undefined) out += pair(62, color);
  for (const p of points) {
    out += pair(10, fmt(p.x)) + pair(20, fmt(p.y));
  }
  return out;
}

function dxfCircle(layer: string, cx: number, cy: number, radius: number, color?: number): string {
  let out = pair(0, 'CIRCLE') + pair(8, layer);
  if (color !== undefined) out += pair(62, color);
  out += pair(10, fmt(cx)) + pair(20, fmt(cy)) + pair(30, 0) + pair(40, fmt(Math.max(0.05, radius)));
  return out;
}

function dxfArc(layer: string, cx: number, cy: number, radius: number, startDeg: number, endDeg: number, color?: number): string {
  let out = pair(0, 'ARC') + pair(8, layer);
  if (color !== undefined) out += pair(62, color);
  out +=
    pair(10, fmt(cx)) +
    pair(20, fmt(cy)) +
    pair(30, 0) +
    pair(40, fmt(Math.max(0.05, radius))) +
    pair(50, fmt(startDeg)) +
    pair(51, fmt(endDeg));
  return out;
}

function dxfText(
  layer: string,
  x: number,
  y: number,
  height: number,
  text: string,
  opts?: { hAlign?: 0 | 1 | 2; vAlign?: 0 | 1 | 2 | 3; color?: number; rotationDeg?: number },
): string {
  const clean = sanitizeDxfText(text);
  if (!clean) return '';
  let out = pair(0, 'TEXT') + pair(8, layer);
  if (opts?.color !== undefined) out += pair(62, opts.color);
  out +=
    pair(10, fmt(x)) +
    pair(20, fmt(y)) +
    pair(30, 0) +
    pair(40, fmt(Math.max(0.15, height))) +
    pair(1, clean);
  if (opts?.rotationDeg) out += pair(50, fmt(opts.rotationDeg));
  if (opts?.hAlign) {
    out += pair(72, opts.hAlign) + pair(11, fmt(x)) + pair(21, fmt(y)) + pair(31, 0);
  }
  if (opts?.vAlign) {
    out += pair(73, opts.vAlign);
    if (!opts?.hAlign) out += pair(11, fmt(x)) + pair(21, fmt(y)) + pair(31, 0);
  }
  return out;
}

function collectBounds(points: Point2D[]): { minX: number; minY: number; maxX: number; maxY: number } {
  if (points.length === 0) return { minX: 0, minY: 0, maxX: 100, maxY: 60 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Generates an AutoCAD-compatible ASCII DXF string from an AirportProject.
 */
export function buildProjectDxfString(project: AirportProject, options: DxfExportOptions): string {
  const includeZones = options.includeZones !== false;
  const includeOpenings = options.includeOpenings !== false;
  const includeSegments = options.includeSegments !== false;
  const includeNodes = options.includeNodes !== false;
  const includeEquipment = options.includeEquipment !== false;
  const includeCartouche = options.includeCartouche !== false;

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const nodeById = new Map(project.nodes.map((n) => [n.id, n]));

  const targetLevels =
    options.levelId === 'ALL'
      ? [...project.levels].sort((a, b) => a.order - b.order)
      : project.levels.filter((l) => l.id === options.levelId);

  const levelIds = new Set(targetLevels.map((l) => l.id));
  const allPts: Point2D[] = [];
  let entities = '';

  // Compute horizontal offsets when exporting ALL levels on one sheet
  const levelOffsetX = new Map<string, number>();
  let cursorX = 0;
  for (const lv of targetLevels) {
    const lvPts: Point2D[] = [];
    for (const z of project.zones) {
      if (z.levelId !== lv.id) continue;
      for (const ref of z.geometryRefs) {
        const g = geomById.get(ref);
        if (g) lvPts.push(...extractGeometryPoints(g));
      }
    }
    const b = collectBounds(lvPts);
    const width = Math.max(40, b.maxX - b.minX);
    levelOffsetX.set(lv.id, options.levelId === 'ALL' ? cursorX - b.minX : 0);
    if (options.levelId === 'ALL') cursorX += width + 25;
  }

  const shift = (p: Point2D, levelId: string): Point2D => ({
    x: p.x + (levelOffsetX.get(levelId) ?? 0),
    y: p.y,
  });

  // 1. Zones
  if (includeZones) {
    for (const z of project.zones) {
      if (!levelIds.has(z.levelId)) continue;
      const badge = getRequiredSecurityBadgeForZone(z, catById);
      const isRestricted = badge.tier === 'AIRSIDE_ALPHA' || badge.tier === 'AIRSIDE_BRAVO' || badge.tier === 'AIRSIDE_CHARLIE';
      const layer = isRestricted ? 'ZONES_AIRSIDE' : 'ZONES';
      const color = badge.tier === 'AIRSIDE_ALPHA' ? 1 : badge.tier === 'AIRSIDE_BRAVO' ? 5 : badge.tier === 'AIRSIDE_CHARLIE' ? 30 : 3;

      let labelAnchor: Point2D | null = null;
      for (const ref of z.geometryRefs) {
        const g = geomById.get(ref);
        if (!g) continue;
        const rawPts = extractGeometryPoints(g);
        if (rawPts.length < 3) continue;
        const pts = rawPts.map((p) => shift(p, z.levelId));
        allPts.push(...pts);
        entities += dxfLwPolyline(layer, pts, true, color);
        if (!labelAnchor) labelAnchor = shift(g.centroid, z.levelId);
      }
      if (labelAnchor) {
        const textH = Math.max(0.8, Math.min(2.2, Math.sqrt(Math.max(10, z.areaMeters2)) * 0.08));
        entities += dxfText('ZONES_TEXT', labelAnchor.x, labelAnchor.y + textH * 0.55, textH, z.code, { hAlign: 1, vAlign: 2 });
        entities += dxfText('ZONES_TEXT', labelAnchor.x, labelAnchor.y - textH * 0.75, textH * 0.65, `${z.areaMeters2.toFixed(1)} m2 [${badge.code}]`, { hAlign: 1, vAlign: 2, color: 8 });
      }
    }
  }

  // 2. Openings & Doors
  if (includeOpenings) {
    for (const op of project.openings ?? []) {
      if (!levelIds.has(op.levelId)) continue;
      const c = shift(op.position, op.levelId);
      allPts.push(c);
      const angle = op.angleRad ?? 0;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const widthM = op.widthMeters?.value ?? 1.2;
      const half = Math.max(0.3, widthM / 2);
      const isNarrow =
        op.kind !== 'VEHICLE_GATE' &&
        op.kind !== 'BAGGAGE_PASS' &&
        op.state !== 'CLOSED' &&
        op.widthMeters?.value != null &&
        op.widthMeters.value < PMR_DEFAULT_MIN_WIDTH_M;
      const layer = isNarrow ? 'OPENINGS_PMR_WARN' : 'OPENINGS';
      const color = isNarrow ? 1 : 3;

      const p1 = { x: c.x - cosA * half, y: c.y - sinA * half };
      const p2 = { x: c.x + cosA * half, y: c.y + sinA * half };
      const nx = -sinA;
      const ny = cosA;

      // Threshold + jamb ticks
      entities += dxfLine(layer, p1.x, p1.y, p2.x, p2.y, color);
      entities += dxfLine(layer, p1.x - nx * 0.25, p1.y - ny * 0.25, p1.x + nx * 0.25, p1.y + ny * 0.25, color);
      entities += dxfLine(layer, p2.x - nx * 0.25, p2.y - ny * 0.25, p2.x + nx * 0.25, p2.y + ny * 0.25, color);

      if (op.kind === 'DOOR') {
        const isDouble = widthM >= 1.6;
        const r = isDouble ? half : widthM;
        const baseDeg = (angle * 180) / Math.PI;
        entities += dxfLine(layer, p1.x, p1.y, p1.x + nx * r, p1.y + ny * r, color);
        entities += dxfArc(layer, p1.x, p1.y, r, baseDeg, baseDeg + 90, color);
        if (isDouble) {
          entities += dxfLine(layer, p2.x, p2.y, p2.x + nx * r, p2.y + ny * r, color);
          entities += dxfArc(layer, p2.x, p2.y, r, baseDeg + 90, baseDeg + 180, color);
        }
      } else if (op.kind === 'AIRLOCK_SAS') {
        const d = 0.45;
        entities += dxfLwPolyline(layer, [
          { x: p1.x - nx * d, y: p1.y - ny * d },
          { x: p2.x - nx * d, y: p2.y - ny * d },
          { x: p2.x + nx * d, y: p2.y + ny * d },
          { x: p1.x + nx * d, y: p1.y + ny * d },
        ], true, color);
      } else if (op.kind === 'SECURITY_CHECKPOINT') {
        entities += dxfCircle(layer, c.x, c.y, 0.35, 6);
      }

      const label = `${op.code} ${op.widthMeters?.value != null ? `${op.widthMeters.value.toFixed(2)}m` : '?'}`;
      entities += dxfText('OPENINGS_TEXT', c.x - nx * 0.9, c.y - ny * 0.9, 0.55, label, { hAlign: 1, vAlign: 2, color: isNarrow ? 1 : 2 });
    }
  }

  // 3. Circulation segments
  if (includeSegments) {
    for (const seg of project.segments) {
      const n1 = nodeById.get(seg.fromNodeId);
      const n2 = nodeById.get(seg.toNodeId);
      if (!n1 || !n2) continue;
      if (!levelIds.has(n1.levelId) && !levelIds.has(n2.levelId)) continue;
      const a = shift(n1.position, n1.levelId);
      const b = shift(n2.position, n2.levelId);
      allPts.push(a, b);
      entities += dxfLine('SEGMENTS', a.x, a.y, b.x, b.y, seg.active ? 5 : 8);
    }
  }

  // 4. Nodes
  if (includeNodes) {
    for (const n of project.nodes) {
      if (!levelIds.has(n.levelId)) continue;
      const p = shift(n.position, n.levelId);
      allPts.push(p);
      entities += dxfCircle('NODES', p.x, p.y, 0.55, 30);
      entities += dxfText('NODES', p.x + 0.7, p.y + 0.4, 0.45, n.code, { color: 30 });
    }
  }

  // 5. BHS Equipment
  if (includeEquipment) {
    for (const eq of project.equipment) {
      if (!levelIds.has(eq.levelId)) continue;
      const p = shift(eq.position, eq.levelId);
      allPts.push(p);
      const r = 0.9;
      entities += dxfLwPolyline('BHS_EQUIPMENT', [
        { x: p.x - r, y: p.y - r },
        { x: p.x + r, y: p.y - r },
        { x: p.x + r, y: p.y + r },
        { x: p.x - r, y: p.y + r },
      ], true, 6);
      entities += dxfText('BHS_EQUIPMENT', p.x, p.y - r - 0.6, 0.5, eq.code, { hAlign: 1, vAlign: 2, color: 6 });
    }
  }

  // 6. Title block / cartouche border
  const bounds = collectBounds(allPts);
  const pad = Math.max(8, Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 0.08);
  const fMinX = bounds.minX - pad;
  const fMinY = bounds.minY - pad - 14;
  const fMaxX = bounds.maxX + pad;
  const fMaxY = bounds.maxY + pad;

  if (includeCartouche) {
    const title = options.title ?? `Plan Directeur — ${project.name}`;
    const levelLabel =
      options.levelId === 'ALL'
        ? `Tous niveaux (${targetLevels.map((l) => l.code).join(', ')})`
        : targetLevels[0]?.code ?? options.levelId;
    entities += dxfLwPolyline('CARTOUCHE', [
      { x: fMinX, y: fMinY },
      { x: fMaxX, y: fMinY },
      { x: fMaxX, y: fMaxY },
      { x: fMinX, y: fMaxY },
    ], true, 7);
    entities += dxfLine('CARTOUCHE', fMinX, fMinY + 11, fMaxX, fMinY + 11, 7);
    entities += dxfText('CARTOUCHE', fMinX + 2.5, fMinY + 6.8, 2.2, `${project.code} — ${title}`, { color: 7 });
    entities += dxfText(
      'CARTOUCHE',
      fMinX + 2.5,
      fMinY + 2.8,
      1.2,
      `Niveau: ${levelLabel} | Scenario: ${options.scenarioLabel ?? 'BASE'} | Unites: metres (m) | Date: ${new Date().toISOString().slice(0, 10)}${project.isDemoData ? ' | DEMO' : ''}`,
      { color: 8 },
    );
  }

  const header =
    pair(0, 'SECTION') +
    pair(2, 'HEADER') +
    pair(9, '$ACADVER') + pair(1, 'AC1015') +
    pair(9, '$INSUNITS') + pair(70, 6) + // 6 = meters
    pair(9, '$EXTMIN') + pair(10, fmt(fMinX)) + pair(20, fmt(fMinY)) + pair(30, 0) +
    pair(9, '$EXTMAX') + pair(10, fmt(fMaxX)) + pair(20, fmt(fMaxY)) + pair(30, 0) +
    pair(0, 'ENDSEC');

  const tables =
    pair(0, 'SECTION') +
    pair(2, 'TABLES') +
    dxfLayerTable() +
    pair(0, 'ENDSEC');

  const entitiesSec =
    pair(0, 'SECTION') +
    pair(2, 'ENTITIES') +
    entities +
    pair(0, 'ENDSEC');

  return header + tables + entitiesSec + pair(0, 'EOF');
}

export function exportProjectDxf(project: AirportProject, options: DxfExportOptions): void {
  const dxf = buildProjectDxfString(project, options);
  const blob = new Blob([dxf], { type: 'application/dxf;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const suffix = options.levelId === 'ALL' ? 'all-levels' : options.levelId.replace(/[^A-Za-z0-9-]/g, '_');
  a.download = `${(project.code || 'project').toLowerCase()}-${suffix}.dxf`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}
