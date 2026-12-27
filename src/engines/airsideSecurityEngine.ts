/**
 * Airside Security Access Verification Engine.
 * Pure TypeScript — automatically validates restricted security zones against
 * circulation networks, screening checkpoints, public zones, and drawn flow lines.
 */
import type {
  AccessRestriction,
  AirportProject,
  BoundingBox,
  CirculationNode,
  CirculationSegment,
  DrawnFlowLine,
  EntityGeometry,
  Point2D,
  ValidationIssue,
  Zone,
} from '../schema/types';
import { getSegmentPolyline } from './circulationEngine';
import { bboxesOverlap, pointInRawGeometry, segmentIntersection } from './geometryEngine';

export const RESTRICTED_ACCESS_LEVELS = new Set<AccessRestriction>([
  'SECURITY_RESTRICTED',
  'AIRSIDE_STERILE',
  'INTERNATIONAL_TRANSIT',
  'FORBIDDEN',
]);

export interface AirsideAccessCheckResult {
  zoneId: string;
  zoneCode: string;
  levelId: string;
  accessRestriction: AccessRestriction;
  status: 'COMPLIANT' | 'WARNING' | 'CRITICAL';
  hasCheckpoint: boolean;
  checkpointCodes: string[];
  unscreenedSegmentCodes: string[];
  overlappingPublicZoneCodes: string[];
  crossingFlowLineCodes: string[];
  summaryFr: string;
  summaryEn: string;
  issues: ValidationIssue[];
}

function expandBBox(b: BoundingBox, margin: number): BoundingBox {
  return {
    minX: b.minX - margin,
    minY: b.minY - margin,
    maxX: b.maxX + margin,
    maxY: b.maxY + margin,
  };
}

function pointInBBox(pt: Point2D, b: BoundingBox): boolean {
  return pt.x >= b.minX && pt.x <= b.maxX && pt.y >= b.minY && pt.y <= b.maxY;
}

function extractPolygonEdges(geom: EntityGeometry): Array<[Point2D, Point2D]> {
  const edges: Array<[Point2D, Point2D]> = [];
  if (geom.rawGeometry.kind === 'Polyline') {
    const v = geom.rawGeometry.vertices;
    if (v.length >= 2) {
      const count = geom.rawGeometry.closed ? v.length : v.length - 1;
      for (let i = 0; i < count; i++) {
        edges.push([v[i], v[(i + 1) % v.length]]);
      }
    }
  } else if (geom.rawGeometry.kind === 'Contours') {
    for (const c of geom.rawGeometry.contours) {
      const v = c.vertices;
      if (v.length < 2) continue;
      const count = c.closed ? v.length : v.length - 1;
      for (let i = 0; i < count; i++) {
        edges.push([v[i], v[(i + 1) % v.length]]);
      }
    }
  }
  return edges;
}

function polylineIntersectsGeometry(points: Point2D[], geom: EntityGeometry): boolean {
  if (points.length === 0) return false;
  for (const pt of points) {
    if (pointInRawGeometry(pt, geom.rawGeometry)) return true;
  }
  if (points.length < 2) return false;
  // Check segment midpoints (handles segments passing straight through)
  for (let i = 0; i < points.length - 1; i++) {
    const mid = { x: (points[i].x + points[i + 1].x) * 0.5, y: (points[i].y + points[i + 1].y) * 0.5 };
    if (pointInRawGeometry(mid, geom.rawGeometry)) return true;
  }
  // Check exact edge intersections
  const edges = extractPolygonEdges(geom);
  for (let i = 0; i < points.length - 1; i++) {
    for (const [e1, e2] of edges) {
      if (segmentIntersection(points[i], points[i + 1], e1, e2, 0.05)) return true;
    }
  }
  return false;
}

function isSecurityCheckpointNode(node: CirculationNode): boolean {
  if (node.type === 'CHECKPOINT') return true;
  const code = node.code.toUpperCase();
  const label = node.label.toUpperCase();
  return (
    code.startsWith('PIF') ||
    code.startsWith('SEC') ||
    code.startsWith('CHK-S') ||
    code.startsWith('BDG') ||
    label.includes('SÛRETÉ') ||
    label.includes('SURETE') ||
    label.includes('SECURITY') ||
    label.includes('SCREENING') ||
    label.includes('BADGE') ||
    label.includes('CHECKPOINT') ||
    label.includes('ACCESS CONTROL')
  );
}

