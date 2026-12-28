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
import type { AirportProject, Point2D, RawGeometry, Zone } from '../schema/types';
import { makeDeterministicUuid } from './geometryEngine';
import { geometryUnitToMeters } from './topoTwinEngine';

export type SyncAction = 'create' | 'update' | 'retire' | 'skip';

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
}

export interface SyncPlanItem {
  zoneId?: string;
  uuid: string;
  zoneCode: string;
  action: SyncAction;
  /** Calque cible (create/update) ; calque actuel (retire) quand connu. */
  layer: string;
  /** Polyligne à publier en WCS mètres (create/update uniquement). */
  points?: Point2D[];
  /** Hash de contenu désiré (create/update). */
  hash?: string;
  /** Handle AutoCAD existant (update/retire). */
  existingHandle?: string;
  reasonFr: string;
  reasonEn: string;
}

export interface SyncPlan {
  items: SyncPlanItem[];
  counts: Record<SyncAction, number>;
}

export interface SyncOpsOptions {
  /** Calque cible par zone. Défaut : `KJL_ZONE_<CODE>`. */
  layerForZone?: (zone: Zone) => string;
}

/** UUID déterministe d'une zone pour la XDATA SyncOps (stable entre sessions). */
export function zoneSyncUuid(zoneId: string): string {
  return makeDeterministicUuid(`syncops-v1:${zoneId}`);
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
 * Calcule le plan de publication : pour chaque zone du projet, create /
 * update / skip selon le scan ; pour chaque entité publiée orpheline
 * (UUID inconnu des zones actuelles), retire.
 */
export function computeSyncPlan(
  project: AirportProject,
  scanned: ScannedSyncEntity[],
  options: SyncOpsOptions = {},
): SyncPlan {
  const layerForZone = options.layerForZone ?? defaultSyncLayerForZone;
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
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'skip',
        layer,
        existingHandle: existing?.handle,
        reasonFr: 'Aucune géométrie exploitable (contour) pour cette zone — rien à publier.',
        reasonEn: 'No usable outline geometry for this zone — nothing to publish.',
      });
      continue;
    }

    const hash = zoneSyncHash(zone.code, layer, ring);
    if (!existing) {
      items.push({
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'create',
        layer,
        points: ring,
        hash,
        reasonFr: 'Zone absente du DWG : création de la polyligne publiée.',
        reasonEn: 'Zone missing from the DWG: the published polyline will be created.',
      });
    } else if (existing.hash === hash && existing.layer === layer) {
      items.push({
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'skip',
        layer,
        existingHandle: existing.handle,
        reasonFr: 'Déjà publiée à l’identique (hash et calque concordent).',
        reasonEn: 'Already published identically (hash and layer match).',
      });
    } else {
      items.push({
        zoneId: zone.id,
        uuid,
        zoneCode: zone.code,
        action: 'update',
        layer,
        points: ring,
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

  for (const ent of scanned) {
    if (!ent.uuid || knownUuids.has(ent.uuid)) continue;
    items.push({
      uuid: ent.uuid,
      zoneCode: ent.zoneCode || '(inconnu)',
      action: 'retire',
      layer: ent.layer,
      existingHandle: ent.handle,
      reasonFr: 'Entité publiée sans zone correspondante dans le projet actuel : retrait proposé.',
      reasonEn: 'Published entity with no matching zone in the current project: removal proposed.',
    });
  }

  const counts: Record<SyncAction, number> = { create: 0, update: 0, retire: 0, skip: 0 };
  for (const item of items) counts[item.action] += 1;
  return { items, counts };
}

/** Opérations applicables du plan (create/update/retire), au format Bridge. */
export function syncPlanOperations(plan: SyncPlan): Array<Record<string, unknown>> {
  return plan.items
    .filter((item) => item.action !== 'skip')
    .map((item) => ({
      action: item.action,
      uuid: item.uuid,
      zoneCode: item.zoneCode,
      layer: item.layer,
      hash: item.hash ?? '',
      handle: item.existingHandle ?? '',
      closed: true,
      points: (item.points ?? []).map((p) => ({ x: p.x, y: p.y })),
    }));
}
