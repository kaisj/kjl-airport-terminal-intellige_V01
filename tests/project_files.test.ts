import { describe, expect, it } from 'vitest';
import {
  createBlankProject,
  deleteProjectFromLibrary,
  listProjectLibrarySummaries,
  loadProjectFromLibrary,
  parseProjectFile,
  projectFileName,
  remapOrphanProjectLevels,
  saveProjectToLibrary,
  serializeProjectFile,
  slimProjectForStorage,
  type ProjectStorageBackend,
} from '../src/engines/projectFileManager';
import { normalizeLoadedProject } from '../src/engines/storage';
import { buildDemoAirportProject } from '../src/data/demoTerminal';
import { runProjectValidation } from '../src/engines/validationEngine';

function fakeStorage(initial: Record<string, string> = {}, failWrites = false): ProjectStorageBackend {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (failWrites) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const NOW = '2026-12-27T10:00:00.000Z';

describe('createBlankProject', () => {
  it('creates a valid, empty, non-demo project with catalogs and BASE scenario', () => {
    const p = createBlankProject('Terminal T2 — Programme 2027', { now: NOW, id: 'prj-test-1' });
    expect(p.schemaVersion).toBe('2.0.0');
    expect(p.id).toBe('prj-test-1');
    expect(p.name).toBe('Terminal T2 — Programme 2027');
    expect(p.code).toBe('TERMINAL-T2-PROGRAMME-2027');
    expect(p.isDemoData).toBe(false);
    expect(p.createdAt).toBe(NOW);
    expect(p.levels).toHaveLength(1);
    expect(p.levels[0].code).toBe('L0');
    expect(p.drawings).toHaveLength(0);
    expect(p.geometries).toHaveLength(0);
    expect(p.zones).toHaveLength(0);
    expect(p.nodes).toHaveLength(0);
    expect(p.equipment).toHaveLength(0);
    expect(p.categories.length).toBeGreaterThan(10);
    expect(p.lots.length).toBeGreaterThan(0);
    expect(p.scenarios).toHaveLength(1);
    expect(p.scenarios[0].isReferenceLocked).toBe(true);
    expect(p.auditLog[0]?.action).toBe('PROJECT_CREATED');
  });

  it('falls back to a safe name/code for blank input', () => {
    const p = createBlankProject('   ', { now: NOW });
    expect(p.name).toBe('Projet sans nom');
    expect(p.code).toBe('PROJET-SANS-NOM');
  });

  it('does not share catalog arrays with the defaults (mutations stay local)', () => {
    const a = createBlankProject('A', { now: NOW });
    const b = createBlankProject('B', { now: NOW });
    a.categories.push({ ...a.categories[0], id: 'cat-new' });
    expect(b.categories.some((c) => c.id === 'cat-new')).toBe(false);
  });

  it('blank project passes validation cleanly (switching to it cannot crash nor inherit issues)', () => {
    const p = createBlankProject('Projet Vide', { now: NOW, id: 'prj-vide' });
    expect(p.zones).toHaveLength(0);
    expect(p.geometries).toHaveLength(0);
    expect(p.drawings).toHaveLength(0);
    expect(p.isDemoData).toBe(false);
    expect(() => runProjectValidation(p, p.scenarios[0].id)).not.toThrow();
    expect(runProjectValidation(p, p.scenarios[0].id)).toHaveLength(0);
    expect(p.validationIssues).toHaveLength(0);
  });
});

describe('project file serialize / parse round-trip', () => {
  it('round-trips the demo project through serialize -> parse', () => {
    const demo = buildDemoAirportProject();
    const parsed = parseProjectFile(serializeProjectFile(demo));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project.id).toBe(demo.id);
      expect(parsed.project.name).toBe(demo.name);
      expect(parsed.project.levels).toHaveLength(demo.levels.length);
      expect(parsed.project.zones).toHaveLength(demo.zones.length);
      expect(parsed.project.isDemoData).toBe(true);
    }
  });

  it('round-trips a blank project (real-project path, no Bridge involved)', () => {
    const blank = createBlankProject('Aéroport Régional', { now: NOW, id: 'prj-blank' });
    const parsed = parseProjectFile(serializeProjectFile(blank), { now: NOW });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project.name).toBe('Aéroport Régional');
      expect(parsed.project.zones).toHaveLength(0);
      expect(parsed.project.isDemoData).toBe(false);
    }
  });

  it('rejects unreadable JSON, wrong schema and missing core fields', () => {
    expect(parseProjectFile('not json')).toMatchObject({ ok: false });
    expect(parseProjectFile(JSON.stringify({ schemaVersion: '1.0.0' }))).toMatchObject({ ok: false });
    const noLevels = parseProjectFile(JSON.stringify({ schemaVersion: '2.0.0', zones: [], drawings: [], categories: [], scenarios: [] }));
    expect(noLevels.ok).toBe(false);
    if (!noLevels.ok) expect(noLevels.error).toMatch(/levels/);
  });

  it('rejects a project with zero levels', () => {
    const text = JSON.stringify({ schemaVersion: '2.0.0', levels: [], zones: [], drawings: [], categories: [], scenarios: [] });
    const parsed = parseProjectFile(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(/aucun niveau/);
  });

  it('fills defaults for missing optional fields (hand-assembled files)', () => {
    const minimal = {
      schemaVersion: '2.0.0',
      id: 'prj-min',
      levels: [{ id: 'lvl-0', code: 'L0', name: 'RDC', elevationMeters: 0, order: 0, drawingIds: [], originOffset: { x: 0, y: 0 }, colorHex: '#6366F1', visible: true }],
      zones: [],
      drawings: [],
      categories: [],
      scenarios: [],
    };
    const parsed = parseProjectFile(JSON.stringify(minimal), { now: NOW });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project.graphicStyle).toBeTruthy();
      expect(parsed.project.categories.length).toBeGreaterThan(0);
      expect(parsed.project.scenarios).toHaveLength(1);
      expect(parsed.project.scenarios[0].code).toBe('BASE');
      expect(parsed.project.drawnFlowLines).toEqual([]);
      expect(parsed.project.validationIssues).toEqual([]);
    }
  });

  it('remaps orphan levels when loading (already-imported blank project)', () => {
    // Projet déjà importé avant le correctif : géométries sur 'lvl-1'
    // (inexistant), seul 'lvl-l0' existe -> elles doivent devenir visibles.
    const orphanProject = {
      ...createBlankProject('Projet déjà importé', { now: NOW, id: 'prj-orphan' }),
      geometries: [{ id: 'g1', levelId: 'lvl-1' }],
      layers: [{ id: 'lyr1', levelId: 'lvl-1' }, { id: 'lyr2' }],
    } as unknown as ReturnType<typeof createBlankProject>;
    const remapped = remapOrphanProjectLevels(orphanProject);
    expect(remapped.geometries[0].levelId).toBe('lvl-l0');
    expect(remapped.layers[0].levelId).toBe('lvl-l0');
    expect(remapped.layers[1].levelId).toBeUndefined();
    // Idempotent sur un projet sain.
    expect(remapOrphanProjectLevels(remapped)).toBe(remapped);

    const parsed = parseProjectFile(serializeProjectFile(orphanProject), { now: NOW });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.project.geometries[0].levelId).toBe('lvl-l0');
  });

  it('builds a slugged .json file name (accents stripped)', () => {
    expect(projectFileName({ code: 'KJL-APT-DEMO', name: 'X' })).toBe('kjl-apt-demo-v2.json');
    expect(projectFileName({ code: '', name: 'Aéroport Régional — Phase 1' })).toBe('aeroport-regional-phase-1-v2.json');
  });
});

