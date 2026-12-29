/**
 * Local Storage Persistence & Undo/Redo helpers (offline-safe, versioned).
 * In Electron desktop mode, this layer swaps transparently to SQLite IPC.
 */
import type { AirportProject } from '../schema/types';
import { remapOrphanProjectLevels } from './projectFileManager';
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

export function loadSavedProject(): AirportProject | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AirportProject;
    const hasRequiredArrays =
      Array.isArray(parsed?.levels) &&
      parsed.levels.length > 0 &&
      Array.isArray(parsed.zones) &&
      Array.isArray(parsed.geometries) &&
      Array.isArray(parsed.nodes) &&
      Array.isArray(parsed.segments) &&
      Array.isArray(parsed.equipment) &&
      Array.isArray(parsed.passengerFlows) &&
      Array.isArray(parsed.categories) &&
      Array.isArray(parsed.lots) &&
      Array.isArray(parsed.progressRecords) &&
      Array.isArray(parsed.constructionStatuses) &&
      Array.isArray(parsed.scenarios) &&
      parsed.scenarios.length > 0 &&
      Array.isArray(parsed.layerPresets) &&
      Array.isArray(parsed.separationRules) &&
      Array.isArray(parsed.validationIssues) &&
      Boolean(parsed.graphicStyle && parsed.graphicStyle.flowColors);
    if (parsed && parsed.schemaVersion === '2.0.0' && hasRequiredArrays) {
      // Migration douce : rattache les entités importées avant le correctif
      // de niveau cible (levelId orphelin) au premier niveau du projet.
      return remapOrphanProjectLevels(parsed);
    }
    return null;
  } catch {
    return null;
  }
}

export function saveProject(project: AirportProject): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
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
}
