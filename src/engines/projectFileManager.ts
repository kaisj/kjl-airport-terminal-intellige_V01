/**
 * Project File Manager — gestion de projets fichiers (créer / enregistrer / ouvrir).
 *
 * Trois niveaux de persistance, complémentaires et tous hors-ligne :
 *   1. Autosave navigateur (engines/storage.ts, existant) : le projet en cours
 *      est restauré automatiquement au rechargement.
 *   2. Bibliothèque locale nommée (ce module) : copies nommées et datées,
 *      ouvrables/supprimables depuis le gestionnaire de projets.
 *   3. Fichiers `.json` v2.0 (export/import) : archivage et partage durable.
 *
 * Aucun niveau ne requiert le Bridge AutoCAD : sans Bridge, l'UI propose le
 * mode DEMO SIMULATION (clairement étiqueté) pour tester, et la création /
 * l'ouverture de projets restent pleinement fonctionnelles.
 */
import type { AirportProject } from '../schema/types';
import { analyzeRawGeometry } from './geometryEngine';
import {
  DEFAULT_CATEGORIES,
  DEFAULT_CONSTRUCTION_STATUSES,
  DEFAULT_GRAPHIC_STYLE,
  DEFAULT_LAYER_PRESETS,
  DEFAULT_LOTS,
  DEFAULT_SEPARATION_RULES,
} from '../schema/catalogs';

export const PROJECT_LIBRARY_KEY = 'kjl_project_library_v1';
export const PROJECT_FILE_SCHEMA_VERSION = '2.0.0' as const;

/** Abstraction minimale du stockage (localStorage en navigateur, fake en tests). */
export interface ProjectStorageBackend {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export function defaultProjectStorage(): ProjectStorageBackend | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probeKey = '__kjl_project_storage_probe__';
    localStorage.setItem(probeKey, '1');
    localStorage.removeItem(probeKey);
    return localStorage;
  } catch {
    return null;
  }
}

export interface ProjectLibraryEntry {
  id: string;
  name: string;
  savedAt: string;
  project: AirportProject;
}

