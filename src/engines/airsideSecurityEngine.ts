/**
 * Airside Security Access Verification Engine.
 * Pure TypeScript — automatically validates restricted security zones against
 * circulation networks, screening checkpoints, public zones, and drawn flow lines.
 */
import type {
  AccessRestriction,
  AirportProject,
  BoundingBox,
  Category,
  CirculationNode,
  CirculationSegment,
  DrawnFlowLine,
  EntityGeometry,
  Equipment,
  Point2D,
  ValidationIssue,
  Zone,
} from '../schema/types';
import { getSegmentPolyline } from './circulationEngine';
import { bboxesOverlap, pointInRawGeometry, segmentIntersection } from './geometryEngine';
import { buildZoneRings, ringsAreaM2, ringsIntersectionAreaM2, ringsBBox } from './topoTwinEngine';

export const RESTRICTED_ACCESS_LEVELS = new Set<AccessRestriction>([
  'SECURITY_RESTRICTED',
  'AIRSIDE_STERILE',
  'INTERNATIONAL_TRANSIT',
  'FORBIDDEN',
]);

export function isAirsideZone(
  zone: Pick<Zone, 'accessRestriction' | 'categoryId'>,
  catById: ReadonlyMap<string, Pick<Category, 'domain'>>
): boolean {
  const cat = catById.get(zone.categoryId);
  return (
    RESTRICTED_ACCESS_LEVELS.has(zone.accessRestriction) ||
    cat?.domain === 'AIRSIDE_CONTROLLED' ||
    cat?.domain === 'BHS'
  );
}

export type SecurityBadgeTier =
  | 'AIRSIDE_ALPHA'
  | 'AIRSIDE_BRAVO'
  | 'AIRSIDE_CHARLIE'
  | 'LANDSIDE_PUBLIC';

export interface SecurityBadgeInfo {
  tier: SecurityBadgeTier;
  code: 'A' | 'B' | 'C' | 'P';
  rank: number; // 3 = Alpha (highest), 2 = Bravo, 1 = Charlie, 0 = Public
  nameFr: string;
  nameEn: string;
  clearanceTagFr: string;
  clearanceTagEn: string;
  descFr: string;
  descEn: string;
  accentHex: string;
  reasonFr?: string;
  reasonEn?: string;
}

export const SECURITY_BADGE_META: Record<SecurityBadgeTier, SecurityBadgeInfo> = {
  AIRSIDE_ALPHA: {
    tier: 'AIRSIDE_ALPHA',
    code: 'A',
    rank: 3,
    nameFr: 'Airside Alpha',
    nameEn: 'Airside Alpha',
    clearanceTagFr: 'Habilitation critique',
    clearanceTagEn: 'Critical clearance',
    descFr: 'Accès piste, zone interdite ou périmètre sûreté critique. Badge Alpha + contrôle biométrique / escorte obligatoires.',
    descEn: 'Apron, forbidden, or critical security perimeter. Alpha pass + biometric check / escort required.',
    accentHex: '#DC2626',
  },
  AIRSIDE_BRAVO: {
    tier: 'AIRSIDE_BRAVO',
    code: 'B',
    rank: 2,
    nameFr: 'Airside Bravo',
    nameEn: 'Airside Bravo',
    clearanceTagFr: 'PIF obligatoire',
    clearanceTagEn: 'Screening required',
    descFr: 'Zone stérile Airside, transit international ou tri bagages BHS. Badge Bravo permanent avec filtrage PIF requis.',
    descEn: 'Sterile Airside, international transit, or BHS area. Permanent Bravo pass with security screening required.',
    accentHex: '#4F46E5',
  },
  AIRSIDE_CHARLIE: {
    tier: 'AIRSIDE_CHARLIE',
    code: 'C',
    rank: 1,
    nameFr: 'Airside Charlie',
    nameEn: 'Airside Charlie',
    clearanceTagFr: 'Personnel autorisé',
    clearanceTagEn: 'Authorized staff',
    descFr: 'Zone opérationnelle, technique ou circulation service. Badge Charlie personnel requis pour l’accès.',
    descEn: 'Operational, technical, or service corridor area. Charlie staff pass required for entry.',
    accentHex: '#D97706',
  },
  LANDSIDE_PUBLIC: {
    tier: 'LANDSIDE_PUBLIC',
    code: 'P',
    rank: 0,
    nameFr: 'Public (Sans badge)',
    nameEn: 'Public (No badge)',
    clearanceTagFr: 'Accès libre',
    clearanceTagEn: 'Open access',
    descFr: 'Zone publique côté ville (Landside). Aucun badge de sécurité Airside obligatoire.',
    descEn: 'Public landside area. No mandatory Airside security pass required.',
    accentHex: '#059669',
  },
};

