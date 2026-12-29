/**
 * Incremental Import Engine — diff & controlled merge when updating an
 * existing DXF/DWG level while preserving zoning metadata (codes, names,
 * categories, lots, access restrictions, openings, verification status).
 * Pure TypeScript — zero UI dependencies.
 */
import type { AirportProject, CadVertex, EntityGeometry, Layer, Point2D, Zone } from '../schema/types';
import { buildZoneFromPolygon } from './cadDrawingEngine';
import { parseDxfRawAsync } from './dxfParser';
import { polygonArea, polygonSignedArea } from './topoTwinEngine';
import { hashString, UNIT_TO_METERS } from './geometryEngine';
import { computeZoneAdjacencies } from './zoneIntelligenceEngine';

export type IncrementalDiffStatus = 'unchanged' | 'updated' | 'added' | 'removed';

export interface IncomingContourCandidate {
  key: string;
  layer: string;
  vertices: Point2D[];
  /** Bulges alignés sur `vertices` (fidélité des arcs), si présents au DXF. */
  bulges?: number[];
  centroid: Point2D;
  areaM2: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface IncrementalDiffItem {
  id: string;
  status: IncrementalDiffStatus;
  existingZoneId?: string;
  /** Géométrie source du plus grand anneau de la zone (cible exacte du remplacement). */
  existingGeomId?: string;
  existingCode?: string;
  existingName?: string;
  existingAreaM2?: number;
  incoming?: IncomingContourCandidate;
  centroidDistM?: number;
  areaDeltaPct?: number;
  /** Default selection state when applying the diff (guardrail: removed kept by default). */
  defaultSelected: boolean;
  reasonFr: string;
  reasonEn: string;
}

export interface IncrementalDiffReport {
  levelId: string;
  fileName: string;
  incomingCount: number;
  items: IncrementalDiffItem[];
  counts: Record<IncrementalDiffStatus, number>;
}

function ringCentroidAndArea(pts: Point2D[]): { centroid: Point2D; areaM2: number; bbox: IncomingContourCandidate['bbox'] } | null {
  if (pts.length < 3) return null;
  const area = Math.abs(polygonSignedArea(pts));
  if (area < 0.05) return null;
  let cx = 0;
  let cy = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    centroid: { x: cx / pts.length, y: cy / pts.length },
    areaM2: area,
    bbox: { minX, minY, maxX, maxY },
  };
}

function zoneOuterRing(zone: Zone, geomById: Map<string, EntityGeometry>): { ring: Point2D[]; geomId: string } | null {
  let best: { ring: Point2D[]; geomId: string } | null = null;
  let bestArea = 0;
  for (const ref of zone.geometryRefs) {
    const geom = geomById.get(ref);
    if (!geom) continue;
    const raw = geom.rawGeometry;
    const rings: Point2D[][] = [];
    if (raw.kind === 'Contours') {
      for (const c of raw.contours) {
        if (!c.isHole && c.vertices.length >= 3) rings.push(c.vertices.map((v) => ({ x: v.x, y: v.y })));
      }
    } else if (raw.kind === 'Polyline' && raw.closed && raw.vertices.length >= 3) {
      rings.push(raw.vertices.map((v) => ({ x: v.x, y: v.y })));
    }
    for (const r of rings) {
      const a = polygonArea(r);
      if (a > bestArea) {
        bestArea = a;
        best = { ring: r, geomId: geom.id };
      }
    }
  }
  return best;
}

/**
 * Extracts closed polygon candidates directly from a DXF text payload (async, chunked for large files).
 * `unitScale` explicite = facteur forcé ; absent/invalide = auto-détection
 * via $INSUNITS du fichier (un DXF en mm sans réglage manuel ne doit pas
 * arriver avec des coordonnées 1000× trop grandes, sans aucun match).
 */