export interface ProjectLibrarySummary {
  id: string;
  name: string;
  savedAt: string;
  updatedAt: string;
  levelCount: number;
  zoneCount: number;
  isDemoData: boolean;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function slugify(raw: string, fallback: string): string {
  const slug = (raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

export function projectCodeFromName(name: string): string {
  return slugify(_rawName(name), 'projet').toUpperCase().slice(0, 32).replace(/-+$/, '') || 'PROJET';
}

function _rawName(name: string): string {
  return (name ?? '').trim() || 'Projet sans nom';
}

/** Nom de fichier stable pour l'export JSON d'un projet. */
export function projectFileName(project: Pick<AirportProject, 'code' | 'name'>): string {
  return `${slugify(project.code || project.name, 'projet')}-v2.json`;
}

const STANDARD_CLASSIFICATION_RULES: AirportProject['classificationRules'] = [
  { id: 'rule-1', name: 'Calques BHS', enabled: true, priority: 1, matchType: 'layerPrefix', pattern: 'DASH_ZONES_BHS', targetCategoryId: 'cat-bhs-sort', targetLotId: 'lot-bhs' },
  { id: 'rule-2', name: 'Calques Curbside', enabled: true, priority: 2, matchType: 'layerPrefix', pattern: 'DASH_CURBSIDE', targetCategoryId: 'cat-dropoff', targetLotId: 'lot-curb' },
  { id: 'rule-3', name: 'Calques Airside', enabled: true, priority: 3, matchType: 'layerPrefix', pattern: 'DASH_ZONES_AIR', targetCategoryId: 'cat-lounge', targetLotId: 'lot-sec' },
];

/**
 * Rattache les géométries/calques orphelins (levelId inexistant dans le
 * projet — ex. import effectué avant le correctif de synchronisation du
 * niveau cible) au premier niveau du projet. Sans cela, ces entités
 * restent invisibles car le Canvas filtre strictement par niveau actif.
 * Les calques sans levelId (généraux) sont conservés tels quels.
 */
export function remapOrphanProjectLevels(project: AirportProject): AirportProject {
  const levels = project.levels ?? [];
  if (levels.length === 0) return project;
  const valid = new Set(levels.map((l) => l.id));
  const fallback = levels[0].id;
  const hasOrphanGeometry = (project.geometries ?? []).some((g) => !valid.has(g.levelId));
  const hasOrphanLayer = (project.layers ?? []).some((l) => !!l.levelId && !valid.has(l.levelId));
  if (!hasOrphanGeometry && !hasOrphanLayer) return project;
  return {
    ...project,
    geometries: (project.geometries ?? []).map((g) => (valid.has(g.levelId) ? g : { ...g, levelId: fallback })),
    layers: (project.layers ?? []).map((l) => (!l.levelId || valid.has(l.levelId) ? l : { ...l, levelId: fallback })),
  };
}

/**
 * Payload allégé pour le stockage local (quota navigateur ~5 Mo partagé).
 * `svgPath` est entièrement dérivé de `rawGeometry` (analyzeRawGeometry) :
 * le stocker double presque la taille des géométries. On l'évince à
 * l'écriture et on le recalcule au chargement (restoreProjectGeometryPaths).
 * Gain typique sur un gros plan importé : 25–40 % du payload.
 */
export function slimProjectForStorage(project: AirportProject): AirportProject {
  let changed = false;
  const geometries = project.geometries.map((g) => {
    if (!g.svgPath) return g;
    changed = true;
    return { ...g, svgPath: '' };
  });
  return changed ? { ...project, geometries } : project;
}

/** Recalcule les `svgPath` manquants (payloads allégés) depuis `rawGeometry`. */
export function restoreProjectGeometryPaths(project: AirportProject): AirportProject {
  let changed = false;
  const geometries = (project.geometries ?? []).map((g) => {
    if (g.svgPath) return g;
    changed = true;
    try {
      return { ...g, svgPath: analyzeRawGeometry(g.rawGeometry).svgPath };
    } catch {
      return g;
    }
  });
  return changed ? { ...project, geometries } : project;
}

export interface CreateBlankProjectOptions {
  now?: string;
  id?: string;
  description?: string;
}

/**
 * Projet vierge mais valide : catalogues métiers par défaut (catégories, lots,
 * statuts de chantier, règles de séparation/classification, presets d'affichage),
 * un niveau L0 vide et le scénario de référence BASE verrouillé. Aucune donnée
 * de démonstration, aucun dessin : prêt à recevoir un import DWG/DXF réel.
 */
export function createBlankProject(name: string, options: CreateBlankProjectOptions = {}): AirportProject {
  const now = options.now ?? new Date().toISOString();
  const cleanName = _rawName(name);
  const stamp = now.replace(/[^0-9]/g, '').slice(0, 14) || '0';
  return {
    schemaVersion: PROJECT_FILE_SCHEMA_VERSION,
    id: options.id ?? `prj-${stamp.toLowerCase()}`,
    code: projectCodeFromName(cleanName),
    name: cleanName,
    description: options.description ?? '',
    isDemoData: false,
    createdAt: now,
    updatedAt: now,
    drawings: [],
    levels: [
      {
        id: 'lvl-l0',
        code: 'L0',
        name: 'Rez-de-chaussée',
        nameEn: 'Ground floor',
        elevationMeters: 0,
        order: 0,
        drawingIds: [],
        originOffset: { x: 0, y: 0 },
        floorToFloorHeightM: 6,
        colorHex: '#6366F1',
        visible: true,
        description: 'Niveau par défaut du projet — importez un plan DWG/DXF ou ajoutez des niveaux dans le gestionnaire de plans.',
      },
    ],
    layers: [],
    geometries: [],
    lots: clone(DEFAULT_LOTS),
    categories: clone(DEFAULT_CATEGORIES),
    functions: [],
    zones: [],
    openings: [],
    nodes: [],
    segments: [],
    routes: [],
    passengerFlows: [],
    vehicleFlows: [],
    drawnFlowLines: [],
    equipment: [],
    baggageFlows: [],
    scenarios: [
      {
        id: 'scn-base',
        code: 'BASE',
        name: 'Référence · Exploitation Normale',
        description: 'Scénario de référence verrouillé. Toute variante doit être dupliquée.',
        createdAt: now,
        updatedAt: now,
        isReferenceLocked: true,
        periodLabel: '—',
        assumptions: [],
        overrides: [],
        badgeColor: '#10B981',
      },
    ],
    simulationRuns: [],
    separationRules: clone(DEFAULT_SEPARATION_RULES),
    classificationRules: clone(STANDARD_CLASSIFICATION_RULES),
    constructionStatuses: clone(DEFAULT_CONSTRUCTION_STATUSES),
    progressRecords: [],
    observations: [],
    graphicStyle: clone(DEFAULT_GRAPHIC_STYLE),
    layerPresets: clone(DEFAULT_LAYER_PRESETS),
    validationIssues: [],
    auditLog: [
      {
        id: 'aud-created',
        timestamp: now,
        domain: 'System',
        action: 'PROJECT_CREATED',
        summary: `Projet « ${cleanName} » créé (vierge, hors ligne, aucun Bridge requis).`,
        actor: 'Project Manager',
      },
    ],
  };
}

/** Sérialise un projet en fichier JSON v2.0 (même format que l'import existant). */
export function serializeProjectFile(project: AirportProject): string {
  return JSON.stringify(project, null, 2);
}

export type ParseProjectFileResult =
  | { ok: true; project: AirportProject }
  | { ok: false; error: string };

const CORE_ARRAY_FIELDS = ['levels', 'zones', 'drawings', 'categories', 'scenarios'] as const;
export const OPTIONAL_ARRAY_FIELDS = [
  'layers', 'geometries', 'lots', 'functions', 'openings', 'nodes', 'segments', 'routes',
  'passengerFlows', 'vehicleFlows', 'drawnFlowLines', 'equipment', 'baggageFlows',
  'simulationRuns', 'separationRules', 'classificationRules', 'constructionStatuses',
  'progressRecords', 'observations', 'layerPresets', 'validationIssues', 'auditLog',
] as const;

/**
 * Parse et normalise un fichier projet `.json`.
 * Tolérant sur les champs optionnels absents (anciens exports, fichiers
 * assemblés à la main) : valeurs par défaut du catalogue. Strict sur le
 * schéma et les collections cœur, avec des erreurs explicites en français.
 */
export function parseProjectFile(text: string, options: { now?: string } = {}): ParseProjectFileResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `Fichier JSON illisible : ${(err as Error).message}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Fichier projet invalide : un objet JSON est attendu.' };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.schemaVersion !== PROJECT_FILE_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Version de schéma non reconnue (${String(rec.schemaVersion ?? 'absente')}, attendu ${PROJECT_FILE_SCHEMA_VERSION}).`,
    };
  }
  for (const field of CORE_ARRAY_FIELDS) {
    if (!Array.isArray(rec[field])) {
      return { ok: false, error: `Champ obligatoire manquant ou invalide : « ${field} » (tableau attendu).` };
    }
  }
  if ((rec.levels as unknown[]).length === 0) {
    return { ok: false, error: 'Projet invalide : le fichier ne contient aucun niveau (levels[] vide).' };
  }

