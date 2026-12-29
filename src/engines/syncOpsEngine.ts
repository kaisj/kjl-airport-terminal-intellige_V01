/**
 * SyncOps — plan de publication gouverné des zones vers AutoCAD.
 *
 * Principe (diff avant écriture, jamais d'écriture aveugle) :
 *  1. Le Bridge C# scanne le DWG actif et ne remonte que les entités portant
 *     notre XDATA (`KJL_ATI_SYNC`) : UUID déterministe de la zone, code de
 *     zone, hash de contenu (géométrie + calque cible) et handle persistant.
 *  2. Ce moteur compare ce scan à l'état désiré du projet (zones + anneau
 *     extérieur en mètres) et produit un **plan** : create / update / retire /
 *     skip par zone, avec la géométrie à publier le cas échéant.
 *  3. L'utilisateur relit le plan, confirme, puis le service envoie les
 *     opérations au Bridge (une transaction AutoCAD, tout ou rien) qui
 *     renvoie un **journal** permettant le rollback explicite.
 *
 * Limites assumées du MVP : seul l'anneau extérieur est publié (les trous
 * sont ignorés), les arcs (bulge) sont aplatis en segments, et les zones
 * sans géométrie exploitable sont signalées `skip` — jamais inventées.
 */
import type { AirportProject, Opening, Point2D, RawGeometry, Zone } from '../schema/types';
import { makeDeterministicUuid } from './geometryEngine';
import { geometryUnitToMeters } from './topoTwinEngine';

export type SyncAction = 'create' | 'update' | 'retire' | 'skip';
export type SyncEntityKind = 'ZONE' | 'OPENING';

/** Entité déjà publiée en AutoCAD, telle que remontée par le scan Bridge. */
export interface ScannedSyncEntity {
  handle: string;
  layer: string;
  type: string;
  uuid: string;
  zoneCode: string;
  hash: string;
  closed: boolean;
  vertexCount: number;
  colorIndex: number;
  entityKind?: SyncEntityKind;
}

export interface SyncPlanItem {
  entityKind?: SyncEntityKind;
  zoneId?: string;
  openingId?: string;
  uuid: string;
  zoneCode: string;
  action: SyncAction;
  /** Calque cible (create/update) ; calque actuel (retire) quand connu. */
  layer: string;
  /** Polyligne à publier en WCS mètres (create/update uniquement). */
  points?: Point2D[];
  closed?: boolean;
  /** Hash de contenu désiré (create/update). */
  hash?: string;
  /** Handle AutoCAD existant (update/retire). */
  existingHandle?: string;
  /** Métadonnées ouverture (entityKind === 'OPENING'). */
  openingMeta?: {
    kind: Opening['kind'];
    zoneAId: string;
    zoneBId: string | null;
    widthM: number | null;
    direction: Opening['direction'];
    state: Opening['state'];
  };
  reasonFr: string;
  reasonEn: string;
}

export interface SyncPlan {
  items: SyncPlanItem[];
  counts: Record<SyncAction, number>;
  byKind?: {
    ZONE: Record<SyncAction, number>;
    OPENING: Record<SyncAction, number>;
  };
}

export interface SyncOpsOptions {
  /** Calque cible par zone. Défaut : `KJL_ZONE_<CODE>`. */
  layerForZone?: (zone: Zone) => string;
  /** Inclure aussi les ouvertures enregistrées (portes/sas/contrôles). Défaut : true. */
  includeOpenings?: boolean;
  /** Calque cible par ouverture. Défaut : `KJL_OPENING_<KIND>`. */
  layerForOpening?: (opening: Opening) => string;
}

/** UUID déterministe d'une zone pour la XDATA SyncOps (stable entre sessions). */
export function zoneSyncUuid(zoneId: string): string {
  return makeDeterministicUuid(`syncops-v1:${zoneId}`);
}

/** UUID déterministe d'une ouverture pour la XDATA SyncOps (stable entre sessions). */
export function openingSyncUuid(openingId: string): string {
  return makeDeterministicUuid(`syncops-v1:opening:${openingId}`);
}

