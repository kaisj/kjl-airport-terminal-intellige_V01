/**
 * Graphe PMR / évacuation au niveau zones.
 *
 * Nœuds : les zones du projet (+ un pseudo-nœud « extérieur » par niveau,
 * `EXT:<levelId>`, atteint par les ouvertures dont zoneBId = null).
 * Arêtes : les ouvertures **enregistrées** (jamais les candidates détectées —
 * un parcours d'évacuation ne se base que sur du déclaratif validé), plus
 * les liaisons verticales piétonnes des segments de circulation (les nœuds
 * ELEVATOR/RAMP sont franchissables PMR ; STAIRCASE/ESCALATOR ne le sont pas).
 *
 * Règles PMR (personnes à mobilité réduite), par défaut :
 * - le franchissement doit être piéton (ni VEHICLE_GATE ni BAGGAGE_PASS) ;
 * - l'ouverture ne doit pas être CLOSED (la direction est respectée :
 *   A_TO_B n'autorise que A→B) ;
 * - la largeur libre doit être **connue et ≥ 0,90 m** (seuil paramétrable).
 *   Une largeur inconnue n'est jamais inventée : l'arête est piétonne mais
 *   non conforme PMR (« à vérifier », remontée dans l'analyse).
 * Les liaisons verticales ELEVATOR/RAMP sont tenues pour franchissables PMR
 * (infrastructure pas-à-pas déclarée) quelle que soit leur largeur déclarée.
 *
 * L'analyse est un diagnostic : elle ne crée ni ne modifie aucune ouverture.
 */
import type { AirportProject, CirculationNode, Opening, Zone } from '../schema/types';

/** Identifiant du pseudo-nœud extérieur dans les chemins (par niveau en interne). */
export const PMR_EXTERIOR = 'EXT';

export const PMR_DEFAULT_MIN_WIDTH_M = 0.9;

export interface PmrGraphOptions {
  /** Largeur libre minimale (m) pour qu'un passage soit conforme PMR. Défaut 0,90. */
  minWidthM?: number;
  /** Zones temporairement fermées pour simuler une déviation PMR (travaux, incident). */
  blockedZoneIds?: string[];
  /** Ouvertures temporairement fermées pour simuler une déviation PMR. */
  blockedOpeningIds?: string[];
}

interface PmrEdge {
  from: string;
  to: string;
  openingId?: string;
  /** Largeur connue le long de l'arête (null = inconnue, ou liaison verticale déclarée step-free). */
  widthM: number | null;
  viaVertical?: CirculationNode['type'];
}

export interface PmrAnalysis {
  minWidthM: number;
  entryZoneIds: string[];
  /** Zones atteignables depuis une entrée publique par des franchissements PMR (dirigé). */
  pmrReachableZoneIds: Set<string>;
  /** Zones pouvant rejoindre l'extérieur par des franchissements PMR (dirigé). */
  pmrEgressZoneIds: Set<string>;
  /** Zones pouvant rejoindre l'extérieur par n'importe quel franchissement piéton. */
  pedestrianEgressZoneIds: Set<string>;
  /** Zones non atteignables en PMR depuis les entrées (hors entrées elles-mêmes). */
  unreachableZones: Zone[];
  /** Zones sans issue PMR vers l'extérieur. */
  noPmrEgressZones: Zone[];
  /** Zones sans aucun issue piétonne vers l'extérieur. */
  noPedestrianEgressZones: Zone[];
  /** Zones sans aucune ouverture enregistrée incidente. */
  isolatedZones: Zone[];
  /** Ouvertures piétonnes dont la largeur connue est < seuil PMR. */
  narrowPmrOpenings: Opening[];
  /** Ouvertures piétonnes franchissables dont la largeur est inconnue (PMR non vérifiable). */
  unknownWidthOpenings: Opening[];
  pmrEdgeCount: number;
  pedestrianEdgeCount: number;
  /** Composantes connexes du graphe PMR (vue non dirigée, zones uniquement). */
  components: string[][];
}

const extNode = (levelId: string) => `EXT:${levelId}`;
const isExtNode = (id: string) => id.startsWith('EXT:');

function isPedestrianOpening(op: Opening): boolean {
  if (op.kind === 'VEHICLE_GATE' || op.kind === 'BAGGAGE_PASS') return false;
  if (op.state === 'CLOSED') return false;
  return true;
}

