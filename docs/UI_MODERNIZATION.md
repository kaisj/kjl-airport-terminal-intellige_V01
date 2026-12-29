# Modernisation UI — Design System v2 « Aurora »

Refonte visuelle complète (2026-12-29) **sans aucun changement de logique** :
mêmes handlers, mêmes `data-testid`, mêmes props. Tout repose sur
`src/index.css` (tokens dérivés des variables de thème) + des classes
d'appoint `kjl-*` appliquées dans le chrome.

## Principes

1. **Dérivé des thèmes** — le gradient signature se calcule depuis
   `--accent` / `--accent-hover` / `--accent-secondary` :
   `linear-gradient(135deg, var(--accent-hover), var(--accent) 52%, var(--accent-secondary) 118%)`.
   Les 7 thèmes (dont le nouveau **Aurora Studio**, indigo/cyan) en profitent
   sans duplication dans `ThemeRegistry`.
2. **Cascade layers** — les classes du design system sont dans
   `@layer components` : les utilities Tailwind (`shadow-2xl`,
   `transition-all`…) gardent la priorité quand elles sont présentes.
   Les `@keyframes` restent hors layer.
3. **Compositor-only** — animations en `opacity`/`transform` uniquement,
   easings spring (`cubic-bezier(0.22,1,0.36,1)` / pop `0.34,1.4,0.4,1`),
   durées 180–320 ms. `prefers-reduced-motion` désactive tout (y compris
   le press tactile et les hovers lift).
4. **Gradient layering** — `.kjl-seg-active` / `.kjl-btn-primary` posent un
   `background-image` qui se superpose aux `background-color` utilities
   existants : les états actifs historiques continuent de fonctionner.

## Tokens (`:root` / `.dark`, surchargés par les thèmes)

| Token | Usage |
|---|---|
| `--accent-gradient` | boutons primaires, segmented actifs, brand mark, rail bar |
| `--kjl-on-accent` | texte/icône sur gradient (blanc clair / navy sur sombre) |
| `--kjl-shadow-1/2/3` | élévation surfaces → popovers → modales |
| `--kjl-glow` | halo accent des contrôles actifs/survolés |
| `--kjl-highlight` | reflet supérieur `inset` des cartes/verre |
| `--kjl-ease-spring` / `--kjl-ease-pop` | easings partagés |

## Classes composants

| Classe | Rôle |
|---|---|
| `.kjl-btn .kjl-btn-primary` | CTA gradient + shine sweep au survol + ripple JS (`main.tsx`) |
| `.kjl-btn .kjl-btn-secondary` | neutre bordure hairline, survol accent-soft |
| `.kjl-btn .kjl-btn-ghost` / `.kjl-btn-danger` | ghost / destructif dégradé rose |
| `.kjl-lift` | survol icon-buttons : translateY(-1px) + glow |
| `.kjl-glow-hover` | bordure accent + halo au survol (sélecteurs, menus) |
| `.kjl-card` / `.kjl-card-hover` | cartes surélevées au survol (dashboard) |
| `.kjl-toggle-chip` | labels checkbox : état coché via `:has(input:checked)` |
| `.kjl-seg-active` / `.kjl-glow-active` | états actifs segmented/badges |
| `.kjl-brand-mark` | logo gradient animé au survol |
| `.kjl-rail-bar` | indicateur vertical animé du module actif (rail) |
| `.kjl-toast-card` | toasts : blur + ombre portée + glissement au survol |
| `.kjl-alert-pulse` | pulsation douce du bouton validation critique |
| `.kjl-shimmer` / `.kjl-progress-fill` | balayage lumineux (skeletons, barres de progression) |
| `.kjl-chip` | badge pill accent-soft |

## Animations d'entrée

