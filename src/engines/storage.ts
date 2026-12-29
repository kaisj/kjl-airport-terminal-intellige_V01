/**
 * Local Storage Persistence & Undo/Redo helpers (offline-safe, versioned).
 * In Electron desktop mode, this layer swaps transparently to SQLite IPC.
 */
import type { AirportProject } from '../schema/types';
import {
  createBlankProject,
  OPTIONAL_ARRAY_FIELDS,
  remapOrphanProjectLevels,
  restoreProjectGeometryPaths,
  slimProjectForStorage,
} from './projectFileManager';
import { DEFAULT_CATEGORIES, DEFAULT_GRAPHIC_STYLE } from '../schema/catalogs';
import { DEFAULT_SNAP_SETTINGS, type SnapSettings } from './cadDrawingEngine';

const STORAGE_KEY = 'kjl_airport_terminal_project_v2';
const PREFS_KEY = 'kjl_airport_ui_prefs_v2';

export interface UiPreferences {
  language: 'fr' | 'en';
  theme: 'light' | 'dark';
  leftDrawerOpen: boolean;
  rightDrawerOpen: boolean;
  railExpanded: boolean;
  /** Déplacement souris des zones/nœuds sur le plan (case à cocher barre supérieure). */
  mouseMoveEnabled: boolean;
  /**
   * Configuration complète de l'accrochage CAD (modes extrémités/milieux/
   * intersections/sur-trait/nœuds/grille, ortho, ouverture en px) —
   * source unique Pilotée par la barre supérieure, la barre de dessin
   * et l'onglet Paramètres & Normes ; persistée entre sessions.
   */
  snap: SnapSettings;
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  language: 'fr',
  theme: 'light',
  leftDrawerOpen: true,
  rightDrawerOpen: false,
  railExpanded: false,
  mouseMoveEnabled: true,
  snap: { ...DEFAULT_SNAP_SETTINGS },
};

export function loadUiPrefs(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_UI_PREFS;
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    // `snap` fusionné champ par champ : un ancien jeu de préférences
    // (sans snap, ou partiel) hérite des modes par défaut sans les perdre.
    return {
      ...DEFAULT_UI_PREFS,
      ...parsed,
      snap: { ...DEFAULT_SNAP_SETTINGS, ...(parsed.snap ?? {}) },
    };
  } catch {
    return DEFAULT_UI_PREFS;
  }
}

export function saveUiPrefs(prefs: UiPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const cloneDefault = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * Normalise un projet chargé depuis l'autosave navigateur.
 *
 * Tolérant (remplissage par défauts) plutôt que tout-ou-rien : un save
 * produit par une version intermédiaire (champs ajoutés depuis, ex.
 * progressRecords, cadTexts…) ne doit pas apparaître « perdu » au
 * rechargement. Seuls le schéma et les collections structurelles
 * (levels) sont exigés ; le reste est complété comme parseProjectFile,
 * puis la migration douce des niveaux orphelins est appliquée.
 */
export function normalizeLoadedProject(raw: unknown): AirportProject | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.schemaVersion !== '2.0.0') return null;
  if (!Array.isArray(rec.levels) || rec.levels.length === 0) return null;

  const project = rec as unknown as AirportProject;
  for (const field of OPTIONAL_ARRAY_FIELDS) {
    if (!Array.isArray(project[field])) {
      (project as unknown as Record<string, unknown>)[field] = [];
    }
  }
  if (!Array.isArray(project.zones)) project.zones = [];
  if (!Array.isArray(project.drawings)) project.drawings = [];
  if (!Array.isArray(project.categories) || project.categories.length === 0) {
    project.categories = cloneDefault(DEFAULT_CATEGORIES);
  }
  if (!Array.isArray(project.scenarios) || project.scenarios.length === 0) {
    const name = typeof project.name === 'string' && project.name.trim() ? project.name : 'Projet';
    project.scenarios = [createBlankProject(name).scenarios[0]];
  }
  if (!project.graphicStyle || typeof project.graphicStyle !== 'object' || !project.graphicStyle.flowColors) {
    const base = cloneDefault(DEFAULT_GRAPHIC_STYLE);
    project.graphicStyle =
      project.graphicStyle && typeof project.graphicStyle === 'object'
        ? { ...base, ...project.graphicStyle, flowColors: { ...base.flowColors, ...(project.graphicStyle.flowColors ?? {}) } }
        : base;
  }
  // Migration douce : rattache les entités importées avant le correctif
  // de niveau cible (levelId orphelin) au premier niveau du projet, puis
  // recalcule les svgPath évincés par le payload allégé (slimProjectForStorage).
  return restoreProjectGeometryPaths(remapOrphanProjectLevels(project));
}