export function getHighestSecurityBadgeTier(tiers: SecurityBadgeTier[]): SecurityBadgeTier {
  let best: SecurityBadgeTier = 'LANDSIDE_PUBLIC';
  for (const t of tiers) {
    if (SECURITY_BADGE_META[t].rank > SECURITY_BADGE_META[best].rank) best = t;
  }
  return best;
}

export function getRequiredSecurityBadgeForZone(
  zone: Pick<Zone, 'accessRestriction' | 'categoryId' | 'securityBadgeOverride'>,
  catById: ReadonlyMap<string, Pick<Category, 'domain'>>
): SecurityBadgeInfo {
  if (zone.securityBadgeOverride) {
    const base = SECURITY_BADGE_META[zone.securityBadgeOverride];
    return {
      ...base,
      reasonFr: 'Défini manuellement',
      reasonEn: 'Manual override',
    };
  }
  const cat = catById.get(zone.categoryId);
  if (
    zone.accessRestriction === 'FORBIDDEN' ||
    zone.accessRestriction === 'SECURITY_RESTRICTED' ||
    zone.accessRestriction === 'VEHICLE_ONLY'
  ) {
    return SECURITY_BADGE_META.AIRSIDE_ALPHA;
  }
  if (
    zone.accessRestriction === 'AIRSIDE_STERILE' ||
    zone.accessRestriction === 'INTERNATIONAL_TRANSIT' ||
    zone.accessRestriction === 'BHS_RESTRICTED' ||
    cat?.domain === 'AIRSIDE_CONTROLLED' ||
    cat?.domain === 'BHS'
  ) {
    return SECURITY_BADGE_META.AIRSIDE_BRAVO;
  }
  if (
    zone.accessRestriction === 'STAFF_ONLY' ||
    cat?.domain === 'OPERATIONAL' ||
    cat?.domain === 'EXTERNAL_VEHICLE'
  ) {
    return SECURITY_BADGE_META.AIRSIDE_CHARLIE;
  }
  return SECURITY_BADGE_META.LANDSIDE_PUBLIC;
}

export function getRequiredSecurityBadgeForNode(
  node: Pick<CirculationNode, 'type' | 'verticalCategory'>
): SecurityBadgeInfo {
  if (node.type === 'CHECKPOINT' || node.verticalCategory === 'EMERGENCY') {
    return SECURITY_BADGE_META.AIRSIDE_ALPHA;
  }
  if (node.type === 'GATE' || node.type === 'BAGGAGE_CHUTE' || node.type === 'TRANSFER' || node.verticalCategory === 'VVIP') {
    return SECURITY_BADGE_META.AIRSIDE_BRAVO;
  }
  if (node.verticalCategory === 'STAFF' || node.type === 'VEHICLE_ACCESS') {
    return SECURITY_BADGE_META.AIRSIDE_CHARLIE;
  }
  return SECURITY_BADGE_META.LANDSIDE_PUBLIC;
}

export function getRequiredSecurityBadgeForSegment(
  seg: Pick<CirculationSegment, 'flowDomain'>
): SecurityBadgeInfo {
  if (seg.flowDomain === 'VEHICLE') return SECURITY_BADGE_META.AIRSIDE_ALPHA;
  if (seg.flowDomain === 'AIRSIDE' || seg.flowDomain === 'BHS') return SECURITY_BADGE_META.AIRSIDE_BRAVO;
  return SECURITY_BADGE_META.LANDSIDE_PUBLIC;
}

export function getRequiredSecurityBadgeForEquipment(
  eq: Pick<Equipment, 'type'>
): SecurityBadgeInfo {
  if (eq.type === 'SCREENING_EQUIPMENT' || eq.type === 'XRAY_SCREENING') {
    return SECURITY_BADGE_META.AIRSIDE_ALPHA;
  }
  if (eq.type === 'CHECKIN_COUNTER' || eq.type === 'BAG_DROP') {
    return SECURITY_BADGE_META.AIRSIDE_CHARLIE;
  }
  return SECURITY_BADGE_META.AIRSIDE_BRAVO;
}

