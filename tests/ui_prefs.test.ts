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

describe('UiPreferences.snapEnabled (case « Accrochage »)', () => {
  it('defaults to enabled (snap available while drawing and editing handles)', () => {
    expect(DEFAULT_UI_PREFS.snapEnabled).toBe(true);
  });

  it('stays enabled for prefs saved before the toggle existed (back-compat merge)', () => {
    stubStoredPrefs(JSON.stringify({ language: 'en', mouseMoveEnabled: false }));
    const prefs = loadUiPrefs();
    expect(prefs.mouseMoveEnabled).toBe(false);
    expect(prefs.snapEnabled).toBe(true);
  });

  it('restores an explicitly disabled toggle', () => {
    stubStoredPrefs(JSON.stringify({ snapEnabled: false }));
    expect(loadUiPrefs().snapEnabled).toBe(false);
  });
});
