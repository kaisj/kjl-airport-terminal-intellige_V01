import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  Car,
  ChevronDown,
  FileDown,
  FolderKanban,
  GitBranch,
  HardHat,
  HelpCircle,
  Layers,
  LayoutDashboard,
  Lock,
  Luggage,
  PanelLeft,
  PanelRight,
  PlaneLanding,
  PlaneTakeoff,
  Plus,
  Redo2,
  Settings2,
  Truck,
  Undo2,
  Users,
} from 'lucide-react';
import { GROUP_LABELS, MODULE_NAV, type ModuleNavItem } from '../i18n';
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
  openIssuesCount: number;
  criticalIssuesCount: number;
  onToggleValidation: () => void;
  onToggleHelp: () => void;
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
}

export function TopCommandBar({
  project, activeLevelId, onSelectLevel, onOpenAddLevel,
  activeScenario, onSelectScenario,
  bridgeSnapshot, wsConnected, scanningBridge, switchingSessionId, launchingVersionId,
  onScanBridge, onToggleBridgeSim, onSwitchBridgeSession, onLaunchBridgeVersion, onSimulateCadToApp, onOpenPlansManager,
  openIssuesCount, criticalIssuesCount, onToggleValidation, onToggleHelp,
  lang, onChangeLang, themeId, onSelectTheme,
  leftOpen, onToggleLeft, rightOpen, onToggleRight,
  canUndo, canRedo, onUndo, onRedo,
}: TopCommandBarProps) {
  const [scnMenuOpen, setScnMenuOpen] = useState(false);
  const sortedLevels = [...project.levels].sort((a, b) => a.order - b.order);

  return (
    <header className="h-12 shrink-0 border-b studio-border studio-glass px-3 flex items-center justify-between gap-2 z-30 relative select-none">
      {/* Left: Brand + Toggle */}
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onToggleLeft}
          title={leftOpen ? (lang === 'fr' ? 'Masquer panneau gauche' : 'Hide left panel') : (lang === 'fr' ? 'Afficher panneau gauche' : 'Show left panel')}
          className={`p-1.5 rounded-md border transition-colors cursor-pointer ${leftOpen ? 'studio-border studio-surface-alt studio-ink' : 'border-transparent studio-ink-muted hover:studio-ink'}`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <div
            className="w-6 h-6 rounded-md flex items-center justify-center shrink-0 shadow-sm text-white"
            style={{ backgroundColor: 'var(--accent)' }}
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
      </div>

      {/* Center: Multi-Level Floor Switcher + Scenario Selector */}
      <div className="flex items-center gap-2 min-w-0 overflow-x-auto">
        <div
          className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border studio-border studio-surface-alt shrink-0"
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
                className={`px-2 py-1 rounded-md text-[11px] font-mono font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center gap-1 ${
                  active ? 'text-white shadow-sm' : 'studio-ink-2 hover:bg-slate-500/10'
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
        </div>

        {/* Scenario Switcher */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setScnMenuOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border studio-border studio-surface-alt text-[11px] font-medium studio-ink hover:border-[var(--accent)] transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: activeScenario.badgeColor ?? '#10B981' }} />
            <span className="font-mono font-semibold">{activeScenario.code}</span>
            {activeScenario.isReferenceLocked && <Lock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />}
            <ChevronDown className="w-3 h-3 studio-ink-muted" />
          </button>
          {scnMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setScnMenuOpen(false)} />
              <div className="kjl-popover-in absolute right-0 mt-1.5 w-64 rounded-xl border studio-border studio-surface shadow-xl p-1.5 z-50">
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

      {/* Right: Undo/Redo, Live CAD Switcher, QA, Help, Lang, Theme, Inspector */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="hidden 2xl:inline-flex items-center border studio-border rounded-md overflow-hidden">
          <button type="button" disabled={!canUndo} onClick={onUndo} title="Undo" className="p-1.5 studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer">
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" disabled={!canRedo} onClick={onRedo} title="Redo" className="p-1.5 studio-ink-2 hover:bg-slate-500/10 disabled:opacity-30 border-l studio-border cursor-pointer">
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
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            criticalIssuesCount > 0
              ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
              : openIssuesCount > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'studio-border studio-ink-muted'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span className="tabular-nums">{openIssuesCount}</span>
        </button>

        <button
          type="button"
          onClick={onToggleHelp}
          title={lang === 'fr' ? 'Aide contextuelle & visite guidée' : 'Contextual help & tour'}
          className="p-1.5 rounded-md border studio-border studio-surface-alt studio-ink hover:border-[var(--accent)] cursor-pointer transition-colors"
        >
          <HelpCircle className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onChangeLang(lang === 'fr' ? 'en' : 'fr')}
          className="px-2 py-1 rounded-md border studio-border studio-surface-alt text-[10.5px] font-mono font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer"
        >
          {lang.toUpperCase()}
        </button>

        <ThemePopover themeId={themeId} onSelectTheme={onSelectTheme} lang={lang} />

        <button
          type="button"
          onClick={onToggleRight}
          title={lang === 'fr' ? 'Inspecteur' : 'Inspector'}
          className={`p-1.5 rounded-md border transition-colors cursor-pointer ${rightOpen ? 'studio-border studio-surface-alt studio-ink' : 'border-transparent studio-ink-muted hover:studio-ink'}`}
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
      className={`${expanded ? 'w-[214px]' : 'w-[54px]'} shrink-0 border-r studio-border studio-surface flex flex-col justify-between transition-[width] duration-150 overflow-hidden z-20`}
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
                    onClick={() => onSelectModule(item.id)}
                    title={expanded ? undefined : `${lang === 'fr' ? item.labelFr : item.labelEn} — ${lang === 'fr' ? item.descFr : item.descEn}`}
                    className={`w-full flex items-center gap-2.5 rounded-lg px-2 py-2 text-xs transition-all cursor-pointer relative ${
                      active
                        ? 'bg-[var(--accent-soft)] studio-ink font-semibold'
                        : 'studio-ink-2 hover:bg-slate-500/10 hover:studio-ink'
                    } ${expanded ? 'justify-start' : 'justify-center'}`}
                    style={active ? { color: 'var(--accent)' } : undefined}
                  >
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
