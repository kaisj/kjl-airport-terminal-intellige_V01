/**
 * Incremental Import Engine — diff & controlled merge when updating an
 * existing DXF/DWG level while preserving zoning metadata (codes, names,
 * categories, lots, access restrictions, openings, verification status).
 * Pure TypeScript — zero UI dependencies.
 */
import type { AirportProject, CadVertex, EntityGeometry, Point2D, Zone } from '../schema/types';
import { buildZoneFromPolygon } from './cadDrawingEngine';
import { parseDxfRawAsync } from './dxfParser';
import { polygonArea, polygonSignedArea } from './topoTwinEngine';

export type IncrementalDiffStatus = 'unchanged' | 'updated' | 'added' | 'removed';

export interface IncomingContourCandidate {
  key: string;
  layer: string;
  vertices: Point2D[];
  centroid: Point2D;
  areaM2: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface IncrementalDiffItem {
  id: string;
  status: IncrementalDiffStatus;
  existingZoneId?: string;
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

function zoneOuterRing(zone: Zone, geomById: Map<string, EntityGeometry>): Point2D[] | null {
  let best: Point2D[] | null = null;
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
        best = r;
      }
    }
  }
  return best;
}

/** Extracts closed polygon candidates directly from a DXF text payload (async, chunked for large files). */
export async function extractIncomingContoursFromDxf(dxfText: string, unitScale = 1): Promise<IncomingContourCandidate[]> {
  const parsed = await parseDxfRawAsync(dxfText);
  const candidates: IncomingContourCandidate[] = [];
  const scale = Number.isFinite(unitScale) && unitScale > 0 ? unitScale : 1;

  parsed.entities.forEach((ent, idx) => {
    let rawPts: Point2D[] = [];
    if ((ent.type === 'LWPOLYLINE' || ent.type === 'POLYLINE') && ent.closed && ent.vertices.length >= 3) {
      rawPts = ent.vertices.map((v) => ({ x: v.x * scale, y: v.y * scale }));
    } else if (ent.type === 'HATCH' && ent.hatchPaths.length > 0) {
      const outer = ent.hatchPaths.find((p) => p.closed && p.points.length >= 3) ?? ent.hatchPaths[0];
      if (outer && outer.points.length >= 3) {
        rawPts = outer.points.map((v) => ({ x: v.x * scale, y: v.y * scale }));
      }
    }
    if (rawPts.length >= 2) {
      const first = rawPts[0];
      const last = rawPts[rawPts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) rawPts.pop();
    }
    const meta = ringCentroidAndArea(rawPts);
    if (!meta) return;
    candidates.push({
      key: `inc-${idx}-${ent.handle || ent.layer}`,
      layer: ent.layer || '0',
      vertices: rawPts,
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
    const ring = zoneOuterRing(zone, geomById);
    const meta = ring ? ringCentroidAndArea(ring) : null;
    return { zone, meta };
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

  const drawingId = project.drawings[0]?.id ?? 'dwg-main';
  const defaultLayerId = project.layers[0]?.id ?? 'layer-web-drawn';
  const defaultCategoryId = project.categories[0]?.id ?? 'cat-unclassified';
  const now = new Date().toISOString();
  const removeZoneIds = new Set<string>();
  let addSeq = 0;

  for (const item of report.items) {
    if (!selectedItemIds.has(item.id)) continue;

    if (item.status === 'updated' && item.existingZoneId && item.incoming) {
      const zIdx = zones.findIndex((z) => z.id === item.existingZoneId);
      if (zIdx === -1) continue;
      const zone = zones[zIdx];
      const newVertices: CadVertex[] = item.incoming.vertices.map((p) => ({
        x: Math.round(p.x * 10000) / 10000,
        y: Math.round(p.y * 10000) / 10000,
        bulge: 0,
      }));
      const primaryRef = zone.geometryRefs[0];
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
      const built = buildZoneFromPolygon({
        drawingId,
        levelId: report.levelId,
        layerId: defaultLayerId,
        vertices: item.incoming.vertices,
        code,
        name: `${item.incoming.layer} (${Math.round(item.incoming.areaM2)} m²)`,
        categoryId: defaultCategoryId,
        accessRestriction: 'PUBLIC',
        idSuffix: `INC${addSeq}`,
      });
      if (built) {
        geometries.push(built.geometry);
        zones.push(built.zone);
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

  return {
    nextProject: {
      ...project,
      zones,
      geometries,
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