export async function extractIncomingContoursFromDxf(dxfText: string, unitScale?: number): Promise<IncomingContourCandidate[]> {
  const parsed = await parseDxfRawAsync(dxfText);
  const candidates: IncomingContourCandidate[] = [];
  const detectedScale = UNIT_TO_METERS[parsed.detectedUnits] ?? 1;
  const scale = typeof unitScale === 'number' && Number.isFinite(unitScale) && unitScale > 0 ? unitScale : detectedScale;

  parsed.entities.forEach((ent, idx) => {
    let rawPts: Point2D[] = [];
    let rawBulges: number[] = [];
    const collect = (verts: Array<{ x: number; y: number; bulge?: number }>) => {
      rawPts = verts.map((v) => ({ x: v.x * scale, y: v.y * scale }));
      rawBulges = verts.map((v) => v.bulge ?? 0);
    };
    if ((ent.type === 'LWPOLYLINE' || ent.type === 'POLYLINE') && ent.closed && ent.vertices.length >= 3) {
      collect(ent.vertices);
    } else if (ent.type === 'HATCH' && ent.hatchPaths.length > 0) {
      // Boucle fermée uniquement : une frontière ouverte ne définit pas de pièce.
      const outer = ent.hatchPaths.find((p) => p.closed && p.points.length >= 3);
      if (outer) collect(outer.points);
    }
    if (rawPts.length >= 2) {
      const first = rawPts[0];
      const last = rawPts[rawPts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) {
        rawPts.pop();
        rawBulges.pop();
      }
    }
    const meta = ringCentroidAndArea(rawPts);
    if (!meta) return;
    candidates.push({
      key: `inc-${idx}-${ent.handle || ent.layer}`,
      layer: ent.layer || '0',
      vertices: rawPts,
      bulges: rawBulges,
      centroid: meta.centroid,
      areaM2: meta.areaM2,
      bbox: meta.bbox,
    });
  });

  return candidates;
}

/**
 * Compares incoming closed contours against existing zones on `levelId`.
 * Matching pairs each existing zone to the closest incoming contour within
 * a sensible centroid/area tolerance (greedy best-first).
 */