function openingDirectedEdges(op: Opening, widthM: number | null): PmrEdge[] {
  const a = op.zoneAId;
  const b = op.zoneBId ?? extNode(op.levelId);
  const edges: PmrEdge[] = [];
  if (op.direction === 'BIDIRECTIONAL' || op.direction === 'A_TO_B') {
    edges.push({ from: a, to: b, openingId: op.id, widthM });
  }
  if (op.direction === 'BIDIRECTIONAL' || op.direction === 'B_TO_A') {
    edges.push({ from: b, to: a, openingId: op.id, widthM });
  }
  return edges;
}

interface BuiltGraph {
  pmrEdges: PmrEdge[];
  pedestrianEdges: PmrEdge[];
  entryZoneIds: string[];
  hasExteriorOpening: boolean;
}

function buildGraph(
  project: AirportProject,
  minWidthM: number,
  blockedZones: Set<string>,
  blockedOpenings: Set<string>,
): BuiltGraph {
  const pmrEdges: PmrEdge[] = [];
  const pedestrianEdges: PmrEdge[] = [];
  const zoneById = new Map(project.zones.map((z) => [z.id, z]));
  const nodeById = new Map(project.nodes.map((n) => [n.id, n]));
  let hasExteriorOpening = false;

  for (const op of project.openings ?? []) {
    if (blockedOpenings.has(op.id)) continue;
    if (!zoneById.has(op.zoneAId) || blockedZones.has(op.zoneAId)) continue;
    if (op.zoneBId !== null && (!zoneById.has(op.zoneBId) || blockedZones.has(op.zoneBId))) continue;
    if (!isPedestrianOpening(op)) continue;
    if (op.zoneBId === null) hasExteriorOpening = true;
    const width = op.widthMeters?.value ?? null;
    const edges = openingDirectedEdges(op, width);
    pedestrianEdges.push(...edges);
    if (width !== null && width >= minWidthM) pmrEdges.push(...edges);
  }

  // Liaisons verticales piétonnes (ascenseur/rampe = PMR ; escalier/escalator non).
  for (const seg of project.segments) {
    if (!seg.isVerticalTransition || !seg.active) continue;
    if (!seg.allowedModes.includes('PEDESTRIAN')) continue;
    const n1 = nodeById.get(seg.fromNodeId);
    const n2 = nodeById.get(seg.toNodeId);
    if (!n1?.zoneId || !n2?.zoneId || n1.zoneId === n2.zoneId) continue;
    if (blockedZones.has(n1.zoneId) || blockedZones.has(n2.zoneId)) continue;
    if (!zoneById.has(n1.zoneId) || !zoneById.has(n2.zoneId)) continue;
    const width = seg.widthMeters?.value ?? null;
    const stepFree = n1.type === 'ELEVATOR' || n1.type === 'RAMP' || n2.type === 'ELEVATOR' || n2.type === 'RAMP';
    // SegmentDirection : 'BIDIRECTIONAL' | 'ONE_WAY' (ONE_WAY suit from→to).
    const edges: PmrEdge[] = [];
    if (seg.direction === 'BIDIRECTIONAL' || seg.direction === 'ONE_WAY') {
      edges.push({ from: n1.zoneId, to: n2.zoneId, widthM: width, viaVertical: n1.type });
    }
    if (seg.direction === 'BIDIRECTIONAL') {
      edges.push({ from: n2.zoneId, to: n1.zoneId, widthM: width, viaVertical: n2.type });
    }
    pedestrianEdges.push(...edges);
    if (stepFree) pmrEdges.push(...edges);
  }

  // Entrées publiques : zones PUBLIC reliées à l'extérieur par une ouverture
  // piétonne, ou contenant un nœud ENTRANCE.
  const entryZoneIds = new Set<string>();
  for (const op of project.openings ?? []) {
    if (blockedOpenings.has(op.id)) continue;
    if (op.zoneBId !== null || !isPedestrianOpening(op)) continue;
    if (blockedZones.has(op.zoneAId)) continue;
    const zone = zoneById.get(op.zoneAId);
    if (zone?.accessRestriction === 'PUBLIC') entryZoneIds.add(zone.id);
  }
  for (const node of project.nodes) {
    if (node.type === 'ENTRANCE' && node.zoneId && !blockedZones.has(node.zoneId) && zoneById.has(node.zoneId)) {
      entryZoneIds.add(node.zoneId);
    }
  }

  return { pmrEdges, pedestrianEdges, entryZoneIds: [...entryZoneIds], hasExteriorOpening };
}

