import { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowRight, BarChart3, Car, GitBranch, HardHat, Layers,
  Luggage, Map, Pause, PlaneTakeoff, Play, PlugZap, Users,
} from 'lucide-react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { computeProjectAnalytics } from '../../engines/analyticsEngine';
import { computeConstructionSummary } from '../../engines/constructionProgressEngine';
import type { AirportProject, AppLanguage, ModuleId } from '../../schema/types';
import type { BridgeSnapshot } from '../../services/bridgeClient';
import { BridgeSequenceCard } from '../BridgeSequenceCard';
import { HelpTip } from '../HelpTip';

interface OverviewDashboardProps {
  project: AirportProject;
  activeScenarioId: string;
  onNavigate: (m: ModuleId) => void;
  onSwitchToPlan: () => void;
  bridgeSnapshot: BridgeSnapshot | null;
  wsConnected: boolean;
  latencyMs: number | null;
  onRunSequence: () => void;
  onToggleAutoScan: (enabled: boolean) => void;
  lang: AppLanguage;
}

interface LivePoint {
  time: string;
  pax: number;
  bhs: number;
  dep: number;
  arr: number;
}

export function OverviewDashboard({
  project,
  activeScenarioId,
  onNavigate,
  onSwitchToPlan,
  bridgeSnapshot,
  wsConnected,
  latencyMs,
  onRunSequence,
  onToggleAutoScan,
  lang,
}: OverviewDashboardProps) {
  const analytics = useMemo(() => computeProjectAnalytics(project, activeScenarioId), [project, activeScenarioId]);
  const construction = useMemo(
    () => computeConstructionSummary(project.zones, project.lots, project.progressRecords, project.constructionStatuses),
    [project.zones, project.lots, project.progressRecords, project.constructionStatuses]
  );
  const scn = project.scenarios.find((s) => s.id === activeScenarioId);
  const activeSession = bridgeSnapshot?.sessions.find((s) => s.id === bridgeSnapshot.activeSessionId) ?? null;

  const basePax = Math.max(150, analytics.passengerAnalysis.totalHourlyPax);
  const baseBhs = Math.max(90, analytics.bhsAnalysis.totalHourlyBags);
  const [live, setLive] = useState(true);
  const [step, setStep] = useState(14);

  const buildPoint = (idx: number): LivePoint => {
    const t = new Date(Date.now() - (14 - idx) * 60000);
    const wave = 1 + 0.13 * Math.sin(idx * 0.6) + 0.05 * Math.cos(idx * 1.1);
    const pax = Math.round(basePax * wave);
    const dep = Math.round(pax * 0.51);
    const arr = Math.max(0, pax - dep - Math.round(pax * 0.12));
    const bhs = Math.round(baseBhs * (1 + 0.11 * Math.sin(idx * 0.45 + 0.5)));
    return {
      time: t.toLocaleTimeString(lang === 'fr' ? 'fr-FR' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      pax,
      bhs,
      dep,
      arr,
    };
  };

  const [stream, setStream] = useState<LivePoint[]>(() => Array.from({ length: 14 }, (_, i) => buildPoint(i)));

  useEffect(() => {
    setStream(Array.from({ length: 14 }, (_, i) => buildPoint(i)));
    setStep(14);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScenarioId, basePax, baseBhs]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => {
      setStep((prev) => {
        const next = prev + 1;
        setStream((cur) => [...cur.slice(-17), buildPoint(next)]);
        return next;
      });
    }, 2000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, basePax, baseBhs, lang]);

  const latest = stream[stream.length - 1];
  const tooltipStyle = {
    backgroundColor: 'var(--surface-0)',
    border: '1px solid var(--border-hairline)',
    borderRadius: '10px',
    fontSize: '11px',
    color: 'var(--ink-primary)',
    boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
  };

  const modules: Array<{ id: ModuleId; icon: typeof Layers; labelFr: string; labelEn: string; metaFr: string; metaEn: string }> = [
    { id: 'zoning', icon: Layers, labelFr: 'Zonage Fonctionnel', labelEn: 'Functional Zoning', metaFr: `${analytics.totalZones} zones · ${analytics.totalAreaM2.toLocaleString('fr-FR')} m²`, metaEn: `${analytics.totalZones} zones · ${analytics.totalAreaM2.toLocaleString('en-US')} m²` },
    { id: 'landside', icon: Car, labelFr: 'Circulation Landside', labelEn: 'Landside Flows', metaFr: 'Accès ville, dépose & bus', metaEn: 'Curbside, drop-off & transit' },
    { id: 'airside', icon: PlaneTakeoff, labelFr: 'Circulation Airside', labelEn: 'Airside Flows', metaFr: 'Sûreté, passeport & portes', metaEn: 'Security, passport & gates' },
    { id: 'passenger-flow', icon: Users, labelFr: 'Flux Passagers', labelEn: 'Passenger Flow', metaFr: `${project.passengerFlows.length} itinéraires actifs`, metaEn: `${project.passengerFlows.length} active flows` },
    { id: 'bhs', icon: Luggage, labelFr: 'Système BHS Bagages', labelEn: 'BHS Baggage System', metaFr: `${project.equipment.length} équipements`, metaEn: `${project.equipment.length} units` },
    { id: 'scenarios', icon: GitBranch, labelFr: 'Scénarios Opérationnels', labelEn: 'Operational Scenarios', metaFr: `${project.scenarios.filter((s) => !s.isArchived).length} variantes`, metaEn: `${project.scenarios.filter((s) => !s.isArchived).length} variants` },
    { id: 'analytics', icon: BarChart3, labelFr: 'Capacités & Analytics', labelEn: 'Capacity & Analytics', metaFr: 'Courbes live & formules', metaEn: 'Live curves & formulas' },
    { id: 'construction', icon: HardHat, labelFr: 'Avancement Travaux', labelEn: 'Construction Progress', metaFr: `${construction.weightedAveragePct}% pondéré`, metaEn: `${construction.weightedAveragePct}% weighted` },
  ];

  const lotBars = construction.byLot.map((l) => ({
    code: l.code,
    pct: l.weightedAvgPct,
    color: l.colorHex,
  }));

  return (
    <div className="kjl-view-enter flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Executive Header */}
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="space-y-1">
            <div className="text-[11px] font-mono studio-ink-muted">
              {project.code} · {scn?.code ?? 'BASE'} · {project.levels.length} niveaux
              {project.isDemoData ? ' · DEMO DATA' : ''}
            </div>
            <h1 className="font-display text-2xl font-bold tracking-tight studio-ink">
              {lang === 'fr' ? 'Centre de pilotage Terminal & Flux' : 'Terminal Planning & Flow Overview'}
            </h1>
            <p className="text-xs studio-ink-muted max-w-2xl">
              {lang === 'fr'
                ? 'Vue unifiée reliant votre plan AutoCAD, le zonage fonctionnel, les flux passagers/BHS et la télémétrie en temps réel.'
                : 'Unified workspace linking your AutoCAD plan, functional zoning, passenger/BHS flows, and real-time telemetry.'}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setLive((v) => !v)}
              className="kjl-btn kjl-btn-secondary kjl-bevel-btn inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border studio-border studio-surface text-xs font-medium studio-ink hover:border-[var(--accent)] cursor-pointer transition-colors"
            >
              {live ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {live ? (lang === 'fr' ? 'Direct actif' : 'Live on') : (lang === 'fr' ? 'Direct en pause' : 'Paused')}
            </button>
            <button
              type="button"
              onClick={onSwitchToPlan}
              className="kjl-btn kjl-btn-primary kjl-btn-3d inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white hover:opacity-90 cursor-pointer transition-opacity"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--kjl-on-accent)' }}
            >
              <Map className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Ouvrir le plan SVG' : 'Open SVG plan'}
            </button>
          </div>
        </div>

        {/* Full-Width 4-Column KPI Strip */}
        <div className="kjl-stagger grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[
            {
              label: lang === 'fr' ? 'Surface zonée' : 'Zoned floor area',
              value: `${analytics.totalAreaM2.toLocaleString('fr-FR')} m²`,
              sub: `${analytics.totalZones} zones · ${project.levels.length} étages`,
            },
            {
              label: lang === 'fr' ? 'Flux passagers (direct)' : 'Live pax throughput',
              value: `${latest?.pax ?? basePax} pax/h`,
              sub: `Dép. ${latest?.dep ?? 0} · Arr. ${latest?.arr ?? 0}`,
            },
            {
              label: lang === 'fr' ? 'Cadence BHS (direct)' : 'Live BHS throughput',
              value: `${latest?.bhs ?? baseBhs} bags/h`,
              sub: `${project.equipment.length} équip. · ${analytics.bhsAnalysis.saturatedEquipment.length} alerte(s)`,
            },
            {
              label: lang === 'fr' ? 'Bridge AutoCAD' : 'AutoCAD Bridge',
              value: activeSession ? `${activeSession.year}` : `:${bridgeSnapshot?.serverPort ?? '3000'}`,
              sub: activeSession
                ? `${activeSession.variant}${activeSession.isSimulated ? ' · DEMO' : ''}`
                : wsConnected
                  ? (latencyMs !== null ? `WS actif · ${latencyMs} ms` : 'WS connecté')
                  : 'Reconnexion…',
            },
          ].map((kpi) => (
            <div key={kpi.label} data-kjl-tilt="true" className="kjl-card kjl-bevel-card rounded-xl border studio-border studio-surface p-4 space-y-1">
              <div className="text-[11px] studio-ink-muted">{kpi.label}</div>
              <div className="font-mono text-xl font-bold studio-ink tabular-nums">{kpi.value}</div>
              <div className="text-[11px] font-mono studio-ink-muted tabular-nums truncate">{kpi.sub}</div>
            </div>
          ))}
        </div>

        {/* Row 1: Streaming Passenger & BHS Live Chart + Domain Donut */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 rounded-xl border studio-border studio-surface p-5 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
                <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                {lang === 'fr' ? 'Télémétrie temps réel — Passagers & Bagages BHS' : 'Live Telemetry — Passengers & BHS Baggage'}
                <HelpTip
                  title={lang === 'fr' ? 'Données temps réel' : 'Real-time stream'}
                  body={lang === 'fr'
                    ? 'Oscillations simulées toutes les 2 secondes autour des valeurs calculées du scénario actif pour tester la lisibilité dynamique.'
                    : 'Simulated 2-second rolling variations around the active scenario throughput.'}
                />
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                {lang === 'fr' ? 'Analytics complets' : 'Full analytics'}
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={stream} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="ovPax" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0284C7" stopOpacity={0.30} />
                      <stop offset="95%" stopColor="#0284C7" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="ovBhs" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#06B6D4" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} minTickGap={26} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Area type="monotone" dataKey="pax" name="Passagers (pax/h)" stroke="#0284C7" strokeWidth={2} fill="url(#ovPax)" isAnimationActive={false} />
                  <Area type="monotone" dataKey="bhs" name="BHS (bags/h)" stroke="#06B6D4" strokeWidth={2} fill="url(#ovBhs)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <h2 className="font-display text-sm font-bold studio-ink">
              {lang === 'fr' ? 'Répartition des surfaces' : 'Surface Breakdown'}
            </h2>
            <div className="h-[170px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={analytics.byDomain}
                    dataKey="areaMeters2"
                    nameKey={lang === 'fr' ? 'labelFr' : 'labelEn'}
                    innerRadius={48}
                    outerRadius={72}
                    paddingAngle={2}
                  >
                    {analytics.byDomain.map((d) => (
                      <Cell key={d.domain} fill={d.colorHex} stroke="transparent" />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} formatter={(v) => `${Number(v).toLocaleString('fr-FR')} m²`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1.5">
              {analytics.byDomain.map((d) => (
                <div key={d.domain} className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-2 studio-ink-2 truncate">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: d.colorHex }} />
                    {lang === 'fr' ? d.labelFr : d.labelEn}
                  </span>
                  <span className="font-mono tabular-nums font-semibold studio-ink">{d.sharePct}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Row 2: Bridge Launch Sequence + Construction Progress Chart */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <BridgeSequenceCard
            sequence={bridgeSnapshot?.sequence}
            wsConnected={wsConnected}
            latencyMs={latencyMs}
            autoScanEnabled={Boolean(bridgeSnapshot?.autoScanEnabled)}
            autoScanIntervalSec={bridgeSnapshot?.autoScanIntervalSec ?? 12}
            serverPort={bridgeSnapshot?.serverPort}
            onRunSequence={onRunSequence}
            onToggleAutoScan={onToggleAutoScan}
            lang={lang}
          />

          <div className="rounded-xl border studio-border studio-surface p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Avancement chantier par lot (%)' : 'Construction Progress by Lot (%)'}
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('construction')}
                className="text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                style={{ color: 'var(--accent)' }}
              >
                {lang === 'fr' ? 'Détails' : 'Details'}
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="flex-1 min-h-[210px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={lotBars} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="code" tick={{ fontSize: 10.5, fill: 'var(--ink-muted)' }} />
                  <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Bar dataKey="pct" name={lang === 'fr' ? 'Pondéré %' : 'Weighted %'} radius={[4, 4, 0, 0]}>
                    {lotBars.map((l) => (
                      <Cell key={l.code} fill={l.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono studio-ink-muted tabular-nums pt-1 border-t studio-border">
              <span>{lang === 'fr' ? `Moyenne pondérée : ${construction.weightedAveragePct}%` : `Weighted avg: ${construction.weightedAveragePct}%`}</span>
              <span>{lang === 'fr' ? `${construction.delayedZones} retard(s)` : `${construction.delayedZones} delayed`}</span>
            </div>
          </div>
        </div>

        {/* Row 3: Quick Module Launchpad */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold studio-ink">
              {lang === 'fr' ? 'Accès rapide aux modules métier' : 'Business Modules Launchpad'}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('plans')}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium studio-ink-2 hover:studio-ink cursor-pointer"
            >
              <PlugZap className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Ouvrir Bridge Studio' : 'Open Bridge Studio'}
            </button>
          </div>
          <div className="kjl-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {modules.map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onNavigate(m.id)}
                  data-kjl-tilt="true" className="kjl-card kjl-bevel-card p-4 rounded-xl border studio-border studio-surface hover:border-[var(--accent)] transition-all cursor-pointer text-left flex flex-col gap-2 group"
                >
                  <div className="flex items-center justify-between">
                    <Icon className="w-4 h-4 studio-ink-muted group-hover:text-[var(--accent)] transition-colors" />
                    <ArrowRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'var(--accent)' }} />
                  </div>
                  <div className="text-xs font-semibold studio-ink">{lang === 'fr' ? m.labelFr : m.labelEn}</div>
                  <div className="text-[11px] font-mono studio-ink-muted tabular-nums">{lang === 'fr' ? m.metaFr : m.metaEn}</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