/**
 * Evaluates a single restricted/security zone for Airside access compliance.
 */
export function verifyAirsideZoneAccess(
  zone: Zone,
  project: Pick<AirportProject, 'zones' | 'geometries' | 'nodes' | 'segments' | 'categories' | 'drawnFlowLines'>,
  options: {
    statusOf?: (issueId: string) => ValidationIssue['status'];
    activeSegments?: CirculationSegment[];
    checkpointMarginM?: number;
  } = {}
): AirsideAccessCheckResult {
  const now = new Date().toISOString();
  const statusOf = options.statusOf ?? (() => 'OPEN');
  const margin = options.checkpointMarginM ?? 6;
  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const nodeById = new Map(project.nodes.map((n) => [n.id, n]));
  const segments = (options.activeSegments ?? project.segments).filter(
    (s) => s.active && !s.isVerticalTransition && s.levelId === zone.levelId
  );

  const zoneGeoms = zone.geometryRefs.map((ref) => geomById.get(ref)).filter(Boolean) as EntityGeometry[];
  const primaryGeom = zoneGeoms[0];
  const loc = primaryGeom?.centroid;

  const checkpointCodes: string[] = [];
  const unscreenedSegmentCodes: string[] = [];
  const overlappingPublicZoneCodes: string[] = [];
  const crossingFlowLineCodes: string[] = [];
  const issues: ValidationIssue[] = [];

  if (zoneGeoms.length === 0) {
    return {
      zoneId: zone.id,
      zoneCode: zone.code,
      levelId: zone.levelId,
      accessRestriction: zone.accessRestriction,
      status: 'WARNING',
      hasCheckpoint: false,
      checkpointCodes,
      unscreenedSegmentCodes,
      overlappingPublicZoneCodes,
      crossingFlowLineCodes,
      summaryFr: 'Aucune géométrie rattachée à la zone.',
      summaryEn: 'No geometry attached to zone.',
      issues,
    };
  }

  // 1. Check for screening / access-control checkpoints inside or on perimeter
  const levelNodes = project.nodes.filter((n) => n.levelId === zone.levelId);
  for (const n of levelNodes) {
    if (!isSecurityCheckpointNode(n)) continue;
    const hit = zoneGeoms.some(
      (g) => pointInRawGeometry(n.position, g.rawGeometry) || pointInBBox(n.position, expandBBox(g.bbox, margin))
    );
    if (hit) checkpointCodes.push(n.code);
  }
  const hasCheckpoint = checkpointCodes.length > 0;

  // 2. Check unscreened Landside / Vehicle segments entering the restricted zone
  for (const seg of segments) {
    const isUnscreenedDomain = seg.flowDomain === 'LANDSIDE' || seg.flowDomain === 'VEHICLE';
    if (!isUnscreenedDomain) continue;
    const pts = getSegmentPolyline(seg, nodeById);
    if (pts.length < 2) continue;
    const enters = zoneGeoms.some((g) => polylineIntersectsGeometry(pts, g));
    if (enters) {
      unscreenedSegmentCodes.push(seg.code);
      const id = `val-airside-seg-${zone.id}-${seg.id}`;
      issues.push({
        id,
        code: 'AIRSIDE_UNSCREENED_ENTRY',
        category: 'CIRCULATION',
        severity: 'critical',
        levelId: zone.levelId,
        targetRef: zone.id,
        targetType: 'ZONE',
        locationWcs: pts[Math.floor(pts.length / 2)],
        titleFr: `Accès non filtré vers ${zone.code} (${seg.code})`,
        titleEn: `Unscreened access into ${zone.code} (${seg.code})`,
        descriptionFr: `Le segment ${seg.code} (${seg.flowDomain}) pénètre dans la zone restreinte ${zone.code} (${zone.accessRestriction}) sans sas de filtrage Airside.`,
        descriptionEn: `Segment ${seg.code} (${seg.flowDomain}) enters restricted zone ${zone.code} (${zone.accessRestriction}) without Airside screening.`,
        suggestedFixFr: 'Intercaler un nœud de contrôle sûreté (CHECKPOINT / PIF) ou dévier le flux Landside hors du périmètre.',
        suggestedFixEn: 'Insert a security checkpoint node (PIF) or reroute the Landside segment outside the perimeter.',
        autoFixable: false,
        status: statusOf(id),
        detectedAt: now,
      });
    }
  }

  // 3. Check overlap with PUBLIC / LANDSIDE_PUBLIC zones on the same floor
  const otherZones = project.zones.filter((oz) => oz.id !== zone.id && oz.levelId === zone.levelId);
  for (const oz of otherZones) {
    const ozCat = catById.get(oz.categoryId);
    const isPublic = oz.accessRestriction === 'PUBLIC' || ozCat?.domain === 'LANDSIDE_PUBLIC';
    if (!isPublic) continue;
    const ozGeoms = oz.geometryRefs.map((r) => geomById.get(r)).filter(Boolean) as EntityGeometry[];
    let overlaps = false;
    for (const gA of zoneGeoms) {
      for (const gB of ozGeoms) {
        if (!bboxesOverlap(gA.bbox, gB.bbox, -0.4)) continue;
        const ix = Math.max(0, Math.min(gA.bbox.maxX, gB.bbox.maxX) - Math.max(gA.bbox.minX, gB.bbox.minX));
        const iy = Math.max(0, Math.min(gA.bbox.maxY, gB.bbox.maxY) - Math.max(gA.bbox.minY, gB.bbox.minY));
        const minArea = Math.min(
          Math.max(1, (gA.bbox.maxX - gA.bbox.minX) * (gA.bbox.maxY - gA.bbox.minY)),
          Math.max(1, (gB.bbox.maxX - gB.bbox.minX) * (gB.bbox.maxY - gB.bbox.minY))
        );
        if ((ix * iy) / minArea > 0.15) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) break;
    }
    if (overlaps) {
      overlappingPublicZoneCodes.push(oz.code);
      const id = `val-airside-ovl-${zone.id}-${oz.id}`;
      issues.push({
        id,
        code: 'AIRSIDE_PUBLIC_OVERLAP',
        category: 'ZONING',
        severity: 'warning',
        levelId: zone.levelId,
        targetRef: zone.id,
        targetType: 'ZONE',
        locationWcs: loc,
        titleFr: `Conflit Airside / Public : ${zone.code} chevauche ${oz.code}`,
        titleEn: `Airside / Public conflict: ${zone.code} overlaps ${oz.code}`,
        descriptionFr: `La zone sécurisée ${zone.code} empiète sur la zone publique ${oz.code} (${oz.name}).`,
        descriptionEn: `Restricted zone ${zone.code} overlaps public zone ${oz.code} (${oz.name}).`,
        suggestedFixFr: 'Ajuster le contour de la zone ou reclasser la zone adjacente en accès contrôlé Airside.',
        suggestedFixEn: 'Refine zone boundary or reclassify the overlapping zone as controlled Airside.',
        autoFixable: false,
        status: statusOf(id),
        detectedAt: now,
      });
    }
  }

  // 4. Check drawn flow lines crossing forbidden or unscreened restricted zones
  const flowLines: DrawnFlowLine[] = (project.drawnFlowLines ?? []).filter(
    (fl) => fl.visible && fl.levelId === zone.levelId && fl.points.length >= 2
  );
  for (const fl of flowLines) {
    const isExempt = fl.domain === 'EMERGENCY' || fl.domain === 'CREW_STAFF' || fl.domain === 'VVIP';
    if (zone.accessRestriction !== 'FORBIDDEN' && isExempt) continue;
    const hits = zoneGeoms.some((g) => polylineIntersectsGeometry(fl.points, g));
    if (hits && (zone.accessRestriction === 'FORBIDDEN' || !hasCheckpoint)) {
      crossingFlowLineCodes.push(fl.code);
      const id = `val-airside-fl-${zone.id}-${fl.id}`;
      issues.push({
        id,
        code: 'AIRSIDE_FLOW_BREACH',
        category: 'CIRCULATION',
        severity: zone.accessRestriction === 'FORBIDDEN' ? 'critical' : 'warning',
        levelId: zone.levelId,
        targetRef: zone.id,
        targetType: 'ZONE',
        locationWcs: loc,
        titleFr: `Flux tracé ${fl.code} traverse ${zone.code}`,
        titleEn: `Drawn flow ${fl.code} crosses ${zone.code}`,
        descriptionFr:
          zone.accessRestriction === 'FORBIDDEN'
            ? `Le flux animé ${fl.name} traverse une zone interdite (${zone.code}).`
            : `Le flux ${fl.name} traverse la zone restreinte ${zone.code} sans point de contrôle détecté.`,
        descriptionEn:
          zone.accessRestriction === 'FORBIDDEN'
            ? `Animated flow ${fl.name} crosses forbidden zone (${zone.code}).`
            : `Flow ${fl.name} crosses restricted zone ${zone.code} with no checkpoint detected.`,
        suggestedFixFr: 'Ajouter un poste de filtrage PIF ou contourner la zone de sécurité.',
        suggestedFixEn: 'Add a screening checkpoint or route the flow around the restricted zone.',
        autoFixable: false,
        status: statusOf(id),
        detectedAt: now,
      });
    }
  }

  // 5. Missing checkpoint warning (only for screening/sterile zones if none detected)
  if (!hasCheckpoint && zone.accessRestriction !== 'FORBIDDEN') {
    const id = `val-airside-nochk-${zone.id}`;
    issues.push({
      id,
      code: 'AIRSIDE_NO_CHECKPOINT',
      category: 'ZONING',
      severity: 'warning',
      levelId: zone.levelId,
      targetRef: zone.id,
      targetType: 'ZONE',
      locationWcs: loc,
      titleFr: `Aucun point de contrôle Airside sur ${zone.code}`,
      titleEn: `No Airside checkpoint on ${zone.code}`,
      descriptionFr: `Aucun nœud CHECKPOINT / PIF n’a été détecté dans la zone restreinte ${zone.code} ni dans une marge de ${margin} m autour de son périmètre.`,
      descriptionEn: `No CHECKPOINT / PIF node was found inside ${zone.code} or within ${margin} m of its perimeter.`,
      suggestedFixFr: 'Placer un nœud de contrôle sûreté (PIF) ou relier une porte d’accès badgée au périmètre.',
      suggestedFixEn: 'Place a security screening checkpoint node (PIF) or badge-controlled gate on the perimeter.',
      autoFixable: false,
      status: statusOf(id),
      detectedAt: now,
    });
  }

  const hasCritical = issues.some((i) => i.severity === 'critical');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  const status: AirsideAccessCheckResult['status'] = hasCritical ? 'CRITICAL' : hasWarning ? 'WARNING' : 'COMPLIANT';

  const summaryFr =
    status === 'COMPLIANT'
      ? `Accès Airside conforme (${checkpointCodes.length} contrôle(s) détecté(s)).`
      : status === 'CRITICAL'
        ? `${issues.filter((i) => i.severity === 'critical').length} alerte(s) critique(s) d’accès Airside détectée(s).`
        : `${issues.length} point(s) de vérification d’accès Airside.`;

  const summaryEn =
    status === 'COMPLIANT'
      ? `Airside access compliant (${checkpointCodes.length} checkpoint(s) found).`
      : status === 'CRITICAL'
        ? `${issues.filter((i) => i.severity === 'critical').length} critical Airside access alert(s) detected.`
        : `${issues.length} Airside access check item(s).`;

  return {
    zoneId: zone.id,
    zoneCode: zone.code,
    levelId: zone.levelId,
    accessRestriction: zone.accessRestriction,
    status,
    hasCheckpoint,
    checkpointCodes,
    unscreenedSegmentCodes,
    overlappingPublicZoneCodes,
    crossingFlowLineCodes,
    summaryFr,
    summaryEn,
    issues,
  };
}

/** Runs automatic Airside security access verification across all restricted zones. */
export function runAirsideSecurityChecks(
  project: Pick<AirportProject, 'zones' | 'geometries' | 'nodes' | 'segments' | 'categories' | 'drawnFlowLines'>,
  options: {
    statusOf?: (issueId: string) => ValidationIssue['status'];
    activeSegments?: CirculationSegment[];
  } = {}
): ValidationIssue[] {
  const allIssues: ValidationIssue[] = [];
  for (const z of project.zones) {
    if (!RESTRICTED_ACCESS_LEVELS.has(z.accessRestriction)) continue;
    const res = verifyAirsideZoneAccess(z, project, options);
    allIssues.push(...res.issues);
  }
  return allIssues;
}