export function getRequiredSecurityBadgeForFlowLine(
  fl: Pick<DrawnFlowLine, 'domain' | 'category'>
): SecurityBadgeInfo {
  if (fl.category === 'EMERGENCY' || fl.domain === 'EMERGENCY') {
    return SECURITY_BADGE_META.AIRSIDE_ALPHA;
  }
  if (
    fl.category === 'GOODS' ||
    fl.category === 'WASTE' ||
    fl.category === 'CREW_STAFF' ||
    fl.domain === 'GOODS' ||
    fl.domain === 'WASTE' ||
    fl.domain === 'CREW_STAFF'
  ) {
    return SECURITY_BADGE_META.AIRSIDE_CHARLIE;
  }
  if (
    fl.category === 'VVIP' ||
    fl.category === 'TRANSFER' ||
    fl.domain === 'VVIP' ||
    fl.domain === 'TRANSFER' ||
    fl.category === 'OD_INT_DEP' ||
    fl.category === 'OD_INT_DEP_BIZ' ||
    fl.category === 'OD_INT_DEP_PF' ||
    fl.category === 'OD_INT_ARR_CONTACT' ||
    fl.category === 'OD_INT_ARR_REMOTE'
  ) {
    return SECURITY_BADGE_META.AIRSIDE_BRAVO;
  }
  return SECURITY_BADGE_META.LANDSIDE_PUBLIC;
}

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

  // 3. Check overlap with PUBLIC / LANDSIDE_PUBLIC zones on the same floor.
  // TopoTwin exact: real outline intersection > 15% of the smaller zone's exact
  // area (native-bbox prefilter only, no bbox-area heuristic anymore).
  const otherZones = project.zones.filter((oz) => oz.id !== zone.id && oz.levelId === zone.levelId);
  const zoneRings = buildZoneRings(zone, geomById);
  const zoneExactArea = ringsAreaM2(zoneRings);
  for (const oz of otherZones) {
    const ozCat = catById.get(oz.categoryId);
    const isPublic = oz.accessRestriction === 'PUBLIC' || ozCat?.domain === 'LANDSIDE_PUBLIC';
    if (!isPublic) continue;
    const ozGeoms = oz.geometryRefs.map((r) => geomById.get(r)).filter(Boolean) as EntityGeometry[];
    let overlaps = false;
    let overlapRatio = 0;
    let overlapM2 = 0;
    const ozRings = buildZoneRings(oz, geomById);
    if (zoneRings.length > 0 && ozRings.length > 0) {
      const bbA = ringsBBox(zoneRings);
      const bbB = ringsBBox(ozRings);
      const bboxNear =
        !(bbA.maxX < bbB.minX - 0.4 || bbA.minX > bbB.maxX + 0.4 || bbA.maxY < bbB.minY - 0.4 || bbA.minY > bbB.maxY + 0.4);
      if (bboxNear) {
        overlapM2 = ringsIntersectionAreaM2(zoneRings, ozRings);
        const ozExactArea = ringsAreaM2(ozRings);
        const minArea = Math.min(zoneExactArea, ozExactArea);
        overlapRatio = minArea > 1e-9 ? overlapM2 / minArea : 0;
        overlaps = overlapRatio > 0.15;
      }
    } else {
      // No sampled rings (open geometry): legacy bbox prefilter as last resort.
      for (const gA of zoneGeoms) {
        for (const gB of ozGeoms) {
          if (bboxesOverlap(gA.bbox, gB.bbox, -0.4)) { overlaps = true; break; }
        }
        if (overlaps) break;
      }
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
        descriptionFr: `La zone sécurisée ${zone.code} empiète sur la zone publique ${oz.code} (${oz.name}).${overlapM2 > 0 ? ` Recouvrement exact TopoTwin : ${overlapM2.toFixed(1)} m² (${(overlapRatio * 100).toFixed(1)} % de la plus petite zone).` : ''}`,
        descriptionEn: `Restricted zone ${zone.code} overlaps public zone ${oz.code} (${oz.name}).${overlapM2 > 0 ? ` Exact TopoTwin overlap: ${overlapM2.toFixed(1)} m² (${(overlapRatio * 100).toFixed(1)}% of the smaller zone).` : ''}`,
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
