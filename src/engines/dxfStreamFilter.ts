/**
 * Filtrage DXF en streaming (par lignes) pour les DXF volumineux exportés
 * depuis DWG via le Bridge (un DWG de 40 Mo peut produire un DXF ASCII de
 * 300 Mo+). Le navigateur ne doit jamais recevoir ni parser un tel fichier
 * en entier : server.ts inspecte le DXF ligne par ligne (calques, nombre
 * d'entités, poids approché) puis ne renvoie que les entités des calques
 * choisis par l'utilisateur.
 *
 * Le parseur client (dxfParser) n'utilise que HEADER ($INSUNITS), TABLES
 * (LAYER) et ENTITIES : le filtre conserve HEADER + TABLES tels quels,
 * filtre ENTITIES par calque (code 8, défaut '0'), et abandonne les autres
 * sections (BLOCKS — les INSERT sont importés comme repères nommés côté
 * client, sans résolution des définitions — CLASSES, OBJECTS,
 * THUMBNAILIMAGE…). VERTEX/SEQEND des anciennes POLYLINE restent
 * rattachés à leur entité parente (conservés ou abandonnés avec elle).
 */

export interface DxfLayerStat {
  name: string;
  /** Entités de la section ENTITIES sur ce calque (SEQEND non comptés). */
  entities: number;
  /** Poids approximatif des entités du calque, en octets (lignes DXF). */
  approxBytes: number;
}

export interface DxfStreamInspection {
  /** Tous les calques vus (TABLES LAYER + ENTITIES), triés par nom. */
  layers: DxfLayerStat[];
  totalEntities: number;
}

interface DxfPair {
  code: number;
  value: string;
}

const KEPT_SECTIONS = new Set(['HEADER', 'TABLES', 'ENTITIES']);

/**
 * Transforme un flux de lignes DXF en flux de paires (code, valeur).
 * Une ligne de code non numérique (données binaires d'une section ignorée,
 * ex. THUMBNAILIMAGE) est émise comme paire code -1 puis resynchronisation.
 */
async function* pairStream(lines: AsyncIterable<string>): AsyncGenerator<DxfPair> {
  let pendingCode: number | null = null;
  for await (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
    if (pendingCode === null) {
      const trimmed = line.trim();
      if (/^-?\d+$/.test(trimmed)) {
        pendingCode = Number.parseInt(trimmed, 10);
      } else {
        yield { code: -1, value: line };
      }
    } else {
      yield { code: pendingCode, value: line };
      pendingCode = null;
    }
  }
}

function pairBytes(pair: DxfPair): number {
  return String(pair.code).length + pair.value.length + 2;
}

/**
 * Inspecte un DXF en streaming : entités et poids approché par calque
 * (section ENTITIES uniquement, comme le parseur client), plus les calques
 * déclarés en TABLES même sans entités.
 */
