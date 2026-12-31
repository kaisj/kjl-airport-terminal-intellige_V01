/**
 * Zone Intelligence Engine — Auto-detection, 8-level identification cascade,
 * rule-based classification, adjacency graph detection, logical merge/split (never mutates DWG!).
 */
import type {
  Category,
  ClassificationRule,
  EntityGeometry,
  IdentificationSource,
  Layer,
  Zone,
} from '../schema/types';
import { makeDeterministicUuid, pointInRawGeometry, SpatialIndex } from './geometryEngine';
import { buildZoneRings, ringsBBox, ringsMinDistanceM, ringsSharedBoundary } from './topoTwinEngine';
import type { DxfTextItem } from './dxfParser';

export interface IdentificationResult {
  name: string;
  code: string;
  source: IdentificationSource;
  confidence: number;
  evidence: string;
}

const KEYWORD_CATEGORY_MAP: Array<{ pattern: RegExp; categoryId: string }> = [
  { pattern: /\bcheck[-_\s]?in\b|enregistr|\bchk\b/i, categoryId: 'cat-checkin' },
  { pattern: /secur|sûret|suret|pif|screen/i, categoryId: 'cat-security' },
  { pattern: /passport|passeport|immig|border|paf|\bpass\b|id\s*check/i, categoryId: 'cat-passport' },
  { pattern: /gate|porte|embarqu/i, categoryId: 'cat-gate' },
  { pattern: /lounge|salon|attente\s*emb/i, categoryId: 'cat-lounge' },
  { pattern: /reclaim|livraison\s*bag|carrousel|rcl/i, categoryId: 'cat-reclaim' },
  { pattern: /customs|douane|cst/i, categoryId: 'cat-customs' },
  { pattern: /transfer|corresp|transit|trf/i, categoryId: 'cat-transfer' },
  { pattern: /arriv|arr[-_\s]/i, categoryId: 'cat-arr-hall' },
  { pattern: /depart|départ|dep[-_\s]/i, categoryId: 'cat-dep-hall' },
  { pattern: /retail|duty|commerc|shop|boutiq/i, categoryId: 'cat-retail' },
  { pattern: /restaur|cafe|café|f&b|food/i, categoryId: 'cat-fb' },
  { pattern: /toilet|wc|sanit|restroom|washroom|lavator/i, categoryId: 'cat-toilets' },
  { pattern: /circulat|corridor|couloir|concourse/i, categoryId: 'cat-pub-circ' },
  { pattern: /park|prk|stationn/i, categoryId: 'cat-parking' },
  { pattern: /curb|drop[-_\s]?off|d[ée]pose|mse|ramp/i, categoryId: 'cat-dropoff' },
  { pattern: /ebs|early\s*bag/i, categoryId: 'cat-bhs-ebs' },
  { pattern: /make[-_\s]?up|mku/i, categoryId: 'cat-bhs-makeup' },
  { pattern: /sort|tri\s*auto|srt/i, categoryId: 'cat-bhs-sort' },
  { pattern: /bhs|baggag|bagag/i, categoryId: 'cat-bhs-screen' },
  { pattern: /tech|mep|hvac|elec|cvc/i, categoryId: 'cat-tech' },
  { pattern: /first\s*aid|clinic|medical|infirm|secours|health/i, categoryId: 'cat-admin' },
  { pattern: /support\s*facilit|facilit|\bboh\b|back\s*of\s*house/i, categoryId: 'cat-storage' },
  { pattern: /office|bureau|admin|airline|compagn/i, categoryId: 'cat-airline-off' },
  { pattern: /hall/i, categoryId: 'cat-public-hall' },
];

