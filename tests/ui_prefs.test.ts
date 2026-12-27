import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UI_PREFS, loadUiPrefs } from '../src/engines/storage';

function stubStoredPrefs(raw: string | null) {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === 'kjl_airport_ui_prefs_v2' ? raw : null),
    setItem: () => undefined,
    removeItem: () => undefined,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UiPreferences.mouseMoveEnabled (case « Déplacer zones »)', () => {
  it('defaults to enabled (current drag behavior preserved)', () => {
    expect(DEFAULT_UI_PREFS.mouseMoveEnabled).toBe(true);
  });

  it('stays enabled for prefs saved before the toggle existed (back-compat merge)', () => {
    stubStoredPrefs(JSON.stringify({ language: 'en', theme: 'dark' }));
    const prefs = loadUiPrefs();
    expect(prefs.language).toBe('en');
    expect(prefs.mouseMoveEnabled).toBe(true);
  });

  it('restores an explicitly disabled toggle', () => {
    stubStoredPrefs(JSON.stringify({ mouseMoveEnabled: false }));
    expect(loadUiPrefs().mouseMoveEnabled).toBe(false);
  });
});

describe('UiPreferences.snap (configuration d’accrochage CAD)', () => {
  it('defaults to the standard CAD snap profile (all modes on, 12 px aperture)', () => {
    expect(DEFAULT_UI_PREFS.snap.enabled).toBe(true);
    expect(DEFAULT_UI_PREFS.snap.aperturePx).toBe(12);
    expect(DEFAULT_UI_PREFS.snap.snapToVertices).toBe(true);
    expect(DEFAULT_UI_PREFS.snap.snapToMidpoints).toBe(true);
    expect(DEFAULT_UI_PREFS.snap.snapToIntersections).toBe(true);
    expect(DEFAULT_UI_PREFS.snap.snapToNearest).toBe(true);
    expect(DEFAULT_UI_PREFS.snap.snapToNodes).toBe(true);
  });

  it('stays enabled for prefs saved before snap settings existed (back-compat merge)', () => {
    stubStoredPrefs(JSON.stringify({ language: 'en', mouseMoveEnabled: false, snapEnabled: true }));
    const prefs = loadUiPrefs();
    expect(prefs.mouseMoveEnabled).toBe(false);
    expect(prefs.snap.enabled).toBe(true);
    expect(prefs.snap.aperturePx).toBe(12);
  });

  it('restores saved snap settings field by field (missing fields fall back to defaults)', () => {
    stubStoredPrefs(JSON.stringify({ snap: { enabled: false, aperturePx: 16, snapToNearest: false } }));
    const prefs = loadUiPrefs();
    expect(prefs.snap.enabled).toBe(false);
    expect(prefs.snap.aperturePx).toBe(16);
    expect(prefs.snap.snapToNearest).toBe(false);
    expect(prefs.snap.snapToVertices).toBe(true); // champ absent -> défaut
  });
});
