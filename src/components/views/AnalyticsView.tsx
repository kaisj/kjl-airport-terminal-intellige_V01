import { useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, BarChart3, Info, Pause, Play, RotateCcw,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { computeProjectAnalytics } from '../../engines/analyticsEngine';
import { computeConstructionSummary } from '../../engines/constructionProgressEngine';
import { HelpTip } from '../HelpTip';
import type { AirportProject, AppLanguage } from '../../schema/types';

interface AnalyticsViewProps {
  project: AirportProject;
  activeScenarioId: string;
  lang: AppLanguage;
}

interface TelemetryPoint {
  time: string;
  totalPax: number;
  departures: number;
  arrivals: number;
  transfers: number;
  bhsBags: number;
}

export function AnalyticsView({ project, activeScenarioId, lang }: AnalyticsViewProps) {
  const data = useMemo(() => computeProjectAnalytics(project, activeScenarioId), [project, activeScenarioId]);
  const construction = useMemo(
    () => computeConstructionSummary(project.zones, project.lots, project.progressRecords, project.constructionStatuses),
    [project.zones, project.lots, project.progressRecords, project.constructionStatuses]
  );
  const scn = project.scenarios.find((s) => s.id === activeScenarioId);

  const basePax = Math.max(120, data.passengerAnalysis.totalHourlyPax);
  const baseBags = Math.max(80, data.bhsAnalysis.totalHourlyBags);

  const [streaming, setStreaming] = useState(true);
  const [tick, setTick] = useState(0);

  const makePoint = (step: number): TelemetryPoint => {
    const now = new Date(Date.now() - (15 - step) * 60000);
    const label = now.toLocaleTimeString(lang === 'fr' ? 'fr-FR' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const wave = 1 + 0.14 * Math.sin(step * 0.55) + 0.06 * Math.cos(step * 1.15);
    const depShare = 0.48 + 0.04 * Math.sin(step * 0.3);
    const arrShare = 0.36 + 0.03 * Math.cos(step * 0.4);
    const totalPax = Math.round(basePax * wave);
    const departures = Math.round(totalPax * depShare);
    const arrivals = Math.round(totalPax * arrShare);
    const transfers = Math.max(0, totalPax - departures - arrivals);
    const bhsBags = Math.round(baseBags * (1 + 0.12 * Math.sin(step * 0.5 + 0.4)));
    return { time: label, totalPax, departures, arrivals, transfers, bhsBags };
  };

  const [series, setSeries] = useState<TelemetryPoint[]>(() =>
    Array.from({ length: 16 }, (_, i) => makePoint(i))
  );

  // Reset baseline series when scenario changes
  useEffect(() => {
    setSeries(Array.from({ length: 16 }, (_, i) => makePoint(i)));
    setTick(16);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScenarioId, basePax, baseBags]);

  // Real-time live telemetry tick
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => {
      setTick((t) => {
        const next = t + 1;
        setSeries((prev) => [...prev.slice(-19), makePoint(next)]);
        return next;
      });
    }, 1800);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, basePax, baseBags, lang]);

  const latest = series[series.length - 1];
  const segmentChartData = data.passengerAnalysis.segmentLoads.slice(0, 10).map((s) => ({
    code: s.code,
    utilization: s.utilizationPct ?? 0,
    load: s.loadPaxPerHour,
    capacity: s.capacityPaxPerHour ?? 0,
    status: s.status,
  }));

  const bhsChartData = data.bhsAnalysis.equipmentLoads.slice(0, 10).map((e) => ({
    code: e.code,
    load: e.loadBagsPerHour,
    capacity: e.capacityBagsPerHour ?? 0,
    utilization: e.utilizationPct ?? 0,
    health: e.health,
  }));

  const lotChartData = construction.byLot.map((l) => ({
    name: l.code,
    progress: l.weightedAvgPct,
    color: l.colorHex,
  }));

  const tooltipStyle = {
    backgroundColor: 'var(--surface-0)',
    border: '1px solid var(--border-hairline)',
    borderRadius: '10px',
    fontSize: '11px',
    color: 'var(--ink-primary)',
    boxShadow: '0 10px 25px rgba(0,0,0,0.12)',
  };

  return (
    <div className="kjl-view-enter flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-display text-xl font-bold studio-ink flex items-center gap-2">
              <BarChart3 className="w-5 h-5" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Tableau de bord Capacités & Analytics temps réel' : 'Real-Time Capacity & Analytics Dashboard'}
              <HelpTip
                title={lang === 'fr' ? 'Flux temps réel simulé' : 'Simulated real-time stream'}
                body={
                  lang === 'fr'
                    ? 'Les courbes évoluent toutes les 1,8s autour des débits du scénario actif afin de visualiser les pics potentiels. Aucune capacité constructeur n’est inventée.'
                    : 'Curves stream every 1.8s around the active scenario throughput to expose potential peak loads. No vendor capacities are fabricated.'
                }
              />
            </h1>
            <p className="text-xs studio-ink-muted mt-1">
              {lang === 'fr'
                ? `Scénario : ${scn?.code ?? 'BASE'} · Formules documentées · ${project.isDemoData ? 'Simulation sur données DÉMO' : 'Données projet'}`
                : `Scenario: ${scn?.code ?? 'BASE'} · Documented formulas · ${project.isDemoData ? 'DEMO data simulation' : 'Project data'}`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setStreaming((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border studio-border studio-surface text-xs font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer transition-colors"
            >
              {streaming ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {streaming ? (lang === 'fr' ? 'Pause direct' : 'Pause live') : (lang === 'fr' ? 'Reprendre direct' : 'Resume live')}
            </button>
            <button
              type="button"
              onClick={() => {
                setSeries(Array.from({ length: 16 }, (_, i) => makePoint(i)));
                setTick(16);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border studio-border studio-surface text-xs font-medium studio-ink-2 hover:studio-ink cursor-pointer"
              title={lang === 'fr' ? 'Réinitialiser la série' : 'Reset series'}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            {
              label: lang === 'fr' ? 'Surface Totale Zonée' : 'Total Zoned Area',
              val: `${data.totalAreaM2.toLocaleString('fr-FR')} m²`,
              sub: `${data.totalZones} zones · ${project.levels.length} niv.`,
            },
            {
              label: lang === 'fr' ? 'Débit Passagers (Direct)' : 'Pax Rate (Live)',
              val: `${latest?.totalPax ?? basePax} pax/h`,
              sub: data.passengerAnalysis.avgTravelTimeSec ? `~${data.passengerAnalysis.avgTravelTimeSec}s moy.` : 'N/D',
            },
            {
              label: lang === 'fr' ? 'Débit Bagages BHS (Direct)' : 'BHS Rate (Live)',
              val: `${latest?.bhsBags ?? baseBags} bags/h`,
              sub: `${data.bhsAnalysis.saturatedEquipment.length} alerte(s)`,
            },
            {
              label: lang === 'fr' ? 'Flux Véhicules' : 'Vehicle Flow',
              val: `${data.totalVehicleHourly} veh/h`,
              sub: `${data.crossingCount} croisement(s)`,
            },
            {
              label: lang === 'fr' ? 'Avancement Chantier' : 'Construction Progress',
              val: `${construction.weightedAveragePct}%`,
              sub: `${construction.delayedZones} retard(s) · ${data.zonesWithoutCapacity} sans cap.`,
            },
          ].map((k) => (
            <div key={k.label} className="p-4 rounded-xl border studio-border studio-surface transition-colors hover:border-[var(--border-strong)]">
              <div className="text-[11px] studio-ink-muted">{k.label}</div>
              <div className="font-mono text-lg font-bold studio-ink mt-1 tabular-nums">{k.val}</div>
              <div className="text-[10.5px] font-mono studio-ink-muted mt-0.5 tabular-nums">{k.sub}</div>
            </div>
          ))}
        </div>

        {/* Live Charts Row 1: Streaming Passenger Flow + Surface Donut */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 rounded-xl border studio-border studio-surface p-5 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
                  <Activity className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  {lang === 'fr' ? 'Dynamique des flux passagers en temps réel (pax/h)' : 'Real-Time Passenger Flow Dynamics (pax/h)'}
                </h2>
                <p className="text-[11px] studio-ink-muted">
                  {lang === 'fr' ? 'Départs, Arrivées et Correspondances — échantillonnage 1,8s (simulation autour du scénario)' : 'Departures, Arrivals & Transfers — 1.8s rolling simulation'}
                </p>
              </div>
              <span className="text-[10.5px] font-mono studio-ink-muted tabular-nums">
                {streaming ? (lang === 'fr' ? 'DIRECT · ACTIF' : 'LIVE · ACTIVE') : (lang === 'fr' ? 'PAUSE' : 'PAUSED')} · #{tick}
              </span>
            </div>

            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradDep" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0284C7" stopOpacity={0.32} />
                      <stop offset="95%" stopColor="#0284C7" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="gradArr" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="gradTrf" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Area type="monotone" dataKey="departures" name={lang === 'fr' ? 'Départs' : 'Departures'} stroke="#0284C7" strokeWidth={2} fill="url(#gradDep)" isAnimationActive={false} />
                  <Area type="monotone" dataKey="arrivals" name={lang === 'fr' ? 'Arrivées' : 'Arrivals'} stroke="#10B981" strokeWidth={2} fill="url(#gradArr)" isAnimationActive={false} />
                  <Area type="monotone" dataKey="transfers" name={lang === 'fr' ? 'Transferts' : 'Transfers'} stroke="#8B5CF6" strokeWidth={2} fill="url(#gradTrf)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Répartition des surfaces (m²)' : 'Surface Allocation (m²)'}
              </h2>
              <p className="text-[11px] studio-ink-muted">
                {lang === 'fr' ? 'Par grand domaine fonctionnel' : 'By functional domain'}
              </p>
            </div>
            <div className="h-[190px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.byDomain}
                    dataKey="areaMeters2"
                    nameKey={lang === 'fr' ? 'labelFr' : 'labelEn'}
                    innerRadius={52}
                    outerRadius={78}
                    paddingAngle={2}
                  >
                    {data.byDomain.map((entry) => (
                      <Cell key={entry.domain} fill={entry.colorHex} stroke="transparent" />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} formatter={(val) => `${Number(val).toLocaleString('fr-FR')} m²`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1.5 pt-1">
              {data.byDomain.map((d) => (
                <div key={d.domain} className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-2 studio-ink-2">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: d.colorHex }} />
                    {lang === 'fr' ? d.labelFr : d.labelEn}
                  </span>
                  <span className="font-mono tabular-nums studio-ink font-semibold">{d.sharePct}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Live Charts Row 2: Passenger Segments Utilization + BHS Equipment Loads */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Taux d’utilisation des segments passagers (%)' : 'Passenger Segment Utilization (%)'}
              </h2>
              <p className="text-[11px] studio-ink-muted">
                {lang === 'fr' ? 'Seuil critique de saturation fixé à 85%' : 'Warning threshold marked at 85%'}
              </p>
            </div>
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={segmentChartData} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="code" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} unit="%" />
                  <Tooltip contentStyle={tooltipStyle} />
                  <ReferenceLine y={85} stroke="#D97706" strokeDasharray="4 4" />
                  <ReferenceLine y={100} stroke="#DC2626" strokeDasharray="4 4" />
                  <Bar dataKey="utilization" name="Charge %" radius={[4, 4, 0, 0]}>
                    {segmentChartData.map((s) => (
                      <Cell
                        key={s.code}
                        fill={
                          s.status === 'OVERLOADED' ? '#DC2626'
                            : s.status === 'WARNING' ? '#D97706'
                              : s.status === 'INSUFFICIENT_DATA' ? '#94A3B8'
                                : '#0284C7'
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Charge des équipements BHS (bags/h)' : 'BHS Equipment Load (bags/h)'}
              </h2>
              <p className="text-[11px] studio-ink-muted">
                {lang === 'fr' ? 'Comparaison débit actuel vs capacité renseignée' : 'Current load vs declared capacity'}
              </p>
            </div>
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bhsChartData} margin={{ top: 8, right: 12, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="code" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="load" name={lang === 'fr' ? 'Débit' : 'Load'} fill="#06B6D4" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="capacity" name={lang === 'fr' ? 'Capacité' : 'Capacity'} fill="#64748B" radius={[4, 4, 0, 0]} opacity={0.45} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Row 3: BHS Live Waveform + Construction Progress by Lot */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <h2 className="font-display text-sm font-bold studio-ink">
              {lang === 'fr' ? 'Cadence BHS instantanée (bags/h)' : 'Live BHS Throughput Curve (bags/h)'}
            </h2>
            <div className="h-[200px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 6, right: 12, left: -14, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradBhs" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#06B6D4" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Area type="monotone" dataKey="bhsBags" name="BHS bags/h" stroke="#06B6D4" strokeWidth={2} fill="url(#gradBhs)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
            <h2 className="font-display text-sm font-bold studio-ink">
              {lang === 'fr' ? 'Avancement chantier pondéré par lot (%)' : 'Weighted Construction Progress by Lot (%)'}
            </h2>
            <div className="h-[200px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={lotChartData} layout="vertical" margin={{ top: 4, right: 16, left: 6, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                  <XAxis type="number" domain={[0, 100]} unit="%" tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <YAxis type="category" dataKey="name" width={60} tick={{ fontSize: 10, fill: 'var(--ink-muted)' }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Bar dataKey="progress" name={lang === 'fr' ? 'Avancement %' : 'Progress %'} radius={[0, 4, 4, 0]}>
                    {lotChartData.map((l) => (
                      <Cell key={l.name} fill={l.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Explicit Formulas & Warnings */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border studio-border studio-surface p-5 space-y-2.5">
            <h3 className="text-xs font-bold studio-ink flex items-center gap-1.5">
              <Info className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Formules & Hypothèses documentées' : 'Documented Formulas & Assumptions'}
            </h3>
            {data.documentedFormulas.map((f) => (
              <div key={f.metric} className="p-2.5 rounded-lg studio-surface-alt border studio-border text-[11px]">
                <div className="font-semibold studio-ink">{f.metric}</div>
                <div className="font-mono text-[10px] mt-0.5" style={{ color: 'var(--accent)' }}>{f.formula}</div>
                <div className="studio-ink-muted mt-0.5">{f.note}</div>
              </div>
            ))}
          </div>
          <div className="rounded-xl border studio-border studio-surface p-5 space-y-2.5">
            <h3 className="text-xs font-bold studio-ink flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-500" />
              {lang === 'fr' ? 'Hypothèses & Données manquantes signalées' : 'Active Assumptions & Missing Data'}
            </h3>
            <ul className="space-y-1.5 text-[11px] studio-ink-2">
              {data.passengerAnalysis.globalAssumptions.map((a, i) => <li key={i}>• {a}</li>)}
              {data.passengerAnalysis.insufficientDataWarnings.length === 0 && (
                <li className="text-emerald-600 dark:text-emerald-400">
                  ✓ {lang === 'fr' ? 'Tous les segments passagers utilisés possèdent une capacité renseignée.' : 'All active passenger segments have declared capacities.'}
                </li>
              )}
              {data.passengerAnalysis.insufficientDataWarnings.map((w, i) => (
                <li key={`w-${i}`} className="text-amber-700 dark:text-amber-300">⚠ {w}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