/** 8-level zone identification cascade preserving provenance & confidence. */
export function identifyGeometryAsZone(
  geom: EntityGeometry,
  layer: Layer | undefined,
  texts: DxfTextItem[]
): IdentificationResult {
  // 1. UUID / app metadata
  if (geom.attributes?.ZONE_NAME || geom.attributes?.NAME) {
    return {
      name: geom.attributes.ZONE_NAME ?? geom.attributes.NAME,
      code: geom.attributes.ZONE_CODE ?? geom.dwgHandle,
      source: 'BLOCK_ATTRIBUTE',
      confidence: 0.92,
      evidence: `Attribut bloc détecté`,
    };
  }
  // 2–3. Contained text
  const contained = texts.filter((t) => pointInRawGeometry(t.position, geom.rawGeometry));
  if (contained.length === 1) {
    const label = contained[0].text.trim();
    return {
      name: label,
      code: label.replace(/[^A-Za-z0-9-]/g, '').slice(0, 8).toUpperCase() || `Z-${geom.dwgHandle}`,
      source: 'CONTAINED_TEXT',
      confidence: 0.88,
      evidence: `Texte contenu "${label}" (#${contained[0].handle})`,
    };
  }
  if (contained.length > 1) {
    const primary = contained[0].text.trim();
    return {
      name: primary,
      code: primary.replace(/[^A-Za-z0-9-]/g, '').slice(0, 8).toUpperCase() || `Z-${geom.dwgHandle}`,
      source: 'CONTAINED_TEXT',
      confidence: 0.58,
      evidence: `Ambiguïté multi-textes (${contained.map((t) => t.text).join(' | ')})`,
    };
  }
  // 4. Naming convention on layer
  const layerName = layer?.name ?? geom.layerId;
  if (/^(DASH_|ZONE_|AIR_|LAND_|BHS_)/i.test(layerName)) {
    const clean = layerName.replace(/^(DASH_|ZONE_|AIR_|LAND_|BHS_)/i, '').replace(/_/g, ' ');
    return {
      name: `${clean} (${geom.dwgHandle})`,
      code: `${clean.slice(0, 3).toUpperCase()}-${geom.dwgHandle.slice(-3)}`,
      source: 'NAMING_CONVENTION',
      confidence: 0.65,
      evidence: `Convention calque "${layerName}"`,
    };
  }
  // 5. Layer fallback
  if (layerName && layerName !== '0') {
    return {
      name: `Zone ${layerName} #${geom.dwgHandle}`,
      code: `Z-${geom.dwgHandle.slice(-4)}`,
      source: 'LAYER_NAME',
      confidence: 0.42,
      evidence: `Calque "${layerName}" sans texte associé`,
    };
  }
  // 6. Fallback requiring manual identification
  return {
    name: `Zone sans nom #${geom.dwgHandle}`,
    code: `UNC-${geom.dwgHandle.slice(-4)}`,
    source: 'MANUAL',
    confidence: 0.15,
    evidence: 'Aucun texte, attribut ni convention de calque',
  };
}

export function suggestCategoryId(name: string, layerName: string, rules: ClassificationRule[]): string {
  const active = [...rules].filter((r) => r.enabled).sort((a, b) => a.priority - b.priority);
  for (const r of active) {
    const p = r.pattern;
    if (r.matchType === 'layerPrefix' && layerName.toUpperCase().startsWith(p.toUpperCase())) return r.targetCategoryId;
    if (r.matchType === 'layerExact' && layerName.toUpperCase() === p.toUpperCase()) return r.targetCategoryId;
    if (r.matchType === 'containedText' && name.toLowerCase().includes(p.toLowerCase())) return r.targetCategoryId;
    if (r.matchType === 'codeRegex') {
      try {
        if (new RegExp(p, 'i').test(name) || new RegExp(p, 'i').test(layerName)) return r.targetCategoryId;
      } catch {
        // ignore invalid user regex
      }
    }
  }
  const combined = `${name} ${layerName}`;
  for (const kw of KEYWORD_CATEGORY_MAP) {
    if (kw.pattern.test(combined)) return kw.categoryId;
  }
  return 'cat-unclassified';
}