function adjacency(edges: PmrEdge[]): Map<string, PmrEdge[]> {
  const map = new Map<string, PmrEdge[]>();
  for (const e of edges) {
    const list = map.get(e.from) ?? [];
    list.push(e);
    map.set(e.from, list);
  }
  return map;
}

function reverseAdjacency(edges: PmrEdge[]): Map<string, PmrEdge[]> {
  // Arêtes réellement retournées (from/to échangés) pour que la BFS standard
  // (qui suit e.to) explore les prédécesseurs : partir des nœuds EXT sur ce
  // graphe inversé trouve toutes les zones pouvant rejoindre l'extérieur.
  const map = new Map<string, PmrEdge[]>();
  for (const e of edges) {
    const swapped: PmrEdge = { ...e, from: e.to, to: e.from };
    const list = map.get(swapped.from) ?? [];
    list.push(swapped);
    map.set(swapped.from, list);
  }
  return map;
}

/** BFS dirigé ; `isTarget` teste les nœuds atteignables. */
function reachableFrom(starts: Iterable<string>, adj: Map<string, PmrEdge[]>, isTarget: (id: string) => boolean): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const s of starts) {
    if (!seen.has(s)) {
      seen.add(s);
      queue.push(s);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (isTarget(current)) continue;
    for (const e of adj.get(current) ?? []) {
      if (!seen.has(e.to)) {
        seen.add(e.to);
        queue.push(e.to);
      }
    }
  }
  return seen;
}

export function analyzePmrGraph(project: AirportProject, options: PmrGraphOptions = {}): PmrAnalysis {
  const minWidthM = options.minWidthM ?? PMR_DEFAULT_MIN_WIDTH_M;
  const blockedZones = new Set(options.blockedZoneIds ?? []);
  const blockedOpenings = new Set(options.blockedOpeningIds ?? []);
  const graph = buildGraph(project, minWidthM, blockedZones, blockedOpenings);
  const zones = project.zones;
  const zoneIds = new Set(zones.map((z) => z.id));

  const pmrAdj = adjacency(graph.pmrEdges);
  const pmrRev = reverseAdjacency(graph.pmrEdges);
  const pedRev = reverseAdjacency(graph.pedestrianEdges);

  const reachable = reachableFrom(graph.entryZoneIds, pmrAdj, () => false);
  // Nœuds extérieurs réellement présents dans les arêtes (par niveau), plutôt
  // que reconstruits depuis les zones : l'identifiant d'une ouverture EXT
  // vient de op.levelId, celui d'une zone de zone.levelId — les deux peuvent
  // diverger sur un modèle importé/partiel, les arêtes font foi.
  const extNodes = [...new Set([
    ...graph.pmrEdges.flatMap((e) => [e.from, e.to]),
    ...graph.pedestrianEdges.flatMap((e) => [e.from, e.to]),
  ].filter(isExtNode))];
  const pmrEgress = reachableFrom(extNodes, pmrRev, () => false);
  const pedEgress = reachableFrom(extNodes, pedRev, () => false);

  const openings = project.openings ?? [];
  const incidentZoneIds = new Set<string>();
  for (const op of openings) {
    incidentZoneIds.add(op.zoneAId);
    if (op.zoneBId) incidentZoneIds.add(op.zoneBId);
  }

  const narrowPmrOpenings = openings.filter(
    (op) => isPedestrianOpening(op) && op.widthMeters?.value != null && (op.widthMeters.value as number) < minWidthM,
  );
  const unknownWidthOpenings = openings.filter(
    (op) => isPedestrianOpening(op) && (op.widthMeters?.value ?? null) === null,
  );

  // Composantes connexes PMR (non dirigé, zones uniquement).
  const undirected = new Map<string, Set<string>>();
  for (const e of graph.pmrEdges) {
    if (isExtNode(e.from) || isExtNode(e.to)) continue;
    if (!zoneIds.has(e.from) || !zoneIds.has(e.to)) continue;
    const a = undirected.get(e.from) ?? new Set<string>();
    a.add(e.to);
    undirected.set(e.from, a);
    const b = undirected.get(e.to) ?? new Set<string>();
    b.add(e.from);
    undirected.set(e.to, b);
  }
  const components: string[][] = [];
  const visited = new Set<string>();
  for (const zone of zones) {
    if (visited.has(zone.id)) continue;
    const component: string[] = [];
    const stack = [zone.id];
    visited.add(zone.id);
    while (stack.length > 0) {
      const current = stack.pop() as string;
      component.push(current);
      for (const next of undirected.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
      }
    }
    components.push(component.sort());
  }

  return {
    minWidthM,
    entryZoneIds: graph.entryZoneIds,
    pmrReachableZoneIds: new Set([...reachable].filter((id) => zoneIds.has(id))),
    pmrEgressZoneIds: new Set([...pmrEgress].filter((id) => zoneIds.has(id))),
    pedestrianEgressZoneIds: new Set([...pedEgress].filter((id) => zoneIds.has(id))),
    unreachableZones: zones.filter((z) => !reachable.has(z.id)),
    noPmrEgressZones: zones.filter((z) => !pmrEgress.has(z.id)),
    noPedestrianEgressZones: zones.filter((z) => !pedEgress.has(z.id)),
    isolatedZones: zones.filter((z) => !incidentZoneIds.has(z.id)),
    narrowPmrOpenings,
    unknownWidthOpenings,
    pmrEdgeCount: graph.pmrEdges.length,
    pedestrianEdgeCount: graph.pedestrianEdges.length,
    components,
  };
}

