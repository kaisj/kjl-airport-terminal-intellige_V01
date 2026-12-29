/**
 * Multi-Theme Precision Design Registry — KJL Airport Terminal & Plan Intelligence
 * Inspired by KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM with instant CSS variable switching
 * and zero-flash dark/light synchronization for Tailwind v4 (@custom-variant dark).
 */

export type ThemeMode = 'dark' | 'light';

export interface ThemeDefinition {
  id: string;
  name: string;
  tagline: string;
  mode: ThemeMode;
  swatches: readonly [string, string, string, string];
  vars: Record<string, string>;
}

const STORAGE_KEY = 'kjl-airport-theme-id-v1';
export const DEFAULT_THEME_ID = 'architect-light';

export const BUILTIN_THEMES: readonly ThemeDefinition[] = [
  {
    id: 'architect-light',
    name: 'Architectural CAD',
    tagline: 'Clair haute netteté · Bureau d’études',
    mode: 'light',
    swatches: ['#F3F6FA', '#FFFFFF', '#0284C7', '#0F172A'],
    vars: {
      '--canvas-bg': '#F2F5F9',
      '--canvas-grid': 'rgba(71, 85, 105, 0.14)',
      '--canvas-grid-major': 'rgba(2, 132, 199, 0.16)',
      '--surface-0': '#FFFFFF',
      '--surface-1': '#F7F9FC',
      '--surface-2': '#EDF1F7',
      '--surface-glass': 'rgba(255, 255, 255, 0.90)',
      '--border-hairline': '#E2E8F0',
      '--border-strong': '#CBD5E1',
      '--ink-primary': '#0F172A',
      '--ink-secondary': '#475569',
      '--ink-muted': '#64748B',
      '--accent': '#0284C7',
      '--accent-hover': '#0369A1',
      '--accent-soft': 'rgba(2, 132, 199, 0.10)',
      '--accent-secondary': '#0D9488',
    },
  },
  {
    id: 'vellum-studio',
    name: 'Drafting Vellum',
    tagline: 'Clair apaisé · Planche technique',
    mode: 'light',
    swatches: ['#F4F3EF', '#FCFBF8', '#0F766E', '#1E293B'],
    vars: {
      '--canvas-bg': '#F3F2EE',
      '--canvas-grid': 'rgba(71, 85, 105, 0.13)',
      '--canvas-grid-major': 'rgba(15, 118, 110, 0.16)',
      '--surface-0': '#FCFBF8',
      '--surface-1': '#F5F4F0',
      '--surface-2': '#EAE8E2',
      '--surface-glass': 'rgba(252, 251, 248, 0.90)',
      '--border-hairline': '#E0DDD5',
      '--border-strong': '#CBC6BA',
      '--ink-primary': '#1C1917',
      '--ink-secondary': '#57534E',
      '--ink-muted': '#78716C',
      '--accent': '#0F766E',
      '--accent-hover': '#115E59',
      '--accent-soft': 'rgba(15, 118, 110, 0.11)',
      '--accent-secondary': '#B45309',
    },
  },
  {
    id: 'high-contrast',
    name: 'Tarmac Daylight',
    tagline: 'Clair contraste maximal · Export',
    mode: 'light',
    swatches: ['#FFFFFF', '#F1F5F9', '#1D4ED8', '#020617'],
    vars: {
      '--canvas-bg': '#F8FAFC',
      '--canvas-grid': 'rgba(15, 23, 42, 0.16)',
      '--canvas-grid-major': 'rgba(29, 78, 216, 0.22)',
      '--surface-0': '#FFFFFF',
      '--surface-1': '#F1F5F9',
      '--surface-2': '#E2E8F0',
      '--surface-glass': 'rgba(255, 255, 255, 0.95)',
      '--border-hairline': '#CBD5E1',
      '--border-strong': '#94A3B8',
      '--ink-primary': '#020617',
      '--ink-secondary': '#334155',
      '--ink-muted': '#475569',
      '--accent': '#1D4ED8',
      '--accent-hover': '#1E40AF',
      '--accent-soft': 'rgba(29, 78, 216, 0.10)',
      '--accent-secondary': '#047857',
    },
  },
  {
    id: 'obsidian-cad',
    name: 'Obsidian CAD',
    tagline: 'Sombre signature KJL · Cyan & Acier',
    mode: 'dark',
    swatches: ['#070C16', '#0E1728', '#38BDF8', '#2DD4BF'],
    vars: {
      '--canvas-bg': '#070C16',
      '--canvas-grid': 'rgba(148, 163, 184, 0.09)',
      '--canvas-grid-major': 'rgba(56, 189, 248, 0.16)',
      '--surface-0': '#0D1423',
      '--surface-1': '#121C30',
      '--surface-2': '#18243E',
      '--surface-glass': 'rgba(13, 20, 35, 0.88)',
      '--border-hairline': 'rgba(148, 163, 184, 0.14)',
      '--border-strong': 'rgba(148, 163, 184, 0.26)',
      '--ink-primary': '#F1F5F9',
      '--ink-secondary': '#CBD5E1',
      '--ink-muted': '#8CA0BA',
      '--accent': '#38BDF8',
      '--accent-hover': '#7DD3FC',
      '--accent-soft': 'rgba(56, 189, 248, 0.14)',
      '--accent-secondary': '#2DD4BF',
    },
  },
  {
    id: 'control-tower',
    name: 'Control Tower Ops',
    tagline: 'Sombre nocturne · Ambre aviation',
    mode: 'dark',
    swatches: ['#0A0D12', '#131822', '#F59E0B', '#10B981'],
    vars: {
      '--canvas-bg': '#090C11',
      '--canvas-grid': 'rgba(245, 158, 11, 0.07)',
      '--canvas-grid-major': 'rgba(245, 158, 11, 0.15)',
      '--surface-0': '#11161F',
      '--surface-1': '#171E2A',
      '--surface-2': '#1F2837',
      '--surface-glass': 'rgba(17, 22, 31, 0.90)',
      '--border-hairline': 'rgba(148, 163, 184, 0.13)',
      '--border-strong': 'rgba(245, 158, 11, 0.28)',
      '--ink-primary': '#F8FAFC',
      '--ink-secondary': '#CBD5E1',
      '--ink-muted': '#94A3B8',
      '--accent': '#F59E0B',
      '--accent-hover': '#FBBF24',
      '--accent-soft': 'rgba(245, 158, 11, 0.14)',
      '--accent-secondary': '#10B981',
    },
  },
  {
    id: 'nordic-blueprint',
    name: 'Aviation Blueprint',
    tagline: 'Sombre bleu profond · Plan d’ingénierie',
    mode: 'dark',
    swatches: ['#061326', '#0B1F3A', '#60A5FA', '#34D399'],
    vars: {
      '--canvas-bg': '#061326',
      '--canvas-grid': 'rgba(147, 197, 253, 0.10)',
      '--canvas-grid-major': 'rgba(96, 165, 250, 0.22)',
      '--surface-0': '#0A1A33',
      '--surface-1': '#0F2444',
      '--surface-2': '#153058',
      '--surface-glass': 'rgba(10, 26, 51, 0.90)',
      '--border-hairline': 'rgba(147, 197, 253, 0.15)',
      '--border-strong': 'rgba(147, 197, 253, 0.30)',
      '--ink-primary': '#EFF6FF',
      '--ink-secondary': '#BFDBFE',
      '--ink-muted': '#93B4DC',
      '--accent': '#60A5FA',
      '--accent-hover': '#93C5FD',
      '--accent-soft': 'rgba(96, 165, 250, 0.16)',
      '--accent-secondary': '#34D399',
    },
  },
  {
    id: 'aurora-studio',
    name: 'Aurora Studio',
    tagline: 'Sombre premium · Indigo & Cyan signature KJL v2',
    mode: 'dark',
    swatches: ['#0B0F1E', '#141B31', '#818CF8', '#22D3EE'],
    vars: {
      '--canvas-bg': '#0B0F1E',
      '--canvas-grid': 'rgba(129, 140, 248, 0.10)',
      '--canvas-grid-major': 'rgba(34, 211, 238, 0.18)',
      '--surface-0': '#121A2E',
      '--surface-1': '#16203A',
      '--surface-2': '#1D2947',
      '--surface-glass': 'rgba(18, 26, 46, 0.82)',
      '--border-hairline': 'rgba(165, 180, 252, 0.16)',
      '--border-strong': 'rgba(165, 180, 252, 0.32)',
      '--ink-primary': '#EEF2FF',
      '--ink-secondary': '#C7D2FE',
      '--ink-muted': '#93A4D4',
      '--accent': '#818CF8',
      '--accent-hover': '#A5B4FC',
      '--accent-soft': 'rgba(129, 140, 248, 0.16)',
      '--accent-secondary': '#22D3EE',
    },
  },
];

export function getThemeById(id?: string): ThemeDefinition {
  return BUILTIN_THEMES.find((t) => t.id === id) || BUILTIN_THEMES[0];
}

export function loadSavedThemeId(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && BUILTIN_THEMES.some((t) => t.id === saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_THEME_ID;
}

export function applyTheme(themeId: string): ThemeDefinition {
  const theme = getThemeById(themeId);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  root.classList.toggle('dark', theme.mode === 'dark');
  root.dataset.theme = theme.id;
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
  } catch {
    // ignore
  }
  return theme;
}