export function loadSavedProject(): AirportProject | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizeLoadedProject(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export function saveProject(project: AirportProject): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slimProjectForStorage(project)));
    return true;
  } catch {
    return false;
  }
}

export function clearSavedProject(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  void idbDelete(AUTOSAVE_IDB_KEY);
}

/* ------------------------------------------------------------------ */
/* IndexedDB — autosave hors quota localStorage                        */
/* ------------------------------------------------------------------ */
/**
 * Le quota localStorage (~5 Mo/origine, partagé autosave + bibliothèque +
 * préférences) sature sur les gros plans importés (« Enregistrement
 * impossible »). L'autosave migre donc vers IndexedDB (quota navigateur
 * bien supérieur, écriture en clone structuré sans stringify) :
 * - `saveProjectAsync` écrit en IDB (payload allégé), puis LIBÈRE le quota
 *   localStorage en supprimant l'ancien autosave `STORAGE_KEY` ;
 * - repli localStorage allégé si IDB est indisponible (vieux navigateur,
 *   mode privé strict…) ;
 * - `loadSavedProjectAsync` lit IDB prioritairement, sinon l'ancien
 *   autosave localStorage (migré silencieusement vers IDB au passage).
 * `loadSavedProject()` synchrone reste le chemin de premier paint au boot.
 */
const IDB_NAME = 'kjl-terminal-studio';
const IDB_STORE = 'kv';
const AUTOSAVE_IDB_KEY = 'autosave-project-v2';

let idbDbPromise: Promise<IDBDatabase> | null = null;

function idbDb(): Promise<IDBDatabase> | null {
  try {
    if (typeof indexedDB === 'undefined') return null;
  } catch {
    return null;
  }
  if (!idbDbPromise) {
    idbDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    idbDbPromise.catch(() => {
      idbDbPromise = null;
    });
  }
  return idbDbPromise;
}

async function idbGet(key: string): Promise<unknown> {
  const opening = idbDb();
  if (!opening) return null;
  try {
    const db = await opening;
    return await new Promise<unknown>((resolve) => {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbSet(key: string, value: unknown): Promise<boolean> {
  const opening = idbDb();
  if (!opening) return false;
  try {
    const db = await opening;
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  }
}

async function idbDelete(key: string): Promise<boolean> {
  const opening = idbDb();
  if (!opening) return false;
  try {
    const db = await opening;
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function loadSavedProjectAsync(): Promise<AirportProject | null> {
  const fromIdb = await idbGet(AUTOSAVE_IDB_KEY);
  if (fromIdb) return normalizeLoadedProject(fromIdb);
  const legacy = loadSavedProject();
  if (!legacy) return null;
  // Migration silencieuse : copie IDB puis libération du quota localStorage.
  void idbSet(AUTOSAVE_IDB_KEY, slimProjectForStorage(legacy)).then((ok) => {
    if (ok) clearSavedProject();
  });
  return legacy;
}

let saveChain: Promise<unknown> = Promise.resolve();

export function saveProjectAsync(project: AirportProject): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const slim = slimProjectForStorage(project);
    if (await idbSet(AUTOSAVE_IDB_KEY, slim)) {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        // ignore : l'ancien autosave localStorage sera remplacé à terme
      }
      return true;
    }
    return saveProject(project);
  };
  saveChain = saveChain.then(run, run);
  return saveChain as Promise<boolean>;
}