export function convertGeometriesToZones(
  geometries: EntityGeometry[],
  layers: Layer[],
  texts: DxfTextItem[],
  rules: ClassificationRule[],
  categories: Category[],
  existingZoneGeomIds: Set<string>,
  minAreaM2 = 0.5
): Zone[] {
  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const zones: Zone[] = [];

  for (const g of geometries) {
    if (!g.isClosed || g.areaMeters2 < minAreaM2 || existingZoneGeomIds.has(g.id)) continue;
    const layer = layerMap.get(g.layerId);
    let ident = identifyGeometryAsZone(g, layer, texts);
    // Légende du plan (option d'import activée) : la correspondance couleur/
    // calque/motif prime sur l'identification générique — nom, code et
    // catégorie viennent de la légende lue dans le fichier.
    const legendCode = g.attributes?.LEGEND_CODE?.trim();
    const legendLabel = g.attributes?.LEGEND_LABEL?.trim();
    const rawLegendColor = g.attributes?.LEGEND_COLOR?.trim();
    const legendColor = rawLegendColor && /^#[0-9A-Fa-f]{6}$/.test(rawLegendColor) ? rawLegendColor : undefined;
    if (legendCode || legendLabel) {
      const hasContainedText = ident.source === 'CONTAINED_TEXT';
      const baseName = ident.name.trim();
      const preservedName = hasContainedText && legendLabel
        ? (baseName.toLowerCase().includes(legendLabel.toLowerCase()) ? baseName : `${legendLabel} — ${baseName}`)
        : (legendLabel || ident.name);
      ident = {
        ...ident,
        name: preservedName,
        code: legendCode ? `${legendCode}-${String(zones.length + 1).padStart(3, '0')}` : ident.code,
        source: hasContainedText ? ident.source : 'NAMING_CONVENTION',
        confidence: Math.max(ident.confidence, hasContainedText ? 0.9 : 0.85),
        evidence: `Légende du plan${legendCode ? ` ${legendCode}` : ''}${legendLabel ? ` — ${legendLabel}` : ''} · ${ident.evidence}`,
      };
    }
    const catId = suggestCategoryId(
      legendLabel ? `${legendLabel} ${ident.name}` : ident.name,
      layer?.name ?? '',
      rules,
    );
    const cat = catMap.get(catId);
    zones.push({
      id: `zone-${makeDeterministicUuid(g.id).slice(0, 12)}`,
      code: ident.code,
      name: ident.name,
      levelId: g.levelId,
      geometryRefs: [g.id],
      categoryId: catId,
      lotId: 'lot-unassigned',
      areaMeters2: g.areaMeters2,
      perimeterMeters: g.perimeterMeters,
      theoreticalCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false, assumptions: ['Non renseigné — ne jamais déduire automatiquement une capacité réglementaire de la surface seule.'] },
      targetCapacity: { value: null, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false },
      ...(legendColor ? { colorOverride: legendColor } : {}),
      accessRestriction: cat?.defaultAccessLevel ?? 'PUBLIC',
      adjacentZoneIds: [],
      connectedZoneIds: [],
      observations: '',
      identificationSource: ident.source,
      identificationConfidence: ident.confidence,
      identificationEvidence: ident.evidence,
      verifiedByUser: false,
      syncState: 'SYNCED',
      updatedAt: new Date().toISOString(),
    });
  }
  return zones;
}

/**
 * Detects same-level adjacencies on EXACT outlines (TopoTwin): two zones are
 * neighbours when they share a coincident boundary portion (≥ 5 cm) or when
 * their real outlines are within `toleranceM` — never on bounding boxes.
 * Candidates still come from a SpatialIndex (never O(n²) on large plans).
 */
export function computeZoneAdjacencies(zones: Zone[], geometries: EntityGeometry[], toleranceM = 1.2): Record<string, string[]> {
  const geomById = new Map(geometries.map((g) => [g.id, g]));
  const result: Record<string, string[]> = {};
  const order = new Map(zones.map((z, i) => [z.id, i]));

  interface Entry { id: string; levelId: string; rings: ReturnType<typeof buildZoneRings>; bbox: ReturnType<typeof ringsBBox> }
  const byLevel = new Map<string, Entry[]>();
  for (const z of zones) {
    result[z.id] = [];
    const rings = buildZoneRings(z, geomById);
    if (rings.length === 0) continue;
    const entry: Entry = { id: z.id, levelId: z.levelId, rings, bbox: ringsBBox(rings) };
    const list = byLevel.get(z.levelId) ?? [];
    list.push(entry);
    byLevel.set(z.levelId, list);
  }

  const tolerance = Number.isFinite(toleranceM) && toleranceM >= 0 ? toleranceM : 0;
  for (const [, items] of byLevel) {
    const idx = new SpatialIndex(25);
    idx.build(items.map((e) => ({ id: e.id, bbox: e.bbox })));
    const entryById = new Map(items.map((e) => [e.id, e]));
    const seen = new Set<string>();
    for (const a of items) {
      const near = idx.queryBBox(a.bbox, tolerance);
      for (const cand of near) {
        if (cand.id === a.id) continue;
        const pairKey = [a.id, cand.id].sort().join('|');
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const b = entryById.get(cand.id);
        if (!b) continue;
        const shared = ringsSharedBoundary(a.rings, b.rings);
        const adjacent = shared.lengthM >= 0.05 || ringsMinDistanceM(a.rings, b.rings) <= tolerance;
        if (adjacent) {
          result[a.id].push(b.id);
          result[b.id].push(a.id);
        }
      }
    }
  }
  for (const id of Object.keys(result)) {
    result[id].sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0));
  }
  return result;
}