export function computeIncrementalDiff(
  project: AirportProject,
  levelId: string,
  incoming: IncomingContourCandidate[],
  fileName: string,
  options: {
    areaUnchangedPct?: number;
    centroidUnchangedM?: number;
    maxMatchDistM?: number;
  } = {}
): IncrementalDiffReport {
  const areaTolPct = options.areaUnchangedPct ?? 1.5;
  const distTolM = options.centroidUnchangedM ?? 0.35;
  const maxMatchDistM = options.maxMatchDistM ?? 15.0;

  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  const levelZones = project.zones.filter((z) => z.levelId === levelId);

  const existingMeta = levelZones.map((zone) => {
    const outer = zoneOuterRing(zone, geomById);
    const meta = outer ? ringCentroidAndArea(outer.ring) : null;
    return { zone, meta, primaryGeomId: outer?.geomId };
  });

  // Build candidate match pairs sorted by normalized score (centroid dist + area diff).
  interface MatchEdge {
    zIdx: number;
    iIdx: number;
    dist: number;
    areaPct: number;
    score: number;
  }
  const edges: MatchEdge[] = [];
  for (let zi = 0; zi < existingMeta.length; zi++) {
    const em = existingMeta[zi].meta;
    if (!em) continue;
    for (let ii = 0; ii < incoming.length; ii++) {
      const inc = incoming[ii];
      const dist = Math.hypot(em.centroid.x - inc.centroid.x, em.centroid.y - inc.centroid.y);
      if (dist > maxMatchDistM) continue;
      const areaPct = (Math.abs(em.areaM2 - inc.areaM2) / Math.max(0.01, em.areaM2)) * 100;
      if (areaPct > 85 && dist > 3) continue;
      const score = dist + areaPct * 0.08;
      edges.push({ zIdx: zi, iIdx: ii, dist, areaPct, score });
    }
  }
  edges.sort((a, b) => a.score - b.score);

  const matchedZone = new Set<number>();
  const matchedIncoming = new Set<number>();
  const items: IncrementalDiffItem[] = [];

  for (const edge of edges) {
    if (matchedZone.has(edge.zIdx) || matchedIncoming.has(edge.iIdx)) continue;
    matchedZone.add(edge.zIdx);
    matchedIncoming.add(edge.iIdx);
    const { zone, meta } = existingMeta[edge.zIdx];
    const inc = incoming[edge.iIdx];
    const isUnchanged = edge.dist <= distTolM && edge.areaPct <= areaTolPct;
    items.push({
      id: `diff-${zone.id}-${inc.key}`,
      status: isUnchanged ? 'unchanged' : 'updated',
      existingZoneId: zone.id,
      existingGeomId: existingMeta[edge.zIdx].primaryGeomId,
      existingCode: zone.code,
      existingName: zone.name,
      existingAreaM2: meta?.areaM2,
      incoming: inc,
      centroidDistM: Number(edge.dist.toFixed(2)),
      areaDeltaPct: Number(edge.areaPct.toFixed(1)),
      defaultSelected: !isUnchanged,
      reasonFr: isUnchanged
        ? 'Contour identique : métadonnées et géométrie conservées.'
        : `Contour déplacé (${edge.dist.toFixed(2)} m) ou redimensionné (${edge.areaPct.toFixed(1)} %) — zonage préservé.`,
      reasonEn: isUnchanged
        ? 'Identical outline: metadata and geometry preserved.'
        : `Outline shifted (${edge.dist.toFixed(2)} m) or resized (${edge.areaPct.toFixed(1)}%) — zoning preserved.`,
    });
  }

  // Unmatched incoming -> added
  incoming.forEach((inc, ii) => {
    if (matchedIncoming.has(ii)) return;
    items.push({
      id: `diff-add-${inc.key}`,
      status: 'added',
      incoming: inc,
      defaultSelected: true,
      reasonFr: `Nouveau contour détecté sur ${inc.layer} (${inc.areaM2.toFixed(1)} m²).`,
      reasonEn: `New outline detected on ${inc.layer} (${inc.areaM2.toFixed(1)} m²).`,
    });
  });

  // Unmatched existing -> removed (guardrail: NOT selected by default!)
  existingMeta.forEach(({ zone, meta }, zi) => {
    if (matchedZone.has(zi)) return;
    items.push({
      id: `diff-rem-${zone.id}`,
      status: 'removed',
      existingZoneId: zone.id,
      existingCode: zone.code,
      existingName: zone.name,
      existingAreaM2: meta?.areaM2,
      defaultSelected: false,
      reasonFr: 'Zone absente du nouveau fichier (conservée par défaut pour éviter toute perte).',
      reasonEn: 'Zone missing from the new file (kept by default to avoid data loss).',
    });
  });

  const counts: Record<IncrementalDiffStatus, number> = {
    unchanged: 0,
    updated: 0,
    added: 0,
    removed: 0,
  };
  for (const item of items) counts[item.status] += 1;

  return {
    levelId,
    fileName,
    incomingCount: incoming.length,
    items,
    counts,
  };
}

/**
 * Applies selected diff items to `project` in a single immutable update
 * (1 Ctrl+Z step in App). Preserves all metadata on updated zones.
 */
