/**
 * Unified Validation & Quality Control Center Engine.
 * Detects geometry, zoning, circulation, BHS, vehicle, and epistemic data issues
 * across the entire multi-level project.
 */
import type { AirportProject, ValidationIssue } from '../schema/types';
import {
  buildRouteGeometry,
  detectCirculationCrossings,
  detectForbiddenZoneTraversals,
  findDisconnectedNodes,
} from './circulationEngine';
import { analyzeBhsSystem } from './bhsEngine';
import { analyzeTopoCoverage } from './topoTwinEngine';
import { applyScenarioOverrides } from './scenarioEngine';
import { runAirsideSecurityChecks } from './airsideSecurityEngine';

export function runProjectValidation(project: AirportProject, activeScenarioId: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const now = new Date().toISOString();
  const prevStatus = new Map(project.validationIssues.map((i) => [i.id, i.status]));
  const statusOf = (id: string) => prevStatus.get(id) ?? 'OPEN';

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const zoneNames = new Map<string, string[]>();

  // 1. Unitless drawings
  for (const d of project.drawings) {
    if (d.isUnitlessFallback || d.units === 'Unitless') {
      const id = `val-unitless-${d.id}`;
      issues.push({
        id, code: 'UNITLESS_DRAWING', category: 'GEOMETRY', severity: 'warning',
        targetRef: d.id, targetType: 'DRAWING',
        titleFr: `Unité absente sur ${d.fileName}`,
        titleEn: `Missing drawing units on ${d.fileName}`,
        descriptionFr: 'Le dessin est déclaré "Unitless". Confirmez l’unité réelle (mm/cm/m) pour fiabiliser les surfaces.',
        descriptionEn: 'Drawing reports Unitless ($INSUNITS=0). Verify true units to ensure accurate areas.',
        suggestedFixFr: 'Ouvrir Plans & DWG et définir l’unité exacte du plan.',
        suggestedFixEn: 'Open Plan Manager and confirm exact units.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
  }

  // 2. Zoning checks
  const zoneById = new Map(project.zones.map((z) => [z.id, z]));
  for (const z of project.zones) {
    const firstG = geomById.get(z.geometryRefs[0]);
    const loc = firstG?.centroid;

    if (!z.name.trim() || z.name.toLowerCase().includes('sans nom')) {
      const id = `val-noname-${z.id}`;
      issues.push({
        id, code: 'MISSING_NAME', category: 'ZONING', severity: 'warning',
        levelId: z.levelId, targetRef: z.id, targetType: 'ZONE', locationWcs: loc,
        titleFr: `Zone sans nom (${z.code})`, titleEn: `Unnamed zone (${z.code})`,
        descriptionFr: 'Aucun texte ou attribut d’identification n’a été confirmé.',
        descriptionEn: 'No name or identifying text was confirmed.',
        suggestedFixFr: 'Sélectionner la zone et renseigner son nom officiel.',
        suggestedFixEn: 'Select zone and enter its official name.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
    if (z.categoryId === 'cat-unclassified') {
      const id = `val-uncat-${z.id}`;
      issues.push({
        id, code: 'MISSING_CATEGORY', category: 'ZONING', severity: 'warning',
        levelId: z.levelId, targetRef: z.id, targetType: 'ZONE', locationWcs: loc,
        titleFr: `Zone non classée : ${z.code}`, titleEn: `Unclassified zone: ${z.code}`,
        descriptionFr: `${z.name} (${z.areaMeters2.toFixed(1)} m²) appartient à la catégorie "Non classée".`,
        descriptionEn: `${z.name} (${z.areaMeters2.toFixed(1)} m²) is assigned to "Unclassified".`,
        suggestedFixFr: 'Affecter une catégorie fonctionnelle dans le module Zonage.',
        suggestedFixEn: 'Assign a functional category in Zoning module.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
    if (z.areaMeters2 <= 1.0) {
      const id = `val-tiny-${z.id}`;
      issues.push({
        id, code: 'ABNORMAL_AREA', category: 'ZONING', severity: 'info',
        levelId: z.levelId, targetRef: z.id, targetType: 'ZONE', locationWcs: loc,
        titleFr: `Surface inhabituellement faible (${z.code})`, titleEn: `Abnormally small area (${z.code})`,
        descriptionFr: `Surface calculée : ${z.areaMeters2.toFixed(2)} m². Vérifier le contour ou les unités.`,
        descriptionEn: `Computed area: ${z.areaMeters2.toFixed(2)} m². Verify contour or units.`,
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }

    const dupKey = `${z.levelId}:${z.name.trim().toLowerCase()}`;
    zoneNames.set(dupKey, [...(zoneNames.get(dupKey) ?? []), z.id]);
  }

  for (const [key, ids] of zoneNames) {
    if (ids.length > 1) {
      const id = `val-dupname-${key}`;
      issues.push({
        id, code: 'DUPLICATE_NAME', category: 'ZONING', severity: 'info',
        targetRef: ids[0], targetType: 'ZONE',
        titleFr: `Noms en double (${ids.length} zones)`, titleEn: `Duplicate zone names (${ids.length})`,
        descriptionFr: `Plusieurs zones partagent le même libellé sur ce niveau.`,
        descriptionEn: `Multiple zones share the same label on this level.`,
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
  }

  // Exact overlap detection (TopoTwin): real intersection area of the outlines.
  // Alert id keeps the legacy `val-ovl-<pair>` shape so persisted OPEN/RESOLVED/
  // IGNORED/ACKNOWLEDGED statuses carry over to the exact calculation.
  const topoReport = analyzeTopoCoverage(project, { computeSharedBoundaries: false, minOverlapM2: 0.01 });
  for (const pair of topoReport.overlaps) {
    if (pair.overlapM2 <= 0.05 || pair.pctOfSmaller <= 0.45) continue;
    const zA = zoneById.get(pair.zoneAId);
    const zB = zoneById.get(pair.zoneBId);
    const pairKey = [pair.zoneAId, pair.zoneBId].sort().join('|');
    const id = `val-ovl-${pairKey}`;
    const pctFr = (pair.pctOfSmaller * 100).toFixed(1).replace('.', ',');
    const overlapFr = pair.overlapM2.toFixed(1).replace('.', ',');
    issues.push({
      id, code: 'OVERLAPPING_ZONES', category: 'ZONING', severity: 'warning',
      levelId: pair.levelId, targetRef: pair.zoneAId, targetType: 'ZONE',
      locationWcs: pair.centroid ?? undefined,
      titleFr: `Chevauchement : ${zA?.code ?? pair.zoneAId} / ${zB?.code ?? pair.zoneBId}`,
      titleEn: `Overlap: ${zA?.code ?? pair.zoneAId} / ${zB?.code ?? pair.zoneBId}`,
      descriptionFr: `Recouvrement exact TopoTwin : ${overlapFr} m² (${pctFr} % de la plus petite zone).`,
      descriptionEn: `Exact TopoTwin overlap: ${pair.overlapM2.toFixed(1)} m² (${(pair.pctOfSmaller * 100).toFixed(1)}% of the smaller zone).`,
      suggestedFixFr: 'Vérifier les contours (vue Couverture TopoTwin) ou fusionner logiquement (sans altérer le DWG).',
      suggestedFixEn: 'Inspect contours (TopoTwin Coverage view) or logically merge without altering the DWG.',
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  // 3. Circulation graph checks (scenario-aware!)
  const eff = applyScenarioOverrides(project, activeScenarioId);
  const disconnected = findDisconnectedNodes(project.nodes, eff.segments);
  for (const n of disconnected) {
    const id = `val-disc-${n.id}`;
    issues.push({
      id, code: 'DISCONNECTED_NODE', category: 'CIRCULATION', severity: 'warning',
      levelId: n.levelId, targetRef: n.id, targetType: 'NODE', locationWcs: n.position,
      titleFr: `Nœud isolé : ${n.code}`, titleEn: `Disconnected node: ${n.code}`,
      descriptionFr: `Le nœud "${n.label}" n’est relié à aucun segment actif.`,
      descriptionEn: `Node "${n.label}" has no active connecting segments.`,
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  for (const r of project.routes) {
    const rg = buildRouteGeometry(r, project.nodes, eff.segments, project.levels);
    if (rg.isBroken) {
      const id = `val-route-${r.id}`;
      issues.push({
        id, code: 'BROKEN_ROUTE', category: 'CIRCULATION', severity: 'critical',
        targetRef: r.id, targetType: 'ROUTE',
        titleFr: `Itinéraire interrompu : ${r.code}`, titleEn: `Broken route: ${r.code}`,
        descriptionFr: `L’itinéraire "${r.name}" contient des segments manquants ou disjoints.`,
        descriptionEn: `Route "${r.name}" has missing or disconnected segments.`,
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
  }

  const crossings = detectCirculationCrossings(project.nodes, eff.segments, project.separationRules);
  for (const c of crossings) {
    const id = `val-${c.id}`;
    issues.push({
      id, code: 'FLOW_CROSSING', category: 'VEHICLES', severity: c.severity,
      levelId: c.levelId, targetRef: c.segmentAId, targetType: 'SEGMENT', locationWcs: c.location,
      titleFr: 'Croisement flux piétons / véhicules', titleEn: 'Pedestrian / Vehicle grade crossing',
      descriptionFr: c.descriptionFr, descriptionEn: c.descriptionEn,
      suggestedFixFr: 'Prévoir passage protégé, dénivelé ou réorganisation Landside.',
      suggestedFixEn: 'Add protected crossing, grade separation, or reorganize Landside lane.',
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  const forbHits = detectForbiddenZoneTraversals(project.nodes, eff.segments, project.zones, project.geometries);
  for (const h of forbHits) {
    const id = `val-forb-${h.segmentId}-${h.zoneId}`;
    issues.push({
      id, code: 'FORBIDDEN_TRAVERSAL', category: 'CIRCULATION', severity: 'critical',
      levelId: h.levelId, targetRef: h.segmentId, targetType: 'SEGMENT', locationWcs: h.location,
      titleFr: 'Traversée d’une zone interdite', titleEn: 'Segment crosses forbidden zone',
      descriptionFr: `Un segment actif traverse une zone classée FORBIDDEN.`,
      descriptionEn: `An active segment traverses a zone marked FORBIDDEN.`,
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  // 4. BHS Checks
  const bhs = analyzeBhsSystem(eff.equipment, eff.baggageFlows, { disabledEquipmentIds: eff.disabledEquipmentIds });
  for (const a of bhs.anomalies) {
    const eq = a.equipmentId ? project.equipment.find((e) => e.id === a.equipmentId) : undefined;
    const id = `val-${a.id}`;
    issues.push({
      id, code: a.code, category: 'BHS', severity: a.severity,
      levelId: eq?.levelId, targetRef: a.equipmentId ?? a.flowId, targetType: a.equipmentId ? 'EQUIPMENT' : 'BHS_FLOW',
      locationWcs: eq?.position,
      titleFr: a.code === 'BHS_CAPACITY_EXCEEDED' ? `Saturation BHS (${eq?.code ?? ''})` : a.code === 'BHS_ISOLATED' ? `Équipement BHS isolé (${eq?.code ?? ''})` : `Alerte BHS`,
      titleEn: a.messageEn,
      descriptionFr: a.messageFr, descriptionEn: a.messageEn,
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  // 5. Automatic Airside Security Access Checks
  const airsideIssues = runAirsideSecurityChecks(project, {
    statusOf,
    activeSegments: eff.segments,
  });
  issues.push(...airsideIssues);

  // Sort critical first
  const rank = { critical: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