describe('local project library', () => {
  it('saves, lists (newest first), loads and deletes entries', () => {
    const storage = fakeStorage();
    const blank = createBlankProject('Projet Bibliothèque', { now: NOW, id: 'prj-lib' });

    const s1 = saveProjectToLibrary(blank, storage, { now: '2026-12-27T10:00:00.000Z', id: 'lib-1' });
    expect(s1).toMatchObject({ id: 'lib-1', name: 'Projet Bibliothèque', levelCount: 1, zoneCount: 0 });

    const s2 = saveProjectToLibrary(blank, storage, { name: 'Copie du 27/12', now: '2026-12-27T11:00:00.000Z', id: 'lib-2' });
    expect(s2.name).toBe('Copie du 27/12');

    const summaries = listProjectLibrarySummaries(storage);
    expect(summaries.map((s) => s.id)).toEqual(['lib-2', 'lib-1']);

    const loaded = loadProjectFromLibrary('lib-1', storage);
    expect(loaded?.name).toBe('Projet Bibliothèque');
    expect(loaded?.id).toBe('prj-lib');

    expect(deleteProjectFromLibrary('lib-1', storage)).toBe(true);
    expect(loadProjectFromLibrary('lib-1', storage)).toBeNull();
    expect(deleteProjectFromLibrary('missing', storage)).toBe(false);
    expect(listProjectLibrarySummaries(storage).map((s) => s.id)).toEqual(['lib-2']);
  });

  it('returns an empty list when storage is unavailable or corrupted', () => {
    expect(listProjectLibrarySummaries(null)).toEqual([]);
    expect(listProjectLibrarySummaries(fakeStorage({ kjl_project_library_v1: '{broken json' }))).toEqual([]);
    expect(loadProjectFromLibrary('x', null)).toBeNull();
  });

  it('surfaces quota errors with a file-export remedy', () => {
    const storage = fakeStorage({}, true);
    const blank = createBlankProject('Trop gros', { now: NOW });
    expect(() => saveProjectToLibrary(blank, storage)).toThrow(/insuffisant.*\.json/);
    expect(() => saveProjectToLibrary(blank, null)).toThrow(/indisponible.*\.json/);
  });

  it('stores slimmed entries (svgPath evicted) and restores paths on load', () => {
    const storage = fakeStorage();
    const demo = buildDemoAirportProject();
    const sampled = demo.geometries.find((g) => g.svgPath);
    expect(sampled).toBeDefined();

    saveProjectToLibrary(demo, storage, { id: 'lib-slim', now: NOW });
    const entries = JSON.parse(storage.getItem('kjl_project_library_v1')!) as Array<{
      project: { geometries: Array<{ id: string; svgPath: string }> };
    }>;
    const storedGeom = entries[0].project.geometries.find((g) => g.id === sampled!.id)!;
    expect(storedGeom.svgPath).toBe('');

    const loaded = loadProjectFromLibrary('lib-slim', storage)!;
    expect(loaded).not.toBeNull();
    const reloaded = loaded.geometries.find((g) => g.id === sampled!.id)!;
    expect(reloaded.svgPath).toBe(sampled!.svgPath);
    // Toutes les géométries qui avaient un chemin le retrouvent à l'identique.
    for (const g of demo.geometries) {
      if (!g.svgPath) continue;
      expect(loaded.geometries.find((x) => x.id === g.id)?.svgPath).toBe(g.svgPath);
    }
  });
});

