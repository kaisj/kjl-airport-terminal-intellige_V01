import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  Car,
  ChevronDown,
  FileDown,
  FileJson,
  FilePlus2,
  FolderKanban,
  FolderOpen,
  GitBranch,
  HardHat,
  HelpCircle,
  Layers,
  LayoutDashboard,
  Lock,
  Luggage,
  Magnet,
  Move,
  PanelLeft,
  PanelRight,
  PlaneLanding,
  PlaneTakeoff,
  Plus,
  Redo2,
  Save,
  Search,
  Settings2,
  Shield,
  Truck,
  Undo2,
  Users,
} from 'lucide-react';
import { GROUP_LABELS, MODULE_NAV, type ModuleNavItem } from '../i18n';
import { getRequiredSecurityBadgeForZone, isAirsideZone, SECURITY_BADGE_META, type SecurityBadgeTier } from '../engines/airsideSecurityEngine';
import type { AirportProject, AppLanguage, Level, ModuleId, Scenario } from '../schema/types';
import type { BridgeSnapshot, InstalledCadVersion, LiveCadSession } from '../services/bridgeClient';
import { CadSessionSwitcher } from './CadSessionSwitcher';
import { ThemePopover } from './ThemePopover';

export function getModuleIcon(id: ModuleId, cls = 'w-4 h-4') {
  switch (id) {
    case 'overview': return <LayoutDashboard className={cls} />;
    case 'plans': return <FolderKanban className={cls} />;
    case 'zoning': return <Layers className={cls} />;
    case 'landside': return <Car className={cls} />;
    case 'airside': return <PlaneTakeoff className={cls} />;
    case 'passenger-flow': return <Users className={cls} />;
    case 'bhs': return <Luggage className={cls} />;
    case 'vehicles': return <Truck className={cls} />;
    case 'scenarios': return <GitBranch className={cls} />;
    case 'animation': return <Activity className={cls} />;
    case 'analytics': return <BarChart3 className={cls} />;
    case 'construction': return <HardHat className={cls} />;
    case 'reports': return <FileDown className={cls} />;
    case 'settings': return <Settings2 className={cls} />;
  }
}

interface TopCommandBarProps {
  project: AirportProject;
  activeLevelId: string;
  onSelectLevel: (id: string) => void;
  onOpenAddLevel: () => void;
  activeScenario: Scenario;
  onSelectScenario: (id: string) => void;
  bridgeSnapshot: BridgeSnapshot | null;
  wsConnected: boolean;
  scanningBridge: boolean;
  switchingSessionId: string | null;
  launchingVersionId: string | null;
  onScanBridge: () => void;
  onToggleBridgeSim: (enabled: boolean) => void;
  onSwitchBridgeSession: (session: LiveCadSession, documentName?: string) => void;
  onLaunchBridgeVersion: (version: InstalledCadVersion) => void;
  onSimulateCadToApp: () => void;
  onOpenPlansManager: () => void;
  onOpenProjectManager: () => void;
  onQuickSaveProject: () => void;
  onExportProjectJson: () => void;
  /** Menu projet → création d'un projet vierge (gestionnaire focalisé). */
  onCreateNewProject: () => void;
  openIssuesCount: number;
  criticalIssuesCount: number;
  onToggleValidation: () => void;
  onToggleHelp: () => void;
  onOpenCommandPalette?: () => void;
  lang: AppLanguage;
  onChangeLang: (l: AppLanguage) => void;
  themeId: string;
  onSelectTheme: (id: string) => void;
  leftOpen: boolean;
  onToggleLeft: () => void;
  rightOpen: boolean;
  onToggleRight: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Case « Déplacer zones » : autorise (ou verrouille) le glisser-déplacer souris des zones/nœuds. */
  mouseMoveEnabled: boolean;
  onChangeMouseMoveEnabled: (enabled: boolean) => void;
  /** Case « Accrochage » : interrupteur maître du système d'accrochage CAD (tracé + édition de poignées). */
  snapEnabled: boolean;
  onChangeSnapEnabled: (enabled: boolean) => void;
  domainFilter: 'ALL' | 'AIRSIDE' | 'LANDSIDE';
  badgeTierFilter?: 'ALL' | SecurityBadgeTier;
  selectedZoneCode?: string;
  selectedZoneCount?: number;
  selectedAirsideCount?: number;
  selectedLandsideCount?: number;
  onToggleDomainFilter: () => void;
  onSetDomainFilter?: (next: 'ALL' | 'AIRSIDE' | 'LANDSIDE') => void;
  onSetBadgeTierFilter?: (next: 'ALL' | SecurityBadgeTier) => void;
}

