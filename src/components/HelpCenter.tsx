import { BookOpen, Compass, DoorOpen, Keyboard, PlugZap, X } from 'lucide-react';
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
      'TopoTwin — Couverture exacte : dans le panneau de gauche, ouvrez le menu déroulant au-dessus de la liste des zones (ou bouton « Vues » en haut à droite du plan → Symbologie) et choisissez « Couverture TopoTwin (exact) ». Rouge = recouvrement exact en m² (empreinte hachurée), sarcelle = frontière partagée, vert = couverture saine. Le bouton « Vues » n’existe que lorsqu’un plan est affiché.',
      'Ouvertures détectées (tirets ambre sur le plan) : un segment, un flux tracé, un nœud CHECKPOINT/GATE/DOOR — ou un bloc CAD nommé Door/Porte importé — franchit ou est posé sur une frontière partagée. Un mur commun seul ne crée jamais de porte. Les dimensions écrites dans le nom du bloc (ex. 2400x2400) deviennent la largeur proposée.',
      'Enregistrez-les via Rapports → panneau TopoTwin → « Enregistrer les ouvertures détectées » (annulable par Ctrl+Z, sans doublon si vous cliquez deux fois).',
      'Cliquez une ouverture enregistrée sur le plan (symbologie Couverture) pour l’éditer dans l’inspecteur à droite : type (porte, sas, checkpoint…), largeur libre (vide = non renseignée, jamais inventée), état, direction, badge requis.',
      'Alertes QA : frontière restreinte/public sans ouverture contrôlée, ouverture à plus de 0,5 m de sa frontière, largeur insuffisante. Guide complet : section TopoTwin ci-dessous et fichier TopoTwin.md du dépôt.',
    ],
    en: [
      'Multi-select zones (Shift + click) to logically merge them without altering AutoCAD geometry.',
      'Use auto-classification to assign Landside, Airside, Ops, and BHS categories.',
      'Review unclassified or overlapping zones via the QA Validation Center in the top bar.',
      'TopoTwin — Exact Coverage: in the left panel, open the dropdown above the zone list (or the "Views" button at the top-right of the plan → Symbology) and select "TopoTwin Coverage (exact)". Red = exact overlap in m² (hatched footprint), teal = shared boundary, green = clean coverage. The Views button only exists while a plan is displayed.',
      'Detected openings (amber dashes on the plan): a segment, a drawn flow, a CHECKPOINT/GATE/DOOR node — or an imported CAD block named Door/Porte — crosses or sits on a shared boundary. A shared wall alone never creates a door. Dimensions written in the block name (e.g. 2400x2400) become the proposed width.',
      'Register them via Reports → TopoTwin panel → "Register detected openings" (undoable with Ctrl+Z, idempotent).',
      'Click a registered opening on the plan (Coverage symbology) to edit it in the right inspector: type (door, airlock, checkpoint…), clear width (empty = not set, never invented), state, direction, required badge.',
      'QA alerts: restricted/public boundary without a controlled opening, opening more than 0.5 m off its boundary, insufficient width. Full guide: TopoTwin section below and the TopoTwin.md file in the repository.',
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
    <div className="kjl-backdrop-in fixed inset-0 z-[85] flex justify-end bg-black/25 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        className="kjl-drawer-in kjl-glass w-full max-w-md h-full studio-surface border-l studio-border shadow-2xl flex flex-col"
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

          {/* TopoTwin & Openings — contextual help (Zoning module only) */}
          {activeModule === 'zoning' && (
            <div className="space-y-2">
              <h3 className="font-semibold studio-ink text-xs flex items-center gap-1.5">
                <DoorOpen className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                {lang === 'fr' ? 'TopoTwin & Ouvertures (portes / sas)' : 'TopoTwin & Openings (doors / airlocks)'}
              </h3>
              <div className="p-3 rounded-lg studio-surface-alt border studio-border space-y-2.5 text-[11px] studio-ink-2 leading-relaxed">
                <p>
                  <strong className="studio-ink">{lang === 'fr' ? 'Activer la Couverture TopoTwin :' : 'Enable TopoTwin Coverage:'}</strong>{' '}
                  {lang === 'fr'
                    ? 'module Zonage → panneau de gauche, menu déroulant au-dessus des zones → « Couverture TopoTwin (exact) » — ou sur le plan : bouton « Vues » (haut à droite) → Symbologie → même choix. Sans plan affiché (tableau de bord, Rapports…), le bouton « Vues » n’apparaît pas : c’est normal.'
                    : 'Zoning module → left panel, dropdown above the zone list → "TopoTwin Coverage (exact)" — or on the plan: "Views" button (top right) → Symbology → same choice. With no plan displayed (dashboard, Reports…), the Views button is absent: that is expected.'}
                </p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px]">
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-red-600/70 border border-red-700" />{lang === 'fr' ? 'Recouvrement exact (m²)' : 'Exact overlap (m²)'}</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-[3px] bg-teal-700/70 border border-teal-800" />{lang === 'fr' ? 'Frontière partagée' : 'Shared boundary'}</span>
                  <span className="inline-flex items-center gap-1"><span className="w-3 border-t-2 border-dashed border-amber-500" />{lang === 'fr' ? 'Ouverture détectée' : 'Detected opening'}</span>
                  <span>{lang === 'fr' ? 'Pose manuelle : bouton « Ouverture » (barre du plan) puis clic sur une frontière turquoise — l’ouverture est créée exactement à l’endroit cliqué, ou sélectionnée si elle existe déjà à < 1 m.' : 'Manual placement: "Opening" button (plan toolbar) then click a teal boundary — the opening is created exactly where you clicked, or selected if one already exists within 1 m.'}</span>
                  <span>{lang === 'fr' ? 'Blocs CAD : à l’import, les blocs Door/Porte (INSERT) accrochés à une frontière deviennent des ouvertures détectées ; les dimensions du nom (2400x2400, 90x210…) sont interprétées automatiquement.' : 'CAD blocks: on import, Door/Porte blocks (INSERT) snapped to a boundary become detected openings; dimensions in the name (2400x2400, 90x210…) are parsed automatically.'}</span>
                  <span>{lang === 'fr' ? 'Graphe PMR / évacuation : dans Rapports → TopoTwin, le panneau PMR liste les zones inatteignables en accessibilité (piéton, non fermé, ≥ 0,90 m, ascenseur/rampe), celles sans issue PMR et les passages trop étroits — doublées par les alertes PMR_* en Validation. Il ne se base que sur les ouvertures enregistrées.' : 'PMR / egress graph: in Reports → TopoTwin, the PMR panel lists zones unreachable for accessibility (pedestrian, not closed, ≥ 0.90 m, lift/ramp), those without PMR egress, and too-narrow passages — mirrored by PMR_* alerts in Validation. It only uses registered openings.'}</span>
                  <span className="inline-flex items-center gap-1"><span className="w-3 border-t-[3px] border-teal-600" />{lang === 'fr' ? 'Ouverture enregistrée' : 'Registered opening'}</span>
                  <span className="inline-flex items-center gap-1"><span className="w-3 border-t-[3px] border-red-600" />{lang === 'fr' ? 'Contrôlée (checkpoint/sas)' : 'Controlled (checkpoint/airlock)'}</span>
                </div>
                <p>
                  <strong className="studio-ink">{lang === 'fr' ? 'Workflow ouvertures :' : 'Openings workflow:'}</strong>{' '}
                  {lang === 'fr'
                    ? 'détection → Rapports → panneau TopoTwin → « Enregistrer les ouvertures détectées » → retour au plan (symbologie Couverture) et clic sur le glyphe pour éditer type, largeur libre, état, direction et badge dans l’inspecteur. Une frontière partagée sans franchissement ni nœud de contrôle ne produit aucune porte.'
                    : 'detection → Reports → TopoTwin panel → "Register detected openings" → back to the plan (Coverage symbology) and click the glyph to edit type, clear width, state, direction and badge in the inspector. A shared boundary with no crossing and no checkpoint node produces no door.'}
                </p>
                <p>
                  <strong className="studio-ink">{lang === 'fr' ? 'Alertes QA :' : 'QA alerts:'}</strong>{' '}
                  <span className="font-mono text-[10px]">
                    OVERLAPPING_ZONES · AIRSIDE_BOUNDARY_NO_CONTROLLED_OPENING · OPENING_OFF_BOUNDARY · OPENING_NARROW · OPENING_UNKNOWN_ZONE
                  </span>
                </p>
                <p className="studio-ink-muted">
                  {lang === 'fr'
                    ? 'Guide complet (détails, exports CSV, FAQ, limites) : fichier TopoTwin.md à la racine du dépôt.'
                    : 'Full guide (details, CSV exports, FAQ, limitations): the TopoTwin.md file at the repository root.'}
                </p>
              </div>
            </div>
          )}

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