describe('normalizeLoadedProject (autosave tolérant)', () => {
  it('fills missing arrays and graphic style instead of rejecting the save', () => {
    const minimal = {
      schemaVersion: '2.0.0',
      name: 'Projet partiel',
      levels: [{ id: 'lvl-0', code: 'L0', name: 'RDC', order: 0 }],
      scenarios: [{ id: 'scn-1', name: 'Base' }],
      zones: [{ id: 'z1' }],
      // geometries, nodes, progressRecords, validationIssues… absents (ancien save)
    };
    const normalized = normalizeLoadedProject(minimal);
    expect(normalized).not.toBeNull();
    expect(normalized!.zones).toHaveLength(1);
    expect(normalized!.geometries).toEqual([]);
    expect(normalized!.nodes).toEqual([]);
    expect(normalized!.progressRecords).toEqual([]);
    expect(normalized!.validationIssues).toEqual([]);
    expect(normalized!.categories.length).toBeGreaterThan(0);
    expect(normalized!.graphicStyle.flowColors).toBeDefined();
    expect(normalized!.scenarios).toHaveLength(1);
  });

  it('still rejects structurally invalid payloads', () => {
    expect(normalizeLoadedProject(null)).toBeNull();
    expect(normalizeLoadedProject('texte')).toBeNull();
    expect(normalizeLoadedProject({ schemaVersion: '1.0.0', levels: [{ id: 'l' }] })).toBeNull();
    expect(normalizeLoadedProject({ schemaVersion: '2.0.0', levels: [], scenarios: [{ id: 's' }] })).toBeNull();
    expect(normalizeLoadedProject({ schemaVersion: '2.0.0', scenarios: [{ id: 's' }] })).toBeNull();
  });

  it('restores svgPaths evicted by the slim storage payload', () => {
    const demo = buildDemoAirportProject();
    const sampled = demo.geometries.find((g) => g.svgPath)!;
    const slim = slimProjectForStorage(demo);
    expect(slim.geometries.every((g) => !g.svgPath)).toBe(true);

    const restored = normalizeLoadedProject(JSON.parse(JSON.stringify(slim)) as unknown);
    expect(restored).not.toBeNull();
    expect(restored!.geometries.find((g) => g.id === sampled.id)?.svgPath).toBe(sampled.svgPath);
  });

  it('creates a default scenario when missing instead of losing the project', () => {
    const normalized = normalizeLoadedProject({
      schemaVersion: '2.0.0',
      name: 'Sans scénario',
      levels: [{ id: 'lvl-0', code: 'L0', name: 'RDC', order: 0 }],
    });
    expect(normalized).not.toBeNull();
    expect(normalized!.scenarios).toHaveLength(1);
  });
});