/** Calque cible par défaut d'une zone : `KJL_ZONE_<CODE assaini>`. */
export function defaultSyncLayerForZone(zone: Zone): string {
  const clean = (zone.code || zone.id)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return `KJL_ZONE_${clean || zone.id.slice(0, 8).toUpperCase()}`;
}

/** Calque cible par défaut d'une ouverture : `KJL_OPENING_<TYPE>`. */
export function defaultSyncLayerForOpening(opening: Opening): string {
  return `KJL_OPENING_${opening.kind}`;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Hash de contenu d'une zone publiée : code + calque + sommets (cm, mètres). */
export function zoneSyncHash(zoneCode: string, layer: string, ringMeters: Point2D[]): string {
  const coords = ringMeters
    .map((p) => `${(Math.round(p.x * 100) / 100).toFixed(2)},${(Math.round(p.y * 100) / 100).toFixed(2)}`)
    .join(';');
  return fnv1aHex(`${zoneCode}|${layer}|${coords}`);
}

/** Segment WCS représentant une ouverture (largeur libre ou 1,20 m par défaut graphique). */
export function openingSegmentMeters(opening: Opening): [Point2D, Point2D] {
  const angle = opening.angleRad ?? 0;
  const half = Math.max(0.3, (opening.widthMeters?.value ?? 1.2) / 2);
  const dx = Math.cos(angle) * half;
  const dy = Math.sin(angle) * half;
  return [
    { x: opening.position.x - dx, y: opening.position.y - dy },
    { x: opening.position.x + dx, y: opening.position.y + dy },
  ];
}

/** Hash de contenu d'une ouverture publiée (position, angle, largeur, type, état, direction). */
export function openingSyncHash(opening: Opening, layer: string): string {
  const w = opening.widthMeters?.value != null ? opening.widthMeters.value.toFixed(2) : 'null';
  const a = (opening.angleRad ?? 0).toFixed(3);
  const px = opening.position.x.toFixed(2);
  const py = opening.position.y.toFixed(2);
  return fnv1aHex(`OP|${opening.code}|${layer}|${opening.kind}|${opening.state}|${opening.direction}|${px},${py}|${a}|${w}`);
}

function signedAreaM2(vertices: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * Anneau extérieur d'une zone en mètres WCS (plus grand contour non-trou,
 * conversion d'unités inférée par géométrie). Null si aucune géométrie
 * exploitable (contours absents ou < 3 sommets distincts).
 */
export function zoneOuterRingMeters(project: AirportProject, zone: Zone): Point2D[] | null {
  const geomById = new Map(project.geometries.map((g) => [g.id, g]));
  let best: Point2D[] | null = null;
  let bestArea = 0;
  for (const refId of zone.geometryRefs) {
    const geom = geomById.get(refId);
    if (!geom) continue;
    const raw: RawGeometry = geom.rawGeometry;
    const factor = geometryUnitToMeters(geom);
    // Contours importés (anneaux non-trous) et polylignes fermées tracées
    // dans l'app (bulges aplatis : les sommets seuls sont publiés).
    const candidates: Point2D[][] = [];
    if (raw.kind === 'Contours') {
      for (const contour of raw.contours) {
        if (!contour.isHole) candidates.push(contour.vertices.map((v) => ({ x: v.x, y: v.y })));
      }
    } else if (raw.kind === 'Polyline' && raw.closed) {
      candidates.push(raw.vertices.map((v) => ({ x: v.x, y: v.y })));
    }
    for (const candidate of candidates) {
      const pts = candidate.map((v) => ({ x: v.x * factor, y: v.y * factor }));
      // Retirer un éventuel sommet de fermeture répété.
      if (pts.length >= 2) {
        const first = pts[0];
        const last = pts[pts.length - 1];
        if (Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.y - last.y) < 1e-9) pts.pop();
      }
      if (pts.length < 3) continue;
      const area = Math.abs(signedAreaM2(pts));
      if (area > bestArea) {
        bestArea = area;
        best = pts;
      }
    }
  }
  return best;
}

/**
 * Calcule le plan de publication : pour chaque zone du projet (et chaque
 * ouverture enregistrée quand `includeOpenings` vaut true), create / update /
 * skip selon le scan ; pour chaque entité publiée orpheline, retire.
 */
export function computeSyncPlan(
  project: AirportProject,
  scanned: ScannedSyncEntity[],
  options: SyncOpsOptions = {},
): SyncPlan {
  const layerForZone = options.layerForZone ?? defaultSyncLayerForZone;
  const layerForOpening = options.layerForOpening ?? defaultSyncLayerForOpening;
  const includeOpenings = options.includeOpenings ?? true;

  const byUuid = new Map<string, ScannedSyncEntity>();
  for (const ent of scanned) {
    if (ent.uuid && !byUuid.has(ent.uuid)) byUuid.set(ent.uuid, ent);
  }

  const items: SyncPlanItem[] = [];
  const knownUuids = new Set<string>();

  for (const zone of project.zones) {
    const uuid = zoneSyncUuid(zone.id);
    knownUuids.add(uuid);
    const layer = layerForZone(zone);
    const existing = byUuid.get(uuid);

    const ring = zoneOuterRingMeters(project, zone);
    if (!ring) {
      items.push({
        entityKind: 'ZONE',
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'skip',
        layer,
        closed: true,
        existingHandle: existing?.handle,
        reasonFr: 'Aucune géométrie exploitable (contour) pour cette zone — rien à publier.',
        reasonEn: 'No usable outline geometry for this zone — nothing to publish.',
      });
      continue;
    }

    const hash = zoneSyncHash(zone.code, layer, ring);
    if (!existing) {
      items.push({
        entityKind: 'ZONE',
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'create',
        layer,
        points: ring,
        closed: true,
        hash,
        reasonFr: 'Zone absente du DWG : création de la polyligne publiée.',
        reasonEn: 'Zone missing from the DWG: the published polyline will be created.',
      });
    } else if (existing.hash === hash && existing.layer === layer) {
      items.push({
        entityKind: 'ZONE',
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'skip',
        layer,
        closed: true,
        existingHandle: existing.handle,
        reasonFr: 'Déjà publiée à l’identique (hash et calque concordent).',
        reasonEn: 'Already published identically (hash and layer match).',
      });
    } else {
      items.push({
        entityKind: 'ZONE',
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'update',
        layer,
        points: ring,
        closed: true,
        hash,
        existingHandle: existing.handle,
        reasonFr: existing.hash !== hash
          ? 'Géométrie ou contenu modifiés depuis la publication (hash différent).'
          : 'Calque cible différent de celui publié.',
        reasonEn: existing.hash !== hash
          ? 'Geometry or content changed since publication (different hash).'
          : 'Target layer differs from the published one.',
      });
    }
  }

  if (includeOpenings) {
    for (const op of project.openings ?? []) {
      const uuid = openingSyncUuid(op.id);
      knownUuids.add(uuid);
      const layer = layerForOpening(op);
      const existing = byUuid.get(uuid);
      const [p1, p2] = openingSegmentMeters(op);
      const hash = openingSyncHash(op, layer);
      const openingMeta = {
        kind: op.kind,
        zoneAId: op.zoneAId,
        zoneBId: op.zoneBId,
        widthM: op.widthMeters?.value ?? null,
        direction: op.direction,
        state: op.state,
      };
      if (!existing) {
        items.push({
          entityKind: 'OPENING',
          openingId: op.id,
          uuid,
          zoneCode: op.code,
          action: 'create',
          layer,
          points: [p1, p2],
          closed: false,
          hash,
          openingMeta,
          reasonFr: `Ouverture (${op.kind}${op.widthMeters?.value != null ? `, ${op.widthMeters.value.toFixed(2)} m` : ''}) absente du DWG.`,
          reasonEn: `Opening (${op.kind}${op.widthMeters?.value != null ? `, ${op.widthMeters.value.toFixed(2)} m` : ''}) missing from DWG.`,
        });
      } else if (existing.hash === hash && existing.layer === layer) {
        items.push({
          entityKind: 'OPENING',
          openingId: op.id,
          uuid,
          zoneCode: op.code,
          action: 'skip',
          layer,
          closed: false,
          existingHandle: existing.handle,
          openingMeta,
          reasonFr: 'Ouverture déjà publiée à l’identique.',
          reasonEn: 'Opening already published identically.',
        });
      } else {
        items.push({
          entityKind: 'OPENING',
          openingId: op.id,
          uuid,
          zoneCode: op.code,
          action: 'update',
          layer,
          points: [p1, p2],
          closed: false,
          hash,
          existingHandle: existing.handle,
          openingMeta,
          reasonFr: existing.hash !== hash
            ? 'Position, largeur ou état d’ouverture modifié.'
            : 'Calque cible de l’ouverture différent.',
          reasonEn: existing.hash !== hash
            ? 'Opening position, width, or state changed.'
            : 'Opening target layer differs.',
        });
      }
    }
  }

  for (const ent of scanned) {
    if (!ent.uuid || knownUuids.has(ent.uuid)) continue;
    const isOpening = ent.entityKind === 'OPENING' || ent.layer.startsWith('KJL_OPENING_');
    if (!includeOpenings && isOpening) continue;
    items.push({
      entityKind: isOpening ? 'OPENING' : 'ZONE',
      uuid: ent.uuid,
      zoneCode: ent.zoneCode || '(inconnu)',
      action: 'retire',
      layer: ent.layer,
      closed: !isOpening,
      existingHandle: ent.handle,
      reasonFr: isOpening
        ? 'Ouverture publiée absente du projet actuel : retrait proposé.'
        : 'Entité publiée sans zone correspondante dans le projet actuel : retrait proposé.',
      reasonEn: isOpening
        ? 'Published opening missing from current project: removal proposed.'
        : 'Published entity with no matching zone in the current project: removal proposed.',
    });
  }

  const counts: Record<SyncAction, number> = { create: 0, update: 0, retire: 0, skip: 0 };
  const byKind = {
    ZONE: { create: 0, update: 0, retire: 0, skip: 0 } as Record<SyncAction, number>,
    OPENING: { create: 0, update: 0, retire: 0, skip: 0 } as Record<SyncAction, number>,
  };
  for (const item of items) {
    counts[item.action] += 1;
    const kind: SyncEntityKind = item.entityKind ?? 'ZONE';
    byKind[kind][item.action] += 1;
  }
  return { items, counts, byKind };
}

/** Opérations applicables du plan (create/update/retire), au format Bridge. */
export function syncPlanOperations(plan: SyncPlan): Array<Record<string, unknown>> {
  return plan.items
    .filter((item) => item.action !== 'skip')
    .map((item) => ({
      action: item.action,
      entityKind: item.entityKind ?? 'ZONE',
      uuid: item.uuid,
      zoneCode: item.zoneCode,
      layer: item.layer,
      hash: item.hash ?? '',
      handle: item.existingHandle ?? '',
      closed: item.closed ?? (item.entityKind !== 'OPENING'),
      points: (item.points ?? []).map((p) => ({ x: p.x, y: p.y })),
      ...(item.openingMeta ? { openingMeta: item.openingMeta } : {}),
    }));
}

/** Export CSV du plan SyncOps (UTF-8 BOM, séparateur ';'). */
export function exportSyncPlanCsv(plan: SyncPlan, lang: 'fr' | 'en' = 'fr'): string {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['Type', 'Action', 'Code', 'Calque', 'Handle', 'UUID', 'Largeur_m', 'Motif'].join(';');
  const rows = plan.items.map((it) =>
    [
      it.entityKind ?? 'ZONE',
      it.action,
      it.zoneCode,
      it.layer,
      it.existingHandle ?? '',
      it.uuid,
      it.openingMeta?.widthM != null ? it.openingMeta.widthM.toFixed(2) : '',
      lang === 'fr' ? it.reasonFr : it.reasonEn,
    ]
      .map(esc)
      .join(';')
  );
  return `\uFEFF${header}\n${rows.join('\n')}`;
}
