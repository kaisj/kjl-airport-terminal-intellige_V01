import { BookOpen, Compass, Keyboard, PlugZap, X } from 'lucide-react';
import type { AppLanguage, ModuleId } from '../schema/types';
import { modLabel } from '../i18n';

interface HelpCenterProps {
  open: boolean;
  onClose: () => void;
  activeModule: ModuleId;
  onStartTour: () => void;
  lang: AppLanguage;
}

const MODULE_GUIDES: Partial<Record<ModuleId, { fr: string[]; en: string[] }>> = {
  overview: {
    fr: [
      'Consultez les indicateurs clés en temps réel (flux passagers, charge BHS, surface totale, avancement chantier pondéré).',
      'Cliquez sur une carte métier pour ouvrir directement le module correspondant ou lancez la visite guidée.',
      'Activez le basculement AutoCAD temps réel depuis le bouton Bridge en haut à droite.',
    ],
    en: [
      'Monitor key real-time indicators (passenger flows, BHS load, total floor area, weighted construction progress).',
      'Select any domain card to open the corresponding workspace module or launch the interactive tour.',
      'Use the Bridge switcher in the top bar to connect or simulate real-time AutoCAD sessions.',
    ],
  },
  plans: {
    fr: [
      'Le bridge démarre automatiquement avec npm run dev sur le port dynamique de l’application (REST + WebSocket).',
      'Scannez les instances locales (ports 5280–5295) ou activez DEMO SIMULATION pour tester le basculement multi-versions.',
      'Importez des fichiers DXF multi-niveaux (un par étage ou découpés par calques) sans jamais altérer le DWG d’origine.',
    ],
    en: [
      'The bridge starts automatically with npm run dev on the dynamic app port (REST + WebSocket).',
      'Scan local loopback ports (5280–5295) or enable DEMO SIMULATION to test multi-version switching.',
      'Import multi-level DXF files without ever modifying the source DWG.',
    ],
  },
  zoning: {
    fr: [
      'Sélectionnez plusieurs zones (Shift + clic) pour les fusionner logiquement sans modifier la géométrie AutoCAD.',
      'Utilisez la classification automatique pour affecter les catégories aéroportuaires Landside, Airside, Ops et BHS.',
      'Contrôlez les zones non classées ou superposées via le Centre QA dans la barre supérieure.',
    ],
    en: [
      'Multi-select zones (Shift + click) to logically merge them without altering AutoCAD geometry.',
      'Use auto-classification to assign Landside, Airside, Ops, and BHS categories.',
      'Review unclassified or overlapping zones via the QA Validation Center in the top bar.',
    ],
  },
  bhs: {
    fr: [
      'Choisissez un équipement dans le catalogue (19 types : convoyeurs, rayons X, tri, EBS, carrousels) et implantez-le sur le plan.',
      'Les capacités constructeur ne sont jamais inventées : renseignez vos débits réels dans l’inspecteur à droite.',
      'Surveillez les goulets d’étranglement et équipements hors service (HS) dans Analytics.',
    ],
    en: [
      'Pick any of the 19 equipment types from the BHS catalog and place it directly onto the plan.',
      'Manufacturer capacities are never fabricated: enter real throughput values in the right inspector.',
      'Track bottlenecks and blocked equipment inside the Analytics dashboard.',
    ],
  },
  analytics: {
    fr: [
      'Basculez la lecture temps réel pour observer les courbes dynamiques de charge passagers et BHS.',
      'Toutes les estimations affichent explicitement leurs formules, unités et données manquantes.',
      'Comparez deux scénarios opérationnels pour repérer les risques de congestion avant travaux.',
    ],
    en: [
      'Toggle live playback to monitor streaming passenger and BHS load charts.',
      'Every calculation documents its formula, units, and any missing input assumptions.',
      'Compare operational scenarios side by side to detect congestion risks early.',
    ],
  },
};