- `.kjl-view-enter` — vues (fade + slide + micro-scale spring)
- `.kjl-popover-in` — menus/popovers (scale pop, origine haut-centre)
- `.kjl-modal-in` + `.kjl-backdrop-in` — modales import/projet/audit
- `.kjl-drawer-in` / `-left` / `-bottom` — inspecteur, panneau gauche, validation
- `.kjl-float-in` — barres flottantes du canvas (dock, presets, timeline, légende)
- `.kjl-stagger > *` — entrées décalées des grilles (KPI, modules dashboard)

## Effets globaux automatiques

- `button:active` → press tactile `scale(0.965)` (compose avec les
  `translate`/`scale` Tailwind v4, propriétés séparées)
- `:focus-visible` → anneau accent 2 px (accessibilité clavier)
- `.studio-surface` / `.studio-glass` → élévation + highlight ;
  `.studio-glass` est depuis la v2.2 un conteneur **biseauté opaque**
  (plus de flou ni de translucidité nulle part dans l'interface)
- `button.studio-surface:hover` → lift léger des lignes/boutons surface
- Fond ambiant aurora (radial accents) derrière le chrome
- Scrollbars affinées teintées accent ; `::selection` accent ;
  `accent-color` natif sur range/checkbox ; inputs `.studio-input` avec
  anneau de focus lumineux

## Utilisation

```tsx
<button className="kjl-btn kjl-btn-primary px-4 py-2 rounded-lg ...">Importer</button>
<button className="kjl-btn kjl-btn-secondary ...">Annuler</button>
<div className="kjl-stagger grid ...">…cartes…</div>
```

Le ripple est installé une seule fois dans `src/main.tsx`
(`installKjlRipple`, inactif si `prefers-reduced-motion`).

## v2.2 — Biseautage 3D (remplace le verre dépoli, retiré sur demande)

L'effet « verre » (flou d'arrière-plan, translucidité, reflet balayé) de la
v2.1 a été **intégralement retiré** : aucun `backdrop-filter`/`backdrop-blur`
ne subsiste dans `src/`. À la place, un **biseautage 3D taillé** avec ombres
légères :

- **`.kjl-bevel`** — conteneur biseauté : face en dégradé subtil (claire en
  haut à gauche → plus sombre en bas à droite), arêtes internes
  `--kjl-bevel-light` / `--kjl-bevel-shade`, ombre extérieure légère
  (`--kjl-shadow-1`). Top bar, rail, drawers, popovers, modales, toasts,
  panneaux flottants du canvas.
  *La classe historique `.studio-glass` (utilisée partout) a la même
  définition biseautée opaque — le nom est conservé pour éviter un churn,
  l'effet verre, lui, a disparu.*
- **`.kjl-bevel-card`** — carte biseautée + **cadre dégradé 1 px en relief**
  (clair haut-gauche → ombre bas-droite, masque en anneau). Cartes KPI/modules
  du dashboard, panneaux de modales, timeline et légende canvas.
  ⚠️ `overflow: hidden` : ne pas l'appliquer sur un conteneur dont un popover
  sortant doit dépasser (ex. menu presets → `.kjl-bevel` simple).
- **`.kjl-bevel-btn`** — petit bouton biseauté : face dégradée verticale,
  pression enfoncée (ombre interne inversée). Toggles de panneaux, projet,
  scénario, aide, langue, thème, undo/redo, chips Accrochage/Déplacer.
- **`.kjl-btn-3d`** — bouton physique à **tranche douce** : `0 3px 0` au
  repos qui **s'écrase au clic** (`translateY(2px)`, tranche `0 1px 0`),
  ombres légères. CTA primaires des modales, dashboard, écran d'erreur.
- États actifs **segmented/rail/brand** : profondeur interne biseautée +
  ombre légère.
- **Tilt 3D** conservé (`installKjlTilt`, cartes `[data-kjl-tilt]` du
  dashboard) : il ne dépend pas du verre.

## Validation

- `npm run lint` propre · **232/232 tests** · `npm run build` OK
- Aucun handler, `data-testid` ou prop modifié.