export function TopCommandBar({
  project, activeLevelId, onSelectLevel, onOpenAddLevel,
  activeScenario, onSelectScenario,
  bridgeSnapshot, wsConnected, scanningBridge, switchingSessionId, launchingVersionId,
  onScanBridge, onToggleBridgeSim, onSwitchBridgeSession, onLaunchBridgeVersion, onSimulateCadToApp, onOpenPlansManager,
  onOpenProjectManager, onQuickSaveProject, onExportProjectJson, onCreateNewProject,
  openIssuesCount, criticalIssuesCount, onToggleValidation, onToggleHelp, onOpenCommandPalette,
  lang, onChangeLang, themeId, onSelectTheme,
  leftOpen, onToggleLeft, rightOpen, onToggleRight,
  canUndo, canRedo, onUndo, onRedo,
  mouseMoveEnabled, onChangeMouseMoveEnabled,
  snapEnabled, onChangeSnapEnabled,
  domainFilter, badgeTierFilter = 'ALL', selectedZoneCode, selectedZoneCount = 0, selectedAirsideCount = 0, selectedLandsideCount = 0,
  onToggleDomainFilter, onSetDomainFilter, onSetBadgeTierFilter,
}: TopCommandBarProps) {
  const [scnMenuOpen, setScnMenuOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const sortedLevels = [...project.levels].sort((a, b) => a.order - b.order);
  const catById = new Map(project.categories.map((c) => [c.id, c]));
  const activeZones = project.zones.filter((z) => z.levelId === activeLevelId);
  let levelAirsideCount = 0;
  let levelLandsideCount = 0;
  const tierCounts: Record<'AIRSIDE_ALPHA' | 'AIRSIDE_BRAVO' | 'AIRSIDE_CHARLIE', number> = {
    AIRSIDE_ALPHA: 0,
    AIRSIDE_BRAVO: 0,
    AIRSIDE_CHARLIE: 0,
  };
  for (const z of activeZones) {
    if (isAirsideZone(z, catById)) levelAirsideCount += 1;
    else levelLandsideCount += 1;
    const t = getRequiredSecurityBadgeForZone(z, catById).tier;
    if (t === 'AIRSIDE_ALPHA' || t === 'AIRSIDE_BRAVO' || t === 'AIRSIDE_CHARLIE') {
      tierCounts[t] += 1;
    }
  }
  const hasMultiSelection = selectedZoneCount > 1;
  const shownTotalCount = hasMultiSelection ? selectedZoneCount : activeZones.length;
  const shownAirsideCount = hasMultiSelection ? selectedAirsideCount : levelAirsideCount;
  const shownLandsideCount = hasMultiSelection ? selectedLandsideCount : levelLandsideCount;

  return (
    <header className="kjl-topbar kjl-bevel h-[52px] shrink-0 border-b studio-border studio-glass px-3.5 flex items-center justify-between gap-2 z-30 relative select-none">
      {/* Left: Brand + Toggle */}
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onToggleLeft}
          title={leftOpen ? (lang === 'fr' ? 'Masquer panneau gauche' : 'Hide left panel') : (lang === 'fr' ? 'Afficher panneau gauche' : 'Show left panel')}
          className={`kjl-lift kjl-bevel-btn p-1.5 rounded-lg border transition-colors cursor-pointer ${leftOpen ? 'studio-border studio-surface-alt studio-ink' : 'border-transparent studio-ink-muted hover:studio-ink'}`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <div
            className="kjl-brand-mark w-7 h-7 rounded-[9px] flex items-center justify-center shrink-0 text-white"
            style={{ color: 'var(--kjl-on-accent)' }}
          >
            <PlaneLanding className="w-3.5 h-3.5" />
          </div>
          <span className="font-display text-[13px] font-bold tracking-tight studio-ink whitespace-nowrap hidden xl:inline">
            KJL Terminal Studio
          </span>
        </div>

        {project.isDemoData && (
          <span className="hidden sm:inline text-[10.5px] font-mono text-amber-600 dark:text-amber-400 whitespace-nowrap">
            · {lang === 'fr' ? 'DÉMO' : 'DEMO'}
          </span>
        )}

        {/* Menu Projet : créer / enregistrer / ouvrir (fichier + bibliothèque locale) */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setProjectMenuOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
            title={`${project.name} — ${lang === 'fr' ? 'Gestion des projets (nouveau, enregistrer, ouvrir)' : 'Project management (new, save, open)'}`}
            className="kjl-glow-hover kjl-bevel-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt studio-ink hover:border-[var(--accent)] transition-colors cursor-pointer max-w-44"
          >
            <FolderKanban className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="text-[11px] font-semibold truncate">{project.name}</span>
            <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${projectMenuOpen ? 'rotate-180' : ''}`} />
          </button>
          {projectMenuOpen && (
            <>
              <button type="button" aria-label={lang === 'fr' ? 'Fermer le menu projet' : 'Close project menu'} className="fixed inset-0 z-10 cursor-default" onClick={() => setProjectMenuOpen(false)} />
              <div role="menu" className="kjl-popover-in kjl-bevel absolute left-0 top-full mt-1.5 z-20 w-72 rounded-2xl border studio-border studio-surface shadow-2xl p-1.5 space-y-0.5">
                <button
                  type="button" role="menuitem"
                  onClick={() => { setProjectMenuOpen(false); onCreateNewProject(); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[11.5px] font-medium studio-ink hover:bg-slate-500/10 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                  <span>
                    {lang === 'fr' ? 'Nouveau projet…' : 'New project…'}
                    <span className="block text-[10px] studio-ink-muted font-normal">{lang === 'fr' ? 'Plan vierge : niveau L0 vide, sans aucun dessin ni zone' : 'Blank plan: empty L0 level, no drawing or zone'}</span>
                  </span>
                </button>
                <button
                  type="button" role="menuitem"
                  onClick={() => { setProjectMenuOpen(false); onOpenProjectManager(); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[11.5px] font-medium studio-ink hover:bg-slate-500/10 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                  <span>
                    {lang === 'fr' ? 'Gestionnaire de projets…' : 'Project manager…'}
                    <span className="block text-[10px] studio-ink-muted font-normal">{lang === 'fr' ? 'Nouveau · bibliothèque locale · fichier .json' : 'New · local library · .json file'}</span>
                  </span>
                </button>
                <button
                  type="button" role="menuitem"
                  onClick={() => { setProjectMenuOpen(false); onQuickSaveProject(); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[11.5px] font-medium studio-ink hover:bg-slate-500/10 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span>
                    {lang === 'fr' ? 'Enregistrer dans la bibliothèque locale' : 'Save to local library'}
                    <span className="block text-[10px] studio-ink-muted font-normal">{lang === 'fr' ? 'Copie nommée du projet en cours (autosave navigateur inclus)' : 'Named copy of the current project (browser autosave included)'}</span>
                  </span>
                </button>
                <button
                  type="button" role="menuitem"
                  onClick={() => { setProjectMenuOpen(false); onExportProjectJson(); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[11.5px] font-medium studio-ink hover:bg-slate-500/10 cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>
                    {lang === 'fr' ? 'Exporter le projet (.json)' : 'Export project (.json)'}
                    <span className="block text-[10px] studio-ink-muted font-normal">{lang === 'fr' ? 'Fichier v2.0 réouvrable ici ou sur un autre poste' : 'v2.0 file, reopenable here or on another workstation'}</span>
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Center: Multi-Level Floor Switcher + Scenario Selector */}
      <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
        <div
          className="inline-flex items-center gap-0.5 p-1 rounded-xl border studio-border studio-surface-alt shrink-0 shadow-inner"
          role="tablist"
          aria-label={lang === 'fr' ? 'Sélecteur de niveau / étage' : 'Floor / level selector'}
        >
          <span className="pl-1.5 pr-1 text-[10px] studio-ink-muted hidden md:inline-flex items-center">
            <Building2 className="w-3 h-3" />
          </span>
          {sortedLevels.map((lv: Level) => {
            const active = lv.id === activeLevelId;
            return (
              <button
                key={lv.id}
                type="button"
                role="tab"
                aria-selected={active}
                title={`${lv.name} (${lv.elevationMeters >= 0 ? '+' : ''}${lv.elevationMeters.toFixed(1)} m)`}
                onClick={() => onSelectLevel(lv.id)}
                className={`kjl-lift px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1 ${
                  active ? 'kjl-seg-active shadow-sm' : 'studio-ink-2 hover:bg-slate-500/10'
                }`}
                style={active ? { backgroundColor: 'var(--accent)' } : undefined}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: active ? '#FFFFFF' : lv.colorHex }} />
                {lv.code}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onOpenAddLevel}
            title={lang === 'fr' ? 'Ajouter un niveau / étage' : 'Add floor / level'}
            className="px-1.5 py-1 rounded-md studio-ink-muted hover:studio-ink hover:bg-slate-500/10 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-4 bg-slate-500/20 mx-0.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => (onSetDomainFilter ? onSetDomainFilter('ALL') : onToggleDomainFilter())}
            aria-pressed={domainFilter === 'ALL'}
            data-testid="domain-filter-btn"
            title={
              lang === 'fr'
                ? hasMultiSelection
                  ? `Tout conserver dans la sélection (${selectedZoneCount} zones)`
                  : selectedZoneCode
                    ? `Afficher toutes les zones (sélection : ${selectedZoneCode})`
                    : `Afficher toutes les zones (${activeZones.length})`
                : hasMultiSelection
                  ? `Keep all selected zones (${selectedZoneCount})`
                  : selectedZoneCode
                    ? `Show all zones (selected: ${selectedZoneCode})`
                    : `Show all zones (${activeZones.length})`
            }
            className={`kjl-lift px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1 ${
              domainFilter === 'ALL'
                ? 'kjl-glow-active bg-slate-800 text-white shadow-sm dark:bg-slate-200 dark:text-slate-950'
                : 'studio-ink-muted hover:studio-ink hover:bg-slate-500/10'
            }`}
          >
            <Shield className="w-3 h-3" />
            <span>{lang === 'fr' ? (hasMultiSelection ? 'Sél.' : 'Tous') : (hasMultiSelection ? 'Sel.' : 'All')}</span>
            <span className={`text-[9.5px] tabular-nums ${domainFilter === 'ALL' ? 'opacity-80' : 'opacity-65'}`}>
              {shownTotalCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => (onSetDomainFilter ? onSetDomainFilter(domainFilter === 'AIRSIDE' ? 'ALL' : 'AIRSIDE') : onToggleDomainFilter())}
            aria-pressed={domainFilter === 'AIRSIDE'}
            data-testid="domain-filter-airside"
            title={
              lang === 'fr'
                ? hasMultiSelection
                  ? `Filtrer la sélection : garder ${shownAirsideCount}/${selectedZoneCount} zone(s) Airside`
                  : `Filtrer les ${shownAirsideCount} zones Airside / restreintes`
                : hasMultiSelection
                  ? `Filter selection: keep ${shownAirsideCount}/${selectedZoneCount} Airside zone(s)`
                  : `Filter ${shownAirsideCount} Airside / restricted zones`
            }
            className={`kjl-lift px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1 ${
              domainFilter === 'AIRSIDE'
                ? 'kjl-glow-active bg-indigo-600 text-white shadow-sm'
                : 'studio-ink-2 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-300'
            }`}
          >
            <PlaneTakeoff className="w-3 h-3 shrink-0" />
            <span className="hidden lg:inline">Airside</span>
            <span className={`text-[9.5px] tabular-nums ${domainFilter === 'AIRSIDE' ? 'text-indigo-100' : 'opacity-65'}`}>
              {shownAirsideCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => (onSetDomainFilter ? onSetDomainFilter(domainFilter === 'LANDSIDE' ? 'ALL' : 'LANDSIDE') : onToggleDomainFilter())}
            aria-pressed={domainFilter === 'LANDSIDE'}
            data-testid="domain-filter-landside"
            title={
              lang === 'fr'
                ? hasMultiSelection
                  ? `Filtrer la sélection : garder ${shownLandsideCount}/${selectedZoneCount} zone(s) Landside`
                  : `Filtrer les ${shownLandsideCount} zones Landside / publiques`
                : hasMultiSelection
                  ? `Filter selection: keep ${shownLandsideCount}/${selectedZoneCount} Landside zone(s)`
                  : `Filter ${shownLandsideCount} Landside / public zones`
            }
            className={`kjl-lift px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1 ${
              domainFilter === 'LANDSIDE'
                ? 'kjl-glow-active bg-amber-500 text-slate-950 shadow-sm'
                : 'studio-ink-2 hover:bg-amber-500/10 hover:text-amber-700 dark:hover:text-amber-300'
            }`}
          >
            <Car className="w-3 h-3 shrink-0" />
            <span className="hidden lg:inline">Landside</span>
            <span className={`text-[9.5px] tabular-nums ${domainFilter === 'LANDSIDE' ? 'text-slate-800' : 'opacity-65'}`}>
              {shownLandsideCount}
            </span>
          </button>
          {onSetBadgeTierFilter && (
            <>
              <div className="w-px h-4 bg-slate-500/20 mx-0.5 hidden sm:block" aria-hidden="true" />
              {(['AIRSIDE_ALPHA', 'AIRSIDE_BRAVO', 'AIRSIDE_CHARLIE'] as const).map((tier) => {
                const meta = SECURITY_BADGE_META[tier];
                const active = badgeTierFilter === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => onSetBadgeTierFilter(active ? 'ALL' : tier)}
                    aria-pressed={active}
                    data-testid={`badge-filter-${meta.code}`}
                    title={`${lang === 'fr' ? 'Filtrer badge' : 'Filter badge'} ${meta.nameFr} (${tierCounts[tier]})`}
                    className={`kjl-lift hidden sm:inline-flex items-center gap-0.5 px-2 py-1.5 rounded-lg text-[10px] font-mono font-bold transition-all cursor-pointer whitespace-nowrap ${
                      active ? 'kjl-glow-active text-white shadow-sm' : 'studio-ink-muted hover:studio-ink hover:bg-slate-500/10'
                    }`}
                    style={active ? { backgroundColor: meta.accentHex } : undefined}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: active ? '#FFFFFF' : meta.accentHex }}
                    />
                    {meta.code}
                  </button>
                );
              })}
            </>
          )}
        </div>

        {/* Scenario Switcher */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setScnMenuOpen((v) => !v)}
            className="kjl-glow-hover kjl-bevel-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt text-[11px] font-medium studio-ink hover:border-[var(--accent)] transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: activeScenario.badgeColor ?? '#10B981' }} />
            <span className="font-mono font-semibold">{activeScenario.code}</span>
            {activeScenario.isReferenceLocked && <Lock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />}
            <ChevronDown className="w-3 h-3 studio-ink-muted" />
          </button>
          {scnMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setScnMenuOpen(false)} />
              <div className="kjl-popover-in kjl-bevel absolute right-0 mt-1.5 w-64 rounded-2xl border studio-border studio-surface shadow-2xl p-1.5 z-50">
                <div className="px-2 py-1 text-[10px] font-semibold studio-ink-muted">
                  {lang === 'fr' ? 'Scénario opérationnel' : 'Operational scenario'}
                </div>
                {project.scenarios.filter((s) => !s.isArchived).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => { onSelectScenario(s.id); setScnMenuOpen(false); }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      s.id === activeScenario.id ? 'bg-[var(--accent-soft)] studio-ink font-semibold' : 'studio-ink hover:bg-slate-500/10'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: s.badgeColor ?? '#64748B' }} />
                      <div className="truncate">
                        <div className="font-mono text-[11px]">{s.code}</div>
                        <div className="text-[10px] studio-ink-muted truncate">{s.name}</div>
                      </div>
                    </div>
                    {s.isReferenceLocked && <Lock className="w-3 h-3 text-emerald-500 shrink-0" />}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Right: Accrochage (case), Déplacer zones (case), Undo/Redo, Live CAD Switcher, QA, Help, Lang, Theme, Inspector */}
      <div className="flex items-center gap-1.5 shrink-0">
        <label
          title={lang === 'fr'
            ? 'Accrochage aux éléments du dessin (sommets des zones et du DWG, nœuds, milieux de côtés, grille) — actif pour le tracé comme pour l’édition des poignées (double-clic). Touche S pour basculer.'
            : 'Snap to drawing elements (zone and DWG vertices, nodes, edge midpoints, grid) — active for drawing and handle editing (double-click). Press S to toggle.'}
          className={`kjl-toggle-chip kjl-bevel-btn inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg border cursor-pointer select-none transition-colors ${snapEnabled ? 'border-sky-600/40 bg-sky-600/10' : 'studio-border studio-surface-alt'}`}
        >
          <input
            type="checkbox"
            checked={snapEnabled}
            onChange={(e) => onChangeSnapEnabled(e.target.checked)}
            className="w-3.5 h-3.5 accent-sky-600 cursor-pointer shrink-0"
          />
          <Magnet className={`w-3.5 h-3.5 shrink-0 ${snapEnabled ? 'text-sky-600 dark:text-sky-400' : 'studio-ink-2'}`} />
          <span className={`hidden xl:inline text-[10.5px] font-semibold whitespace-nowrap ${snapEnabled ? 'text-sky-700 dark:text-sky-300' : 'studio-ink-2'}`}>
            {lang === 'fr' ? 'Accrochage' : 'Snap'}
          </span>
        </label>

        <label
          title={lang === 'fr'
            ? 'Déplacement par souris des zones et nœuds sur le plan. Décochez pour verrouiller les positions (évite les déplacements accidentels lors des sélections).'
            : 'Mouse dragging of zones and nodes on the plan. Uncheck to lock positions (avoids accidental moves while selecting).'}
          className={`kjl-toggle-chip kjl-bevel-btn inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg border cursor-pointer select-none transition-colors ${mouseMoveEnabled ? 'studio-border studio-surface-alt' : 'border-amber-500/40 bg-amber-500/10'}`}
        >
          <input
            type="checkbox"
            checked={mouseMoveEnabled}
            onChange={(e) => onChangeMouseMoveEnabled(e.target.checked)}
            className="w-3.5 h-3.5 accent-sky-600 cursor-pointer shrink-0"
          />
          <Move className={`w-3.5 h-3.5 shrink-0 ${mouseMoveEnabled ? 'studio-ink-2' : 'text-amber-600 dark:text-amber-400'}`} />
          <span className={`hidden xl:inline text-[10.5px] font-semibold whitespace-nowrap ${mouseMoveEnabled ? 'studio-ink-2' : 'text-amber-700 dark:text-amber-300'}`}>
            {lang === 'fr' ? 'Déplacer zones' : 'Move zones'}
          </span>
        </label>

        <div className="hidden 2xl:inline-flex items-center border studio-border rounded-md overflow-hidden">
          <button type="button" disabled={!canUndo} onClick={onUndo} title={lang === 'fr' ? 'Annuler (Ctrl+Z)' : 'Undo (Ctrl+Z)'} className="kjl-lift kjl-bevel-btn p-2 studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer">
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" disabled={!canRedo} onClick={onRedo} title={lang === 'fr' ? 'Rétablir (Ctrl+Y)' : 'Redo (Ctrl+Y)'} className="p-1.5 studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 border-l studio-border cursor-pointer">
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <CadSessionSwitcher
          snapshot={bridgeSnapshot}
          wsConnected={wsConnected}
          scanning={scanningBridge}
          switchingId={switchingSessionId}
          launchingId={launchingVersionId}
          onScan={onScanBridge}
          onToggleSimulation={onToggleBridgeSim}
          onSwitchSession={onSwitchBridgeSession}
          onLaunchVersion={onLaunchBridgeVersion}
          onOpenPlansManager={onOpenPlansManager}
          onSimulateCadToApp={onSimulateCadToApp}
          lang={lang}
        />

        <button
          type="button"
          onClick={onToggleValidation}
          title={lang === 'fr' ? 'Centre de contrôle & anomalies' : 'Validation & QA center'}
          className={`kjl-lift inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            criticalIssuesCount > 0
              ? 'kjl-alert-pulse border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
              : openIssuesCount > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'studio-border studio-ink-muted'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span className="tabular-nums">{openIssuesCount}</span>
        </button>

        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={lang === 'fr' ? 'Palette de commandes rapide (Ctrl+K)' : 'Quick command palette (Ctrl+K)'}
            className="kjl-lift kjl-bevel-btn inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg border studio-border studio-surface-alt text-[10.5px] font-mono studio-ink-2 hover:studio-ink hover:border-[var(--accent)] cursor-pointer transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Ctrl+K</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleHelp}
          title={lang === 'fr' ? 'Aide contextuelle & visite guidée' : 'Contextual help & tour'}
          className="kjl-lift kjl-bevel-btn p-2 rounded-lg border studio-border studio-surface-alt studio-ink hover:border-[var(--accent)] cursor-pointer transition-colors"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onChangeLang(lang === 'fr' ? 'en' : 'fr')}
          className="kjl-lift kjl-bevel-btn px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt text-[10.5px] font-mono font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer"
        >
          {lang.toUpperCase()}
        </button>

        <ThemePopover themeId={themeId} onSelectTheme={onSelectTheme} lang={lang} />

        <button
          type="button"
          onClick={onToggleRight}
          title={lang === 'fr' ? 'Inspecteur' : 'Inspector'}
          className={`kjl-lift kjl-bevel-btn p-1.5 rounded-lg border transition-colors cursor-pointer ${rightOpen ? 'studio-border studio-surface-alt studio-ink' : 'border-transparent studio-ink-muted hover:studio-ink'}`}
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}

interface ModuleIconRailProps {
  activeModule: ModuleId;
  onSelectModule: (id: ModuleId) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  lang: AppLanguage;
}

const GROUPS: ModuleNavItem['group'][] = ['project', 'design', 'analysis', 'execution'];

export function ModuleIconRail({ activeModule, onSelectModule, expanded, onToggleExpand, lang }: ModuleIconRailProps) {
  return (
    <nav
      aria-label={lang === 'fr' ? 'Navigation des modules métier' : 'Business module navigation'}
      className={`kjl-rail kjl-bevel ${expanded ? 'w-[214px]' : 'w-[54px]'} shrink-0 border-r studio-border studio-surface flex flex-col justify-between transition-[width] duration-200 overflow-hidden z-20`}
    >
      <div className="flex-1 overflow-y-auto py-2 px-1.5 space-y-3">
        {GROUPS.map((g) => {
          const items = MODULE_NAV.filter((m) => m.group === g);
          return (
            <div key={g} className="space-y-0.5">
              {expanded ? (
                <div className="px-2 pb-1 text-[10px] font-semibold tracking-wide studio-ink-muted">
                  {GROUP_LABELS[g][lang]}
                </div>
              ) : (
                <div className="h-px mx-2 mb-1.5 bg-slate-500/15" />
              )}
              {items.map((item) => {
                const active = item.id === activeModule;
                return (
                  <button
                    key={item.id}
                    type="button"
                    {...(active ? { 'aria-current': 'page' as const } : {})}
                    onClick={() => onSelectModule(item.id)}
                    title={expanded ? undefined : `${lang === 'fr' ? item.labelFr : item.labelEn} — ${lang === 'fr' ? item.descFr : item.descEn}`}
                    className={`kjl-rail-item w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs transition-all cursor-pointer relative ${
                      active
                        ? 'kjl-rail-active bg-[var(--accent-soft)] studio-ink font-semibold'
                        : 'studio-ink-2 hover:bg-slate-500/10 hover:studio-ink'
                    } ${expanded ? 'justify-start' : 'justify-center'}`}
                    style={active ? { color: 'var(--accent)' } : undefined}
                  >
                    {active && <span className="kjl-rail-bar" aria-hidden="true" />}
                    <span className="shrink-0">{getModuleIcon(item.id, 'w-[17px] h-[17px]')}</span>
                    {expanded && <span className="truncate">{lang === 'fr' ? item.labelFr : item.labelEn}</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onToggleExpand}
        className="h-9 border-t studio-border text-[10.5px] font-mono studio-ink-muted hover:studio-ink hover:bg-slate-500/10 transition-colors cursor-pointer flex items-center justify-center"
      >
        {expanded ? (lang === 'fr' ? '← Réduire' : '← Collapse') : '→'}
      </button>
    </nav>
  );
}