export function HelpCenter({ open, onClose, activeModule, onStartTour, lang }: HelpCenterProps) {
  if (!open) return null;

  const guide = MODULE_GUIDES[activeModule]?.[lang] ?? (lang === 'fr'
    ? [
        'Utilisez la barre d’outils contextuelle à gauche pour filtrer calques, zones et flux.',
        'Cliquez sur n’importe quel élément du plan SVG pour éditer ses propriétés dans l’inspecteur droit.',
        'La sauvegarde est automatique en local ; exportez en JSON, Excel ou SVG à tout moment.',
      ]
    : [
        'Use the contextual left drawer to filter layers, zones, and flows.',
        'Click any element on the SVG plan to edit its properties in the right inspector.',
        'Changes auto-save locally; export to JSON, Excel, or SVG at any time.',
      ]);

  return (
    <div className="fixed inset-0 z-[85] flex justify-end bg-black/25 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        className="kjl-drawer-in w-full max-w-md h-full studio-surface border-l studio-border shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b studio-border flex items-center justify-between">
          <div>
            <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
              <BookOpen className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Centre d’aide contextuel' : 'Contextual Help Center'}
            </h2>
            <p className="text-[11px] studio-ink-muted mt-0.5">
              {modLabel(activeModule, lang)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-500/10 studio-ink-muted cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Guided Tour CTA */}
          <div className="p-4 rounded-xl border studio-border studio-surface-alt space-y-2.5">
            <div className="font-semibold studio-ink flex items-center gap-2">
              <Compass className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Visite guidée interactive' : 'Interactive Guided Tour'}
            </div>
            <p className="text-[11.5px] studio-ink-2 leading-relaxed">
              {lang === 'fr'
                ? 'Parcourez en 6 étapes les commandes principales : bridge AutoCAD, thèmes, calques, simulation animée et tableau de bord temps réel.'
                : 'Walk through the 6 core workflows: AutoCAD bridge, themes, layers, animated flows, and real-time analytics.'}
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
                onStartTour();
              }}
              className="px-3.5 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {lang === 'fr' ? 'Démarrer la visite guidée' : 'Start Guided Tour'}
            </button>
          </div>

          {/* Active Module Guide */}
          <div className="space-y-2.5">
            <h3 className="font-semibold studio-ink text-xs">
              {lang === 'fr' ? `Guide du module : ${modLabel(activeModule, lang)}` : `Module Guide: ${modLabel(activeModule, lang)}`}
            </h3>
            <ol className="space-y-2">
              {guide.map((step, i) => (
                <li key={i} className="flex items-start gap-2.5 p-2.5 rounded-lg studio-surface-alt border studio-border">
                  <span
                    className="w-5 h-5 rounded-md text-[10.5px] font-mono font-bold text-white flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    {i + 1}
                  </span>
                  <span className="text-[11.5px] studio-ink-2 leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>

          {/* Bridge Setup Quick Notes */}
          <div className="space-y-2">
            <h3 className="font-semibold studio-ink text-xs flex items-center gap-1.5">
              <PlugZap className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Bridge AutoCAD & Port dynamique' : 'AutoCAD Bridge & Dynamic Port'}
            </h3>
            <div className="p-3 rounded-lg studio-surface-alt border studio-border space-y-1.5 text-[11px] studio-ink-2 leading-relaxed">
              <p>
                {lang === 'fr'
                  ? 'Le serveur Node/Express + WebSocket démarre automatiquement avec npm run dev sur le port dynamique de l’application.'
                  : 'The Express + WebSocket bridge hub launches automatically with npm run dev on the dynamic app port.'}
              </p>
              <p className="font-mono text-[10.5px] studio-ink">
                Windows : scripts/deploy-bridge.bat → NETLOAD → STARTDASHBOARD
              </p>
              <p>
                {lang === 'fr'
                  ? 'Compatibilité cible : AutoCAD 2015–2024 (net45–net48), 2025–2026 (net8.0-windows), 2027 (net10.0-windows).'
                  : 'Target support: AutoCAD 2015–2024 (net45–net48), 2025–2026 (net8.0-windows), 2027 (net10.0-windows).'}
              </p>
            </div>
          </div>

          {/* Keyboard Shortcuts */}
          <div className="space-y-2">
            <h3 className="font-semibold studio-ink text-xs flex items-center gap-1.5">
              <Keyboard className="w-3.5 h-3.5 studio-ink-muted" />
              {lang === 'fr' ? 'Raccourcis clavier' : 'Keyboard Shortcuts'}
            </h3>
            <div className="divide-y studio-border border studio-border rounded-lg overflow-hidden text-[11px]">
              {[
                { key: 'Ctrl + Z / Y', desc: lang === 'fr' ? 'Annuler / Rétablir' : 'Undo / Redo' },
                { key: 'Shift + Clic', desc: lang === 'fr' ? 'Sélection multiple de zones' : 'Multi-select zones' },
                { key: 'Tab / Maj+Tab', desc: lang === 'fr' ? 'Basculer la sélection entre objets superposés (plusieurs couches au même point)' : 'Cycle selection between stacked objects (several layers at the same point)' },
                { key: lang === 'fr' ? 'Glisser (fond ou outil Fenêtre)' : 'Drag (background or Window tool)', desc: lang === 'fr' ? 'Fenêtre de sélection : gauche→droite = inclus (bleu), droite→gauche = croisement (vert) · Maj = ajouter' : 'Selection window: left→right = inside (blue), right→left = crossing (green) · Shift = add' },
                { key: 'Ctrl+A', desc: lang === 'fr' ? 'Tout sélectionner sur le niveau actif' : 'Select all on the active level' },
                { key: lang === 'fr' ? 'Case « Déplacer zones » (barre supérieure)' : '"Move zones" checkbox (top bar)', desc: lang === 'fr' ? 'Désactivée : les zones/nœuds ne se déplacent plus à la souris (positions verrouillées, sélections inchangées)' : 'Off: zones/nodes no longer move with the mouse (positions locked, selection unchanged)' },
                { key: lang === 'fr' ? 'Case « Accrochage » (barre supérieure) · touche S' : '"Snap" checkbox (top bar) · S key', desc: lang === 'fr' ? 'Active/désactive l’accrochage aux éléments du dessin (extrémités, milieux, intersections, sur un trait, nœuds, grille) — pour le tracé et pour l’édition des poignées au double-clic ; modes, grille, ouverture et profils se configurent dans Paramètres & Normes' : 'Toggles snapping to drawing elements (endpoints, midpoints, intersections, on-edge, nodes, grid) — for drawing and double-click handle editing; modes, grid, aperture and profiles are configured in Settings & Standards' },
                { key: lang === 'fr' ? 'Double-clic zone / flux' : 'Double-click zone / flow', desc: lang === 'fr' ? 'Édition de sommets : glisser un coin modifie les dimensions, milieu de côté = ajouter un sommet, Alt+clic = supprimer · Échap = terminer' : 'Vertex editing: drag a corner to reshape, edge midpoint = add vertex, Alt+click = delete · Esc = done' },
                { key: lang === 'fr' ? 'Clic droit pendant un tracé' : 'Right-click while drawing', desc: lang === 'fr' ? 'Termine le tracé en cours (polygone, flux ou rectangle), comme Entrée — le menu contextuel du navigateur est masqué sur le plan' : 'Finishes the current draft (polygon, flow or rectangle), like Enter — the browser context menu is suppressed on the plan' },
                { key: 'Molette', desc: lang === 'fr' ? 'Zoom fluide sur le plan SVG' : 'Smooth SVG zoom' },
                { key: 'Échap', desc: lang === 'fr' ? 'Fermer les fenêtres / menus' : 'Close popovers & modals' },
              ].map((s) => (
                <div key={s.key} className="px-3 py-2 flex items-center justify-between studio-surface-alt">
                  <span className="studio-ink-2">{s.desc}</span>
                  <kbd className="px-1.5 py-0.5 rounded border studio-border studio-surface font-mono text-[10px] studio-ink">
                    {s.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
