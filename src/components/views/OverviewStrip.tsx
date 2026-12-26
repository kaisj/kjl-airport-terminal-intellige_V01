import { useMemo } from 'react';
import { ArrowRight, PlugZap } from 'lucide-react';
import { computeProjectAnalytics } from '../../engines/analyticsEngine';
import { computeConstructionSummary } from '../../engines/constructionProgressEngine';
import type { AirportProject, AppLanguage, ModuleId } from '../../schema/types';
import type { BridgeSnapshot } from '../../services/bridgeClient';

interface OverviewStripProps {
  project: AirportProject;
  activeScenarioId: string;
  onNavigate: (m: ModuleId) => void;
  bridgeSnapshot?: BridgeSnapshot | null;
  lang: AppLanguage;
}

export function OverviewStrip({ project, activeScenarioId, onNavigate, bridgeSnapshot, lang }: OverviewStripProps) {
  const analytics = useMemo(() => computeProjectAnalytics(project, activeScenarioId), [project, activeScenarioId]);
  const progress = useMemo(
    () => computeConstructionSummary(project.zones, project.lots, project.progressRecords, project.constructionStatuses),
    [project.zones, project.lots, project.progressRecords, project.constructionStatuses]
  );

  const activeSession = bridgeSnapshot?.sessions.find((s) => s.id === bridgeSnapshot.activeSessionId) ?? null;

  const cards = [
    {
      label: lang === 'fr' ? 'Niveaux / Zones' : 'Levels / Zones',
      val: `${project.levels.length} · ${analytics.totalZones}`,
      sub: `${analytics.totalAreaM2.toLocaleString('fr-FR')} m²`,
      mod: 'zoning' as ModuleId,
    },
    {
      label: lang === 'fr' ? 'Flux Passagers' : 'Passenger Flow',
      val: `${analytics.passengerAnalysis.totalHourlyPax} pax/h`,
      sub: `${project.passengerFlows.length} flux`,
      mod: 'passenger-flow' as ModuleId,
    },
    {
      label: lang === 'fr' ? 'Système BHS' : 'BHS System',
      val: `${analytics.bhsAnalysis.totalHourlyBags} bags/h`,
      sub: `${project.equipment.length} équip.`,
      mod: 'bhs' as ModuleId,
    },
    {
      label: lang === 'fr' ? 'Chantier (Pond.)' : 'Progress (Wgt.)',
      val: `${progress.weightedAveragePct}%`,
      sub: `${progress.delayedZones} retard(s)`,
      mod: 'construction' as ModuleId,
    },
  ];

  return (
    <div className="shrink-0 border-b studio-border studio-surface-alt px-3 py-2 flex items-center justify-between gap-2 overflow-x-auto">
      <div className="flex items-center gap-2 shrink-0">
        {cards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={() => onNavigate(c.mod)}
            className="px-3 py-1.5 rounded-lg border studio-border studio-surface hover:border-[var(--accent)] transition-colors cursor-pointer text-left shrink-0 flex items-center gap-3"
          >
            <div>
              <div className="text-[10px] font-medium studio-ink-muted">{c.label}</div>
              <div className="font-mono text-sm font-bold studio-ink tabular-nums leading-tight">{c.val}</div>
            </div>
            <span className="text-[10px] font-mono studio-ink-muted tabular-nums">{c.sub}</span>
          </button>
        ))}
      </div>

      <div className="hidden lg:flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onNavigate('plans')}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border studio-border studio-surface text-[11px] font-medium studio-ink hover:border-[var(--accent)] cursor-pointer whitespace-nowrap"
        >
          <PlugZap className="w-3.5 h-3.5" style={{ color: activeSession ? '#10B981' : 'var(--ink-muted)' }} />
          {activeSession
            ? `${activeSession.variant} ${activeSession.year}${activeSession.isSimulated ? ' (DEMO)' : ''}`
            : `Bridge :${bridgeSnapshot?.serverPort ?? '3000'}`}
        </button>
        <button
          type="button"
          onClick={() => onNavigate('analytics')}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-white cursor-pointer hover:opacity-90 whitespace-nowrap"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          {lang === 'fr' ? 'Graphiques live' : 'Live charts'}
          <ArrowRight className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
}
