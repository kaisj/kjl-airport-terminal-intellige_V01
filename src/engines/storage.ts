/**
 * Local Storage Persistence & Undo/Redo helpers (offline-safe, versioned).
 * In Electron desktop mode, this layer swaps transparently to SQLite IPC.
 */
import type { AirportProject } from '../schema/types';
import { remapOrphanProjectLevels } from './projectFileManager';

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
  /** Interrupteur maître d'accrochage CAD (sommets, nœuds, milieux, grille) — tracé et édition de poignées. */
  snapEnabled: boolean;
}

export const DEFAULT_UI_PREFS: UiPreferences = {
  language: 'fr',
  theme: 'light',
  leftDrawerOpen: true,
  rightDrawerOpen: false,
  railExpanded: false,
  mouseMoveEnabled: true,
  snapEnabled: true,
};

export function loadUiPrefs(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_UI_PREFS;
    return { ...DEFAULT_UI_PREFS, ...JSON.parse(raw) };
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
    if (parsed && parsed.schemaVersion === '2.0.0' && Array.isArray(parsed.levels) && parsed.levels.length > 0) {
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
