/**
 * Unified Validation & Quality Control Center Engine.
 * Detects geometry, zoning, circulation, BHS, vehicle, and epistemic data issues
 * across the entire multi-level project.
 */
import type { AirportProject, ValidationIssue, Zone } from '../schema/types';
import {
  buildRouteGeometry,
  detectCirculationCrossings,
  detectForbiddenZoneTraversals,
  findDisconnectedNodes,
} from './circulationEngine';
import { analyzeBhsSystem } from './bhsEngine';
import { analyzeTopoCoverage } from './topoTwinEngine';
import { applyScenarioOverrides } from './scenarioEngine';
import { isAirsideZone, runAirsideSecurityChecks } from './airsideSecurityEngine';
import { detectOpenings, evaluateOpeningPlacement, openingIsControlled } from './openingEngine';
import { analyzePmrGraph, PMR_DEFAULT_MIN_WIDTH_M } from './pmrGraphEngine';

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
  const topoReport = analyzeTopoCoverage(project, { computeSharedBoundaries: true, adjacencyToleranceM: 0.05, minOverlapM2: 0.01 });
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

  // 2bis. TopoTwin Openings: controlled passages on restricted/public boundaries
  const storedOpenings = project.openings ?? [];
  const detectedOpenings = detectOpenings(project, topoReport);
  const categoryById = new Map(project.categories.map((c) => [c.id, c]));
  const isPublicZone = (z: Zone) =>
    z.accessRestriction === 'PUBLIC' || categoryById.get(z.categoryId)?.domain === 'LANDSIDE_PUBLIC';
  const openingPairKey = (a: string, b: string | null) => [a, b ?? ''].sort().join('|');
  const controlledPairKeys = new Set<string>();
  for (const op of storedOpenings) {
    if (!openingIsControlled(op)) continue;
    if (evaluateOpeningPlacement(op, project).onBoundary) controlledPairKeys.add(openingPairKey(op.zoneAId, op.zoneBId));
  }
  for (const cand of detectedOpenings) {
    if (openingIsControlled(cand)) controlledPairKeys.add(openingPairKey(cand.zoneAId, cand.zoneBId));
  }

  for (const op of storedOpenings) {
    const zA = zoneById.get(op.zoneAId);
    const zB = op.zoneBId ? zoneById.get(op.zoneBId) : undefined;
    if (!zA || (op.zoneBId !== null && !zB)) {
      const id = `val-opn-zone-${op.id}`;
      issues.push({
        id, code: 'OPENING_UNKNOWN_ZONE', category: 'ZONING', severity: 'warning',
        levelId: op.levelId, targetRef: op.id, targetType: 'ZONE', locationWcs: op.position,
        titleFr: `Ouverture sans zone valide : ${op.code}`,
        titleEn: `Opening with unknown zone: ${op.code}`,
        descriptionFr: `L’ouverture ${op.code} référence une zone introuvable (${op.zoneAId}${op.zoneBId ? ` / ${op.zoneBId}` : ''}).`,
        descriptionEn: `Opening ${op.code} references a missing zone (${op.zoneAId}${op.zoneBId ? ` / ${op.zoneBId}` : ''}).`,
        suggestedFixFr: 'Relier l’ouverture à deux zones existantes du même niveau, ou la supprimer.',
        suggestedFixEn: 'Link the opening to two existing zones on the same level, or delete it.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
      continue;
    }
    const placement = evaluateOpeningPlacement(op, project);
    if (!placement.onBoundary) {
      const id = `val-opn-off-${op.id}`;
      issues.push({
        id, code: 'OPENING_OFF_BOUNDARY', category: 'ZONING', severity: 'warning',
        levelId: op.levelId, targetRef: op.id, targetType: 'ZONE', locationWcs: op.position,
        titleFr: `Ouverture hors frontière : ${op.code}`,
        titleEn: `Opening off boundary: ${op.code}`,
        descriptionFr: `L’ouverture ${op.code} est à ${placement.distanceM.toFixed(2)} m de la frontière partagée entre ${zA.code}${zB ? ` et ${zB.code}` : ''} (tolérance 0,50 m).`,
        descriptionEn: `Opening ${op.code} sits ${placement.distanceM.toFixed(2)} m from the shared boundary between ${zA.code}${zB ? ` and ${zB.code}` : ''} (0.50 m tolerance).`,
        suggestedFixFr: 'Replacer l’ouverture sur la frontière commune des deux zones.',
        suggestedFixEn: 'Move the opening onto the zones’ shared boundary.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
    const width = op.widthMeters?.value ?? null;
    const minWidth = op.kind === 'VEHICLE_GATE' ? 2.5 : 0.8;
    if (width !== null && width < minWidth) {
      const id = `val-opn-narrow-${op.id}`;
      issues.push({
        id, code: 'OPENING_NARROW', category: 'ZONING', severity: 'warning',
        levelId: op.levelId, targetRef: op.id, targetType: 'ZONE', locationWcs: op.position,
        titleFr: `Ouverture trop étroite : ${op.code}`,
        titleEn: `Opening too narrow: ${op.code}`,
        descriptionFr: `Largeur déclarée ${width.toFixed(2)} m < seuil ${minWidth.toFixed(1)} m pour ce type d’ouverture.`,
        descriptionEn: `Declared width ${width.toFixed(2)} m < ${minWidth.toFixed(1)} m threshold for this opening type.`,
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
  }

  for (const boundary of topoReport.sharedBoundaries) {
    if (boundary.sharedLengthM < 0.5) continue;
    const zA = zoneById.get(boundary.zoneAId);
    const zB = zoneById.get(boundary.zoneBId);
    if (!zA || !zB) continue;
    const restrictedPublicCross =
      (isAirsideZone(zA, categoryById) && isPublicZone(zB)) || (isAirsideZone(zB, categoryById) && isPublicZone(zA));
    if (!restrictedPublicCross) continue;
    if (controlledPairKeys.has(openingPairKey(boundary.zoneAId, boundary.zoneBId))) continue;
    const seg = boundary.segments[0];
    const id = `val-opn-bnd-${openingPairKey(boundary.zoneAId, boundary.zoneBId)}`;
    issues.push({
      id, code: 'AIRSIDE_BOUNDARY_NO_CONTROLLED_OPENING', category: 'ZONING', severity: 'warning',
      levelId: boundary.levelId, targetRef: boundary.zoneAId, targetType: 'ZONE',
      locationWcs: seg ? { x: (seg[0].x + seg[1].x) / 2, y: (seg[0].y + seg[1].y) / 2 } : undefined,
      titleFr: `Frontière sans ouverture contrôlée : ${zA.code} / ${zB.code}`,
      titleEn: `Boundary without controlled opening: ${zA.code} / ${zB.code}`,
      descriptionFr: `Ces zones partagent ${boundary.sharedLengthM.toFixed(1)} m de frontière, dont une restreinte et une publique, sans sas ni point de contrôle détecté ou enregistré.`,
      descriptionEn: `These zones share ${boundary.sharedLengthM.toFixed(1)} m of boundary, one restricted and one public, with no detected or registered checkpoint/airlock.`,
      suggestedFixFr: 'Enregistrer les ouvertures détectées (module Rapports → TopoTwin) ou créer un sas/point de contrôle sur cette frontière.',
      suggestedFixEn: 'Register detected openings (Reports → TopoTwin) or create an airlock/checkpoint on this boundary.',
      autoFixable: false, status: statusOf(id), detectedAt: now,
    });
  }

  // 2bis. Graphe PMR / évacuation (zones + ouvertures enregistrées).
  // Actif seulement si le modèle porte des ouvertures enregistrées : sans
  // elles, toute zone serait « inatteignable » et noierait les vrais signaux.
  if (storedOpenings.length > 0) {
    const pmr = analyzePmrGraph(project, { minWidthM: PMR_DEFAULT_MIN_WIDTH_M });
    const zoneCentroid = (zone: Zone) => {
      const g = geomById.get(zone.geometryRefs[0]);
      return g ? { x: g.centroid.x, y: g.centroid.y } : undefined;
    };
    for (const op of pmr.narrowPmrOpenings) {
      const id = `val-pmr-narrow-${op.id}`;
      const width = op.widthMeters?.value ?? 0;
      issues.push({
        id, code: 'PMR_OPENING_TOO_NARROW', category: 'ZONING', severity: 'warning',
        levelId: op.levelId, targetRef: op.id, targetType: 'ZONE', locationWcs: op.position,
        titleFr: `Passage non conforme PMR : ${op.code}`,
        titleEn: `Not PMR-compliant passage: ${op.code}`,
        descriptionFr: `Largeur libre déclarée ${width.toFixed(2)} m < ${PMR_DEFAULT_MIN_WIDTH_M.toFixed(2)} m requis pour l’accessibilité des personnes à mobilité réduite (ouverture piétonne).`,
        descriptionEn: `Declared clear width ${width.toFixed(2)} m < ${PMR_DEFAULT_MIN_WIDTH_M.toFixed(2)} m required for reduced-mobility accessibility (pedestrian opening).`,
        suggestedFixFr: 'Élargir l’ouverture à au moins 0,90 m, ou la requalifier (portail véhicule / passe-bagages) si elle n’est pas destinée aux piétons.',
        suggestedFixEn: 'Widen the opening to at least 0.90 m, or reclassify it (vehicle gate / baggage pass) if it is not meant for pedestrians.',
        autoFixable: false, status: statusOf(id), detectedAt: now,
      });
    }
    if (pmr.entryZoneIds.length > 0) {
      for (const zone of pmr.unreachableZones) {
        const id = `val-pmr-unreach-${zone.id}`;
        issues.push({
          id, code: 'PMR_ZONE_UNREACHABLE', category: 'ZONING', severity: 'warning',
          levelId: zone.levelId, targetRef: zone.id, targetType: 'ZONE', locationWcs: zoneCentroid(zone),
          titleFr: `Zone inatteignable en PMR : ${zone.code}`,
          titleEn: `Zone unreachable for PMR users: ${zone.code}`,
          descriptionFr: `Aucun parcours conforme PMR (piéton, non fermé, largeur ≥ ${PMR_DEFAULT_MIN_WIDTH_M.toFixed(2)} m) ne relie cette zone aux entrées publiques, sur la base des ouvertures enregistrées.`,
          descriptionEn: `No PMR-compliant route (pedestrian, not closed, width ≥ ${PMR_DEFAULT_MIN_WIDTH_M.toFixed(2)} m) connects this zone to the public entrances, based on registered openings.`,
          suggestedFixFr: 'Créer ou élargir une ouverture conforme sur le trajet, ou enregistrer l’ouverture manquante (Rapports → TopoTwin, ou outil « Ouverture »).',
          suggestedFixEn: 'Create or widen a compliant opening along the route, or register the missing opening (Reports → TopoTwin, or the "Opening" tool).',
          autoFixable: false, status: statusOf(id), detectedAt: now,
        });
      }
    }
    const hasAnyExterior = storedOpenings.some((op) => op.zoneBId === null);
    if (hasAnyExterior) {
      for (const zone of pmr.noPmrEgressZones) {
        const id = `val-pmr-egress-${zone.id}`;
        const pedestrianOnly = pmr.pedestrianEgressZoneIds.has(zone.id);
        issues.push({
          id, code: 'PMR_NO_EGRESS', category: 'ZONING', severity: 'warning',
          levelId: zone.levelId, targetRef: zone.id, targetType: 'ZONE', locationWcs: zoneCentroid(zone),
          titleFr: `Sans issue PMR vers l’extérieur : ${zone.code}`,
          titleEn: `No PMR egress to the outside: ${zone.code}`,
          descriptionFr: pedestrianOnly
            ? 'Cette zone peut rejoindre l’extérieur à pied, mais aucun itinéraire complet n’est conforme PMR (largeur, fermeture ou liaison verticale type escalier).'
            : 'Cette zone ne peut rejoindre l’extérieur par aucune ouverture piétonne enregistrée : impasse totale pour l’évacuation comme pour l’accès PMR.',
          descriptionEn: pedestrianOnly
            ? 'This zone can reach the outside on foot, but no complete route is PMR-compliant (width, closure, or stair-type vertical link).'
            : 'This zone cannot reach the outside through any registered pedestrian opening: a total dead end for both evacuation and PMR access.',
          suggestedFixFr: 'Assurer un itinéraire complet conforme PMR jusqu’à l’extérieur (ouvertures ≥ 0,90 m et/ou ascenseur/rampe sur les niveaux).',
          suggestedFixEn: 'Ensure a complete PMR-compliant route to the outside (openings ≥ 0.90 m and/or lift/ramp between levels).',
          autoFixable: false, status: statusOf(id), detectedAt: now,
        });
      }
    }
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