export async function inspectDxfStream(lines: AsyncIterable<string>): Promise<DxfStreamInspection> {
  const layers = new Map<string, DxfLayerStat>();
  const ensure = (name: string): DxfLayerStat => {
    let stat = layers.get(name);
    if (!stat) {
      stat = { name, entities: 0, approxBytes: 0 };
      layers.set(name, stat);
    }
    return stat;
  };

  let section = '';
  let expectingSectionName = false;
  let inTablesLayer = false;
  let current: { layer: string; bytes: number } | null = null;
  let totalEntities = 0;

  const flushCurrent = () => {
    if (!current) return;
    const stat = ensure(current.layer);
    stat.entities += 1;
    stat.approxBytes += current.bytes;
    totalEntities += 1;
    current = null;
  };

  for await (const pair of pairStream(lines)) {
    const value = pair.value.trim();
    if (expectingSectionName) {
      section = value.toUpperCase();
      expectingSectionName = false;
      continue;
    }
    if (pair.code === 0 && value === 'SECTION') {
      flushCurrent();
      expectingSectionName = true;
      continue;
    }
    if (pair.code === 0 && value === 'ENDSEC') {
      flushCurrent();
      section = '';
      inTablesLayer = false;
      continue;
    }

    if (section === 'TABLES' && pair.code === 0 && value === 'LAYER') {
      inTablesLayer = true;
      continue;
    }
    if (section === 'TABLES' && inTablesLayer && pair.code === 2) {
      ensure(value);
      inTablesLayer = false;
      continue;
    }

    if (section !== 'ENTITIES') continue;

    if (pair.code === 0) {
      if ((value === 'SEQEND' || value === 'VERTEX') && current) {
        // Sous-entités d'une ancienne POLYLINE : rattachées à l'entité parente
        // (non comptées séparément, jamais séparées du parent au filtrage).
        current.bytes += pairBytes(pair);
        continue;
      }
      flushCurrent();
      current = { layer: '0', bytes: pairBytes(pair) };
      continue;
    }
    if (!current) continue;
    current.bytes += pairBytes(pair);
    if (pair.code === 8) current.layer = value;
  }
  flushCurrent();

  return {
    layers: [...layers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    totalEntities,
  };
}

function pairLines(pair: DxfPair): string {
  return `${pair.code}\n${pair.value}\n`;
}

/**
 * Filtre un DXF en streaming : conserve HEADER + TABLES tels quels et les
 * seules entités ENTITIES dont le calque (code 8, défaut '0') est dans
 * `keepLayers`. Les autres sections sont abandonnées. SEQEND suit le sort
 * de son entité parente.
 */
export async function* filterDxfStream(
  lines: AsyncIterable<string>,
  keepLayers: ReadonlySet<string>,
): AsyncGenerator<string> {
  let section = '';
  let expectingSectionName = false;
  let pendingSectionPair: DxfPair | null = null;
  let entityBuffer: DxfPair[] | null = null;
  let entityLayer = '0';

  const flushEntity = function* (): Generator<string> {
    if (entityBuffer && keepLayers.has(entityLayer)) {
      for (const pair of entityBuffer) yield pairLines(pair);
    }
    entityBuffer = null;
    entityLayer = '0';
  };

  for await (const pair of pairStream(lines)) {
    const value = pair.value.trim();

    if (expectingSectionName) {
      section = value.toUpperCase();
      expectingSectionName = false;
      if (KEPT_SECTIONS.has(section)) {
        if (pendingSectionPair) yield pairLines(pendingSectionPair);
        yield pairLines(pair);
      }
      pendingSectionPair = null;
      continue;
    }

    if (pair.code === 0 && value === 'SECTION') {
      yield* flushEntity();
      expectingSectionName = true;
      pendingSectionPair = pair;
      continue;
    }

    if (pair.code === 0 && value === 'ENDSEC') {
      yield* flushEntity();
      if (KEPT_SECTIONS.has(section)) yield pairLines(pair);
      section = '';
      continue;
    }

    if (pair.code === 0 && value === 'EOF') {
      yield* flushEntity();
      yield pairLines(pair);
      continue;
    }

    if (section === 'ENTITIES') {
      if (pair.code === 0) {
        if ((value === 'SEQEND' || value === 'VERTEX') && entityBuffer) {
          entityBuffer.push(pair);
          continue;
        }
        yield* flushEntity();
        entityBuffer = [pair];
        entityLayer = '0';
        continue;
      }
      if (entityBuffer) {
        entityBuffer.push(pair);
        if (pair.code === 8) entityLayer = value;
      }
      continue;
    }

    if (KEPT_SECTIONS.has(section)) {
      yield pairLines(pair);
    }
    // Autres sections (BLOCKS, CLASSES, OBJECTS, THUMBNAILIMAGE…) : ignorées.
  }
  yield* flushEntity();
}

/** Collecte la sortie de `filterDxfStream` en une chaîne DXF complète. */
export async function collectFilteredDxf(
  lines: AsyncIterable<string>,
  keepLayers: ReadonlySet<string>,
): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of filterDxfStream(lines, keepLayers)) {
    chunks.push(chunk);
  }
  return chunks.join('');
}