/** Logical merge: combines two or more zones referencing the underlying EntityGeometries WITHOUT mutating DWG. */
export function logicalMergeZones(zonesToMerge: Zone[], newName: string, newCode: string): Zone | null {
  if (zonesToMerge.length < 2) return null;
  const first = zonesToMerge[0];
  const mergedRefs = Array.from(new Set(zonesToMerge.flatMap((z) => z.geometryRefs)));
  const totalArea = zonesToMerge.reduce((s, z) => s + z.areaMeters2, 0);
  const totalPerim = zonesToMerge.reduce((s, z) => s + z.perimeterMeters, 0);
  return {
    ...first,
    id: `zone-merge-${Date.now().toString(36)}`,
    code: newCode || `${first.code}+`,
    name: newName || `${first.name} (fusion logique)`,
    geometryRefs: mergedRefs,
    areaMeters2: Number(totalArea.toFixed(3)),
    perimeterMeters: Number(totalPerim.toFixed(3)),
    isLogicalMerge: true,
    parentZoneIds: zonesToMerge.map((z) => z.id),
    observations: `Fusion logique de ${zonesToMerge.map((z) => z.code).join(', ')} (DWG non modifié).`,
    identificationSource: 'MANUAL',
    identificationConfidence: 1,
    verifiedByUser: true,
    syncState: 'APP_ONLY',
    updatedAt: new Date().toISOString(),
  };
}

/** Logical split: splits a zone into two logical entries sharing or partitioning geometryRefs (DWG untouched!). */
export function logicalSplitZone(zone: Zone, ratioA = 0.5): [Zone, Zone] {
  const r = Math.max(0.1, Math.min(0.9, ratioA));
  const now = new Date().toISOString();
  const baseA = zone.geometryRefs.length > 1 ? zone.geometryRefs.slice(0, Math.ceil(zone.geometryRefs.length / 2)) : zone.geometryRefs;
  const baseB = zone.geometryRefs.length > 1 ? zone.geometryRefs.slice(Math.ceil(zone.geometryRefs.length / 2)) : zone.geometryRefs;
  return [
    {
      ...zone,
      id: `${zone.id}-A-${Date.now().toString(36)}`,
      code: `${zone.code}-A`,
      name: `${zone.name} — Partie A`,
      geometryRefs: baseA,
      areaMeters2: Number((zone.areaMeters2 * r).toFixed(3)),
      isLogicalSplit: true,
      parentZoneIds: [zone.id],
      syncState: 'APP_ONLY',
      observations: `Séparation logique (part A ${(r * 100).toFixed(0)}%, DWG non modifié).`,
      updatedAt: now,
    },
    {
      ...zone,
      id: `${zone.id}-B-${Date.now().toString(36)}`,
      code: `${zone.code}-B`,
      name: `${zone.name} — Partie B`,
      geometryRefs: baseB,
      areaMeters2: Number((zone.areaMeters2 * (1 - r)).toFixed(3)),
      isLogicalSplit: true,
      parentZoneIds: [zone.id],
      syncState: 'APP_ONLY',
      observations: `Séparation logique (part B ${((1 - r) * 100).toFixed(0)}%, DWG non modifié).`,
      updatedAt: now,
    },
  ];
}