  const now = options.now ?? new Date().toISOString();
  const project = rec as unknown as AirportProject;
  for (const field of OPTIONAL_ARRAY_FIELDS) {
    if (!Array.isArray(project[field])) {
      (project as unknown as Record<string, unknown>)[field] = [];
    }
  }
  if (!project.graphicStyle || typeof project.graphicStyle !== 'object') {
    project.graphicStyle = clone(DEFAULT_GRAPHIC_STYLE);
  }
  if (!Array.isArray(project.categories) || project.categories.length === 0) {
    project.categories = clone(DEFAULT_CATEGORIES);
  }
  if (!Array.isArray(project.scenarios) || project.scenarios.length === 0) {
    project.scenarios = [createBlankProject(project.name || 'Projet', { now }).scenarios[0]];
  }
  project.id = typeof project.id === 'string' && project.id.trim() ? project.id : `prj-${now.replace(/[^0-9]/g, '').slice(0, 14).toLowerCase()}`;
  project.code = typeof project.code === 'string' && project.code.trim() ? project.code : projectCodeFromName(project.name ?? 'Projet');
  project.name = typeof project.name === 'string' && project.name.trim() ? project.name : 'Projet sans nom';
  project.description = typeof project.description === 'string' ? project.description : '';
  project.isDemoData = project.isDemoData === true;
  project.createdAt = typeof project.createdAt === 'string' && project.createdAt ? project.createdAt : now;
  project.updatedAt = typeof project.updatedAt === 'string' && project.updatedAt ? project.updatedAt : now;
  return { ok: true, project: restoreProjectGeometryPaths(remapOrphanProjectLevels(project)) };
}

