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
    swatches: ['#050A14', '#142038', '#38BDF8', '#2DD4BF'],
    vars: {
      '--canvas-bg': '#050A14',
      '--canvas-grid': 'rgba(148, 163, 184, 0.14)',
      '--canvas-grid-major': 'rgba(56, 189, 248, 0.24)',
      '--surface-0': '#0D1526',
      '--surface-1': '#142038',
      '--surface-2': '#1C2B4A',
      '--surface-glass': 'rgba(13, 21, 38, 0.92)',
      '--border-hairline': 'rgba(148, 163, 184, 0.24)',
      '--border-strong': 'rgba(148, 163, 184, 0.40)',
      '--ink-primary': '#F8FAFC',
      '--ink-secondary': '#DCE5F2',
      '--ink-muted': '#A8B9D0',
      '--accent': '#38BDF8',
      '--accent-hover': '#7DD3FC',
      '--accent-soft': 'rgba(56, 189, 248, 0.18)',
      '--accent-secondary': '#2DD4BF',
    },
  },
  {
    id: 'control-tower',
    name: 'Control Tower Ops',
    tagline: 'Sombre nocturne · Ambre aviation',
    mode: 'dark',
    swatches: ['#070A0F', '#182130', '#F59E0B', '#10B981'],
    vars: {
      '--canvas-bg': '#070A0F',
      '--canvas-grid': 'rgba(245, 158, 11, 0.11)',
      '--canvas-grid-major': 'rgba(245, 158, 11, 0.22)',
      '--surface-0': '#111722',
      '--surface-1': '#182130',
      '--surface-2': '#222E42',
      '--surface-glass': 'rgba(17, 23, 34, 0.92)',
      '--border-hairline': 'rgba(148, 163, 184, 0.24)',
      '--border-strong': 'rgba(245, 158, 11, 0.40)',
      '--ink-primary': '#F8FAFC',
      '--ink-secondary': '#E2E8F0',
      '--ink-muted': '#ACB8C8',
      '--accent': '#F59E0B',
      '--accent-hover': '#FBBF24',
      '--accent-soft': 'rgba(245, 158, 11, 0.18)',
      '--accent-secondary': '#10B981',
    },
  },
  {
    id: 'nordic-blueprint',
    name: 'Aviation Blueprint',
    tagline: 'Sombre bleu profond · Plan d’ingénierie',
    mode: 'dark',
    swatches: ['#051022', '#11294E', '#60A5FA', '#34D399'],
    vars: {
      '--canvas-bg': '#051022',
      '--canvas-grid': 'rgba(147, 197, 253, 0.15)',
      '--canvas-grid-major': 'rgba(96, 165, 250, 0.28)',
      '--surface-0': '#0A1C38',
      '--surface-1': '#11294E',
      '--surface-2': '#183766',
      '--surface-glass': 'rgba(10, 28, 56, 0.92)',
      '--border-hairline': 'rgba(147, 197, 253, 0.26)',
      '--border-strong': 'rgba(147, 197, 253, 0.44)',
      '--ink-primary': '#F4F8FF',
      '--ink-secondary': '#D6E7FF',
      '--ink-muted': '#ABC4E6',
      '--accent': '#60A5FA',
      '--accent-hover': '#93C5FD',
      '--accent-soft': 'rgba(96, 165, 250, 0.20)',
      '--accent-secondary': '#34D399',
    },
  },
  {
    id: 'aurora-studio',
    name: 'Aurora Studio',
    tagline: 'Sombre premium · Indigo & Cyan signature KJL v2',
    mode: 'dark',
    swatches: ['#080C1A', '#182442', '#818CF8', '#22D3EE'],
    vars: {
      '--canvas-bg': '#080C1A',
      '--canvas-grid': 'rgba(129, 140, 248, 0.15)',
      '--canvas-grid-major': 'rgba(34, 211, 238, 0.24)',
      '--surface-0': '#111A30',
      '--surface-1': '#182442',
      '--surface-2': '#213056',
      '--surface-glass': 'rgba(17, 26, 48, 0.90)',
      '--border-hairline': 'rgba(165, 180, 252, 0.26)',
      '--border-strong': 'rgba(165, 180, 252, 0.44)',
      '--ink-primary': '#F5F7FF',
      '--ink-secondary': '#DDE3FF',
      '--ink-muted': '#B0BCE0',
      '--accent': '#818CF8',
      '--accent-hover': '#A5B4FC',
      '--accent-soft': 'rgba(129, 140, 248, 0.20)',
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
