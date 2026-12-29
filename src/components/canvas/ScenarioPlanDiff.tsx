import React, { useMemo } from 'react';
import { Columns2 } from 'lucide-react';
import { computeProjectAnalytics } from '../../engines/analyticsEngine';
import type { AirportProject, AppLanguage } from '../../schema/types';

interface ScenarioPlanDiffProps {
  project: AirportProject;
  scenarioAId: string;
  scenarioBId: string;
  levelId: string;
  onChangeScenarioA: (id: string) => void;
  onChangeScenarioB: (id: string) => void;
  onChangeLevel: (id: string) => void;
  lang: AppLanguage;
}

/**
 * Dual synchronized SVG plan comparator displaying Scenario A (left) vs Scenario B (right)
 * for the same level, highlighting closed zones, disabled segments, overloaded segments,
 * and disabled BHS equipment in real time.
 */
export function ScenarioPlanDiff({
  project,
  scenarioAId,
  scenarioBId,
  levelId,
  onChangeScenarioA,
  onChangeScenarioB,
  onChangeLevel,
  lang,
}: ScenarioPlanDiffProps) {
  const fr = lang === 'fr';
  const sortedLevels = useMemo(() => [...project.levels].sort((a, b) => a.order - b.order), [project.levels]);
  const visibleScenarios = useMemo(() => project.scenarios.filter((s) => !s.isArchived), [project.scenarios]);
  const geomById = useMemo(() => new Map(project.geometries.map((g) => [g.id, g])), [project.geometries]);
  const nodeById = useMemo(() => new Map(project.nodes.map((n) => [n.id, n])), [project.nodes]);

  const analyticsA = useMemo(() => computeProjectAnalytics(project, scenarioAId), [project, scenarioAId]);
  const analyticsB = useMemo(() => computeProjectAnalytics(project, scenarioBId), [project, scenarioBId]);

  const scnA = project.scenarios.find((s) => s.id === scenarioAId);
  const scnB = project.scenarios.find((s) => s.id === scenarioBId);

  const viewBox = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const z of project.zones) {
      if (z.levelId !== levelId) continue;
      for (const ref of z.geometryRefs) {
        const g = geomById.get(ref);
        if (!g) continue;
        const b = g.bbox;
        if (b.minX < minX) minX = b.minX;
        if (-b.maxY < minY) minY = -b.maxY;
        if (b.maxX > maxX) maxX = b.maxX;
        if (-b.minY > maxY) maxY = -b.minY;
      }
    }
    if (!Number.isFinite(minX)) return '0 -60 100 60';
    const w = Math.max(20, maxX - minX);
    const h = Math.max(15, maxY - minY);
    const pad = Math.max(4, Math.max(w, h) * 0.08);
    return `${minX - pad} ${minY - pad} ${w + pad * 2} ${h + pad * 2}`;
  }, [project.zones, levelId, geomById]);

  const renderPlan = (scenarioId: string, label: string, analytics: ReturnType<typeof computeProjectAnalytics>) => {
    const scn = project.scenarios.find((s) => s.id === scenarioId);
    const closedZones = new Set(scn?.overrides.filter((o) => o.kind === 'CLOSE_ZONE').map((o) => o.targetId) ?? []);
    const disabledSegs = new Set(scn?.overrides.filter((o) => o.kind === 'DISABLE_SEGMENT').map((o) => o.targetId) ?? []);
    const disabledEq = new Set(scn?.overrides.filter((o) => o.kind === 'DISABLE_EQUIPMENT').map((o) => o.targetId) ?? []);
    const overloadedSegs = new Set(analytics.passengerAnalysis.overloadedSegments.map((s) => s.segmentId));
    const overloadedEq = new Set(analytics.bhsAnalysis.saturatedEquipment.map((e) => e.equipmentId));

    const wEst = Number(viewBox.split(' ')[2]) || 100;
    const strokeThin = Math.max(0.18, wEst * 0.0025);
    const strokeThick = Math.max(0.35, wEst * 0.005);
    const fontSz = Math.max(1.1, wEst * 0.017);

    return (
      <div className="rounded-xl border studio-border studio-surface-alt overflow-hidden flex flex-col">
        <div className="px-3 py-2 border-b studio-border flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: scn?.badgeColor ?? '#0284C7' }} />
            <span className="font-mono font-bold studio-ink truncate">{label}: {scn?.code ?? scenarioId}</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[10px] studio-ink-muted shrink-0">
            <span>{Math.round(analytics.passengerAnalysis.totalHourlyPax)} pax/h</span>
            <span className={overloadedSegs.size > 0 ? 'text-rose-500 font-bold' : 'text-emerald-600'}>
              {overloadedSegs.size} sat.
            </span>
          </div>
        </div>
        <div className="relative aspect-[16/10] w-full bg-slate-950/90 dark:bg-slate-950">
          <svg viewBox={viewBox} className="w-full h-full">
            <defs>
              <pattern id={`hatch-closed-${label}`} width="2.2" height="2.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="2.2" stroke="#EF4444" strokeWidth="0.65" strokeOpacity="0.6" />
              </pattern>
            </defs>
            {/* Zones */}
            {project.zones.filter((z) => z.levelId === levelId).map((z) => {
              const isClosed = closedZones.has(z.id);
              return z.geometryRefs.map((ref) => {
                const g = geomById.get(ref);
                if (!g || !g.svgPath) return null;
                return (
                  <g key={`${label}-${z.id}-${ref}`}>
                    <path
                      d={g.svgPath}
                      fill={isClosed ? `url(#hatch-closed-${label})` : 'rgba(56,189,248,0.12)'}
                      stroke={isClosed ? '#EF4444' : '#38BDF8'}
                      strokeWidth={isClosed ? strokeThick : strokeThin}
                      strokeDasharray={isClosed ? `${strokeThick * 2.5} ${strokeThick * 1.5}` : undefined}
                    />
                    <text
                      x={g.centroid.x}
                      y={-g.centroid.y}
                      fontSize={fontSz}
                      fontWeight={700}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={isClosed ? '#FCA5A5' : '#E2E8F0'}
                      className="font-mono select-none"
                    >
                      {z.code}
                    </text>
                  </g>
                );
              });
            })}
            {/* Circulation segments */}
            {project.segments.map((seg) => {
              const n1 = nodeById.get(seg.fromNodeId);
              const n2 = nodeById.get(seg.toNodeId);
              if (!n1 || !n2 || n1.levelId !== levelId || n2.levelId !== levelId) return null;
              const isDis = disabledSegs.has(seg.id) || !seg.active;
              const isOver = overloadedSegs.has(seg.id);
              return (
                <line
                  key={`${label}-seg-${seg.id}`}
                  x1={n1.position.x}
                  y1={-n1.position.y}
                  x2={n2.position.x}
                  y2={-n2.position.y}
                  stroke={isDis ? '#64748B' : isOver ? '#EF4444' : '#22D3EE'}
                  strokeWidth={isOver ? strokeThick * 1.35 : strokeThin * 1.2}
                  strokeDasharray={isDis ? `${strokeThick * 2} ${strokeThick * 1.5}` : undefined}
                  opacity={isDis ? 0.55 : 0.9}
                />
              );
            })}
            {/* BHS equipment */}
            {project.equipment.filter((eq) => eq.levelId === levelId).map((eq) => {
              const isDis = disabledEq.has(eq.id);
              const isOver = overloadedEq.has(eq.id);
              const r = Math.max(0.65, wEst * 0.01);
              return (
                <rect
                  key={`${label}-eq-${eq.id}`}
                  x={eq.position.x - r}
                  y={-eq.position.y - r}
                  width={r * 2}
                  height={r * 2}
                  rx={r * 0.25}
                  fill={isDis ? '#334155' : isOver ? '#EF4444' : '#A855F7'}
                  stroke="#FFFFFF"
                  strokeWidth={strokeThin * 0.8}
                />
              );
            })}
          </svg>
        </div>
        <div className="px-3 py-1.5 border-t studio-border text-[10px] font-mono studio-ink-muted flex flex-wrap gap-3">
          <span>{fr ? 'Fermées' : 'Closed'}: <strong className={closedZones.size > 0 ? 'text-rose-500' : 'studio-ink'}>{closedZones.size}</strong></span>
          <span>{fr ? 'Seg. HS' : 'Dis. seg'}: <strong className={disabledSegs.size > 0 ? 'text-amber-500' : 'studio-ink'}>{disabledSegs.size}</strong></span>
          <span>{fr ? 'BHS HS' : 'BHS off'}: <strong className={disabledEq.size > 0 ? 'text-rose-500' : 'studio-ink'}>{disabledEq.size}</strong></span>
          <span>Bags/h: <strong className="studio-ink">{Math.round(analytics.bhsAnalysis.totalHourlyBags)}</strong></span>
        </div>
      </div>
    );
  };

  const dPax = Math.round(analyticsB.passengerAnalysis.totalHourlyPax - analyticsA.passengerAnalysis.totalHourlyPax);
  const dBag = Math.round(analyticsB.bhsAnalysis.totalHourlyBags - analyticsA.bhsAnalysis.totalHourlyBags);
  const dSat = analyticsB.passengerAnalysis.overloadedSegments.length - analyticsA.passengerAnalysis.overloadedSegments.length;

  return (
    <div className="rounded-2xl border studio-border studio-surface p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
            <Columns2 className="w-4 h-4 text-sky-500" />
            {fr ? 'Comparatif visuel côte à côte (A vs B)' : 'Side-by-Side Visual Plan Diff (A vs B)'}
          </h2>
          <p className="text-[11px] studio-ink-muted mt-0.5">
            {fr
              ? 'Comparez l’impact spatial des fermetures de zones, segments saturés et pannes BHS sur le même niveau.'
              : 'Compare spatial impact of zone closures, overloaded segments, and BHS outages on the same level.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <select value={scenarioAId} onChange={(e) => onChangeScenarioA(e.target.value)} className="studio-input px-2 py-1 font-mono">
            {visibleScenarios.map((s) => <option key={s.id} value={s.id}>A · {s.code}</option>)}
          </select>
          <span className="font-mono studio-ink-muted">vs</span>
          <select value={scenarioBId} onChange={(e) => onChangeScenarioB(e.target.value)} className="studio-input px-2 py-1 font-mono">
            {visibleScenarios.map((s) => <option key={s.id} value={s.id}>B · {s.code}</option>)}
          </select>
          <select value={levelId} onChange={(e) => onChangeLevel(e.target.value)} className="studio-input px-2 py-1 font-mono">
            {sortedLevels.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}
          </select>
        </div>
      </div>

      {/* Delta strip */}
      <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
        <div className="px-3 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between">
          <span className="studio-ink-muted">Δ Pax/h</span>
          <span className={dPax > 0 ? 'text-amber-500 font-bold' : dPax < 0 ? 'text-emerald-500 font-bold' : 'studio-ink'}>
            {dPax > 0 ? `+${dPax}` : dPax}
          </span>
        </div>
        <div className="px-3 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between">
          <span className="studio-ink-muted">Δ Bags/h</span>
          <span className={dBag > 0 ? 'text-amber-500 font-bold' : dBag < 0 ? 'text-emerald-500 font-bold' : 'studio-ink'}>
            {dBag > 0 ? `+${dBag}` : dBag}
          </span>
        </div>
        <div className="px-3 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between">
          <span className="studio-ink-muted">Δ {fr ? 'Segments saturés' : 'Overloaded seg.'}</span>
          <span className={dSat > 0 ? 'text-rose-500 font-bold' : dSat < 0 ? 'text-emerald-500 font-bold' : 'studio-ink'}>
            {dSat > 0 ? `+${dSat}` : dSat}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {renderPlan(scenarioAId, scnA?.code ? 'A' : 'A', analyticsA)}
        {renderPlan(scenarioBId, scnB?.code ? 'B' : 'B', analyticsB)}
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[10px] studio-ink-muted">
        <span className="inline-flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm border border-rose-500 bg-rose-500/20" />{fr ? 'Zone fermée' : 'Closed zone'}</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 h-0.5 bg-rose-500" />{fr ? 'Segment saturé' : 'Overloaded segment'}</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 h-0.5 border-t border-dashed border-slate-500" />{fr ? 'Segment indisponible' : 'Disabled segment'}</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-purple-500" />BHS</span>
      </div>
    </div>
  );
}