/* ------------------------------------------------------------------ */
/* Bibliothèque locale de projets nommés                               */
/* ------------------------------------------------------------------ */

function readLibraryEntries(storage: ProjectStorageBackend | null): ProjectLibraryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(PROJECT_LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is ProjectLibraryEntry =>
        !!e && typeof e === 'object'
        && typeof (e as ProjectLibraryEntry).id === 'string'
        && !!(e as ProjectLibraryEntry).project
        && (e as ProjectLibraryEntry).project.schemaVersion === PROJECT_FILE_SCHEMA_VERSION,
    );
  } catch {
    return [];
  }
}

function writeLibraryEntries(entries: ProjectLibraryEntry[], storage: ProjectStorageBackend | null): void {
  if (!storage) {
    throw new Error('Stockage local indisponible dans ce navigateur : utilisez plutôt « Exporter le projet (.json) » pour conserver vos projets dans des fichiers.');
  }
  try {
    storage.setItem(PROJECT_LIBRARY_KEY, JSON.stringify(entries));
  } catch {
    throw new Error('Espace de stockage local insuffisant pour enregistrer ce projet : exportez-le en fichier .json, ou supprimez d’anciennes entrées de la bibliothèque.');
  }
}

export function listProjectLibrarySummaries(
  storage: ProjectStorageBackend | null = defaultProjectStorage(),
): ProjectLibrarySummary[] {
  return readLibraryEntries(storage)
    .map((e) => ({
      id: e.id,
      name: e.name,
      savedAt: e.savedAt,
      updatedAt: e.project.updatedAt ?? e.savedAt,
      levelCount: e.project.levels?.length ?? 0,
      zoneCount: e.project.zones?.length ?? 0,
      isDemoData: e.project.isDemoData === true,
    }))
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function saveProjectToLibrary(
  project: AirportProject,
  storage: ProjectStorageBackend | null = defaultProjectStorage(),
  options: { name?: string; now?: string; id?: string } = {},
): ProjectLibrarySummary {
  const now = options.now ?? new Date().toISOString();
  const name = (options.name ?? '').trim() || project.name || 'Projet sans nom';
  const entry: ProjectLibraryEntry = {
    id: options.id ?? `lib-${now.replace(/[^0-9]/g, '').slice(0, 14).toLowerCase()}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    savedAt: now,
    project: slimProjectForStorage(clone({ ...project, name })),
  };
  const entries = [entry, ...readLibraryEntries(storage).filter((e) => e.id !== entry.id)];
  writeLibraryEntries(entries, storage);
  return {
    id: entry.id,
    name: entry.name,
    savedAt: entry.savedAt,
    updatedAt: entry.project.updatedAt ?? entry.savedAt,
    levelCount: entry.project.levels?.length ?? 0,
    zoneCount: entry.project.zones?.length ?? 0,
    isDemoData: entry.project.isDemoData === true,
  };
}

export function loadProjectFromLibrary(
  id: string,
  storage: ProjectStorageBackend | null = defaultProjectStorage(),
): AirportProject | null {
  const entry = readLibraryEntries(storage).find((e) => e.id === id);
  return entry ? restoreProjectGeometryPaths(clone(entry.project)) : null;
}

export function deleteProjectFromLibrary(
  id: string,
  storage: ProjectStorageBackend | null = defaultProjectStorage(),
): boolean {
  const entries = readLibraryEntries(storage);
  const next = entries.filter((e) => e.id !== id);
  if (next.length === entries.length) return false;
  writeLibraryEntries(next, storage);
  return true;
}