export interface PmrPathResult {
  /** Séquence de zones (PMR_EXTERIOR = 'EXT' en bout de chaîne si destination extérieure). */
  zonePath: string[];
  openingIds: string[];
  /** Plus petite largeur connue le long du parcours (null si une liaison déclarée step-free sans largeur). */
  bottleneckWidthM: number | null;
  hops: number;
}

/**
 * Plus court chemin conforme PMR (BFS dirigé, nombre de franchissements
 * minimal) entre deux zones — ou vers l'extérieur (`toZoneId = PMR_EXTERIOR`).
 * Retourne null si aucun parcours conforme n'existe.
 */
export function findPmrPath(
  project: AirportProject,
  fromZoneId: string,
  toZoneId: string,
  options: PmrGraphOptions = {},
): PmrPathResult | null {
  const minWidthM = options.minWidthM ?? PMR_DEFAULT_MIN_WIDTH_M;
  const blockedZones = new Set(options.blockedZoneIds ?? []);
  const blockedOpenings = new Set(options.blockedOpeningIds ?? []);
  if (blockedZones.has(fromZoneId) || (toZoneId !== PMR_EXTERIOR && blockedZones.has(toZoneId))) {
    return null;
  }
  const graph = buildGraph(project, minWidthM, blockedZones, blockedOpenings);
  const adj = adjacency(graph.pmrEdges);
  const isTarget = (id: string) => (toZoneId === PMR_EXTERIOR ? isExtNode(id) : id === toZoneId);
  if (isTarget(fromZoneId)) {
    return { zonePath: [fromZoneId === PMR_EXTERIOR ? PMR_EXTERIOR : fromZoneId], openingIds: [], bottleneckWidthM: null, hops: 0 };
  }
  const previous = new Map<string, { via: PmrEdge; from: string }>();
  const seen = new Set<string>([fromZoneId]);
  const queue = [fromZoneId];
  let found: string | null = null;
  while (queue.length > 0 && found === null) {
    const current = queue.shift() as string;
    for (const edge of adj.get(current) ?? []) {
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      previous.set(edge.to, { via: edge, from: current });
      if (isTarget(edge.to)) {
        found = edge.to;
        break;
      }
      queue.push(edge.to);
    }
  }
  if (found === null) return null;

  const zonePath: string[] = [];
  const openingIds: string[] = [];
  let bottleneck: number | null = null;
  let cursor: string | null = found;
  while (cursor !== null && cursor !== fromZoneId) {
    zonePath.unshift(isExtNode(cursor) ? PMR_EXTERIOR : cursor);
    const step = previous.get(cursor);
    if (!step) break;
    if (step.via.openingId) openingIds.unshift(step.via.openingId);
    if (step.via.widthM !== null) {
      bottleneck = bottleneck === null ? step.via.widthM : Math.min(bottleneck, step.via.widthM);
    }
    cursor = step.from;
  }
  zonePath.unshift(fromZoneId);
  return { zonePath, openingIds, bottleneckWidthM: bottleneck, hops: openingIds.length };
}