export function applyIncrementalDiff(
  project: AirportProject,
  report: IncrementalDiffReport,
  selectedItemIds: Set<string>
): {
  nextProject: AirportProject;
  updatedCount: number;
  addedCount: number;
  removedCount: number;
} {
  let zones = [...project.zones];
  let geometries = [...project.geometries];
  let updatedCount = 0;
  let addedCount = 0;
  let removedCount = 0;

  // Contexte d'accueil des zones ajoutées : le dessin RÉEL du niveau cible
  // (Level.drawingIds), pas drawings[0] qui peut appartenir à un autre étage.
  const targetLevel = project.levels.find((l) => l.id === report.levelId);
  const levelDrawingId = targetLevel?.drawingIds?.find((id) => project.drawings.some((d) => d.id === id));
  const drawingId = levelDrawingId ?? project.drawings[0]?.id ?? 'dwg-main';
  // Catégorie honnête pour un contour jamais zoné : « Non classée » si elle
  // existe, sinon la première — jamais une catégorie métier arbitraire.
  const defaultCategory =
    project.categories.find((c) => c.id === 'cat-unclassified') ?? project.categories[0];
  const defaultCategoryId = defaultCategory?.id ?? 'cat-unclassified';
  let layers: Layer[] = [...project.layers];
  const layerByName = new Map<string, Layer>();
  const resolveLayerForContour = (layerName: string): Layer => {
    const key = layerName.toLowerCase();
    const cached = layerByName.get(key);
    if (cached) return cached;
    const existing =
      layers.find((l) => l.drawingId === drawingId && l.name.toLowerCase() === key) ??
      layers.find((l) => l.name.toLowerCase() === key);
    if (existing) {
      layerByName.set(key, existing);
      return existing;
    }
    // Calque source absent du projet : on le crée (id déterministe) plutôt
    // que de rattacher la zone à un calque sans rapport (layers[0]).
    const created: Layer = {
      id: `layer-inc-${hashString(`${drawingId}:${layerName}`).slice(0, 10)}`,
      drawingId,
      levelId: report.levelId,
      name: layerName,
      category: 'DXF Layer',
      colorHex: '#0284C7',
      aciColor: 5,
      visible: true,
      locked: false,
      frozen: false,
      isBackground: false,
      entityCount: 0,
    };
    layers.push(created);
    layerByName.set(key, created);
    return created;
  };
  const bumpLayer = (layer: Layer): Layer => {
    const idx = layers.findIndex((l) => l.id === layer.id);
    if (idx === -1) return layer;
    const updated = { ...layers[idx], entityCount: layers[idx].entityCount + 1 };
    layers[idx] = updated;
    layerByName.set(updated.name.toLowerCase(), updated);
    return updated;
  };
  const now = new Date().toISOString();
  const removeZoneIds = new Set<string>();
  let addSeq = 0;

  for (const item of report.items) {
    if (!selectedItemIds.has(item.id)) continue;

    if (item.status === 'updated' && item.existingZoneId && item.incoming) {
      const zIdx = zones.findIndex((z) => z.id === item.existingZoneId);
      if (zIdx === -1) continue;
      const zone = zones[zIdx];
      const incoming = item.incoming;
      const newVertices: CadVertex[] = incoming.vertices.map((p, pi) => ({
        x: Math.round(p.x * 10000) / 10000,
        y: Math.round(p.y * 10000) / 10000,
        bulge: incoming.bulges?.[pi] ?? 0,
      }));
      // Remplace la géométrie qui a fourni le plus grand anneau (celle sur
      // laquelle le matching a été fait), pas aveuglément geometryRefs[0].
      const primaryRef = item.existingGeomId ?? zone.geometryRefs[0];
      const gIdx = primaryRef ? geometries.findIndex((g) => g.id === primaryRef) : -1;
      if (gIdx !== -1) {
        const g = geometries[gIdx];
        const pts = item.incoming.vertices;
        let perim = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          perim += Math.hypot(b.x - a.x, b.y - a.y);
        }
        const newSvgPath = pts.map((p, pi) => `${pi === 0 ? 'M' : 'L'}${p.x},${-p.y}`).join(' ') + ' Z';
        geometries[gIdx] = {
          ...g,
          svgPath: newSvgPath,
          bbox: item.incoming.bbox,
          centroid: item.incoming.centroid,
          nativeArea: Number(item.incoming.areaM2.toFixed(3)),
          nativePerimeter: Number(perim.toFixed(3)),
          areaMeters2: Number(item.incoming.areaM2.toFixed(3)),
          perimeterMeters: Number(perim.toFixed(3)),
          rawGeometry: { kind: 'Polyline', vertices: newVertices, closed: true },
        };
      }
      zones[zIdx] = {
        ...zone,
        areaMeters2: Math.round(item.incoming.areaM2 * 100) / 100,
        updatedAt: now,
      };
      updatedCount += 1;
    } else if (item.status === 'added' && item.incoming) {
      addSeq += 1;
      const code = `INC-${String(addSeq).padStart(2, '0')}`;
      const contourLayer = bumpLayer(resolveLayerForContour(item.incoming.layer));
      const built = buildZoneFromPolygon({
        drawingId,
        levelId: report.levelId,
        layerId: contourLayer.id,
        vertices: item.incoming.vertices,
        code,
        name: `${item.incoming.layer} (${Math.round(item.incoming.areaM2)} m²)`,
        categoryId: defaultCategoryId,
        accessRestriction: defaultCategory?.defaultAccessLevel ?? 'PUBLIC',
        idSuffix: `INC${addSeq}`,
      });
      if (built) {
        let geometry = built.geometry;
        let zone = built.zone;
        // buildZoneFromPolygon ne porte pas les bulges : les réinjecter pour
        // ne pas aplatir les arcs des contours ajoutés (fidélité source).
        const inc = item.incoming;
        if (inc.bulges?.some((b) => b !== 0)) {
          const verts: CadVertex[] = inc.vertices.map((pt, pi) => ({
            x: Math.round(pt.x * 10000) / 10000,
            y: Math.round(pt.y * 10000) / 10000,
            bulge: inc.bulges?.[pi] ?? 0,
          }));
          const area = Math.round(inc.areaM2 * 100) / 100;
          geometry = {
            ...geometry,
            areaMeters2: area,
            rawGeometry: { kind: 'Polyline', vertices: verts, closed: true },
          };
          zone = { ...zone, areaMeters2: area };
        }
        geometries.push(geometry);
        zones.push(zone);
        addedCount += 1;
      }
    } else if (item.status === 'removed' && item.existingZoneId) {
      removeZoneIds.add(item.existingZoneId);
      removedCount += 1;
    }
  }

  if (removeZoneIds.size > 0) {
    const removedGeomIds = new Set<string>();
    for (const z of zones) {
      if (removeZoneIds.has(z.id)) {
        for (const r of z.geometryRefs) removedGeomIds.add(r);
      }
    }
    zones = zones.filter((z) => !removeZoneIds.has(z.id));
    // Only remove orphan geometries not referenced by remaining zones.
    const stillUsed = new Set<string>();
    for (const z of zones) {
      for (const r of z.geometryRefs) stillUsed.add(r);
    }
    geometries = geometries.filter((g) => !removedGeomIds.has(g.id) || stillUsed.has(g.id));
  }

  // Adjacences : purge des ids supprimés dans TOUTES les zones survivantes
  // (sinon l'inspecteur affiche des voisines fantômes jusqu'au prochain
  // recalcul global), puis recalcul du seul niveau touché si le diff a
  // ajouté/déplacé/supprimé des contours.
  if (removeZoneIds.size > 0) {
    zones = zones.map((z) => {
      const adj = z.adjacentZoneIds.filter((id) => !removeZoneIds.has(id));
      const conn = (z.connectedZoneIds ?? []).filter((id) => !removeZoneIds.has(id));
      return adj.length === z.adjacentZoneIds.length && conn.length === (z.connectedZoneIds?.length ?? 0)
        ? z
        : { ...z, adjacentZoneIds: adj, connectedZoneIds: conn };
    });
  }
  if (addedCount > 0 || updatedCount > 0 || removedCount > 0) {
    const levelZones = zones.filter((z) => z.levelId === report.levelId);
    if (levelZones.length > 0) {
      const adj = computeZoneAdjacencies(levelZones, geometries, 2.0);
      zones = zones.map((z) => {
        if (z.levelId !== report.levelId) return z;
        const next = adj[z.id] ?? [];
        const same =
          next.length === z.adjacentZoneIds.length && next.every((id, i) => id === z.adjacentZoneIds[i]);
        return same ? z : { ...z, adjacentZoneIds: next };
      });
    }
  }

  return {
    nextProject: {
      ...project,
      zones,
      geometries,
      layers,
      openings: (project.openings ?? []).filter(
        (op) => !removeZoneIds.has(op.zoneAId) && (!op.zoneBId || !removeZoneIds.has(op.zoneBId))
      ),
      updatedAt: now,
    },
    updatedCount,
    addedCount,
    removedCount,
  };
}
