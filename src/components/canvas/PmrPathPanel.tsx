import React, { useState } from 'react';
import { Accessibility, AlertTriangle, ArrowRight, Ban, CheckCircle2, ChevronDown, RotateCcw, Route, X } from 'lucide-react';
import type { AirportProject, AppLanguage } from '../../schema/types';
import { PMR_EXTERIOR, type PmrPathResult } from '../../engines/pmrGraphEngine';

interface PmrPathPanelProps {
  lang: AppLanguage;
  project: AirportProject;
  activeLevelId: string;
  fromZoneId: string;
  toZoneId: string;
  minWidthM: number;
  result: PmrPathResult | null;
  nominalResult?: PmrPathResult | null;
  blockedZoneIds?: string[];
  blockedOpeningIds?: string[];
  pickTarget: 'from' | 'to' | null;
  onChangeFrom: (zoneId: string) => void;
  onChangeTo: (zoneId: string) => void;
  onChangeMinWidth: (w: number) => void;
  onToggleBlockedZone?: (zoneId: string) => void;
  onToggleBlockedOpening?: (openingId: string) => void;
  onClearBlocked?: () => void;
  onSetPickTarget: (target: 'from' | 'to' | null) => void;
  onClear: () => void;
  onClose: () => void;
}

export function PmrPathPanel({
  lang,
  project,
  activeLevelId,
  fromZoneId,
  toZoneId,
  minWidthM,
  result,
  nominalResult = null,
  blockedZoneIds = [],
  blockedOpeningIds = [],
  pickTarget,
  onChangeFrom,
  onChangeTo,
  onChangeMinWidth,
  onToggleBlockedZone,
  onToggleBlockedOpening,
  onClearBlocked,
  onSetPickTarget,
  onClear,
  onClose,
}: PmrPathPanelProps) {
  const fr = lang === 'fr';
  const [simOpen, setSimOpen] = useState(false);
  const sortedZones = [...project.zones].sort((a, b) => {
    const aLvl = a.levelId === activeLevelId ? 0 : 1;
    const bLvl = b.levelId === activeLevelId ? 0 : 1;
    if (aLvl !== bLvl) return aLvl - bLvl;
    return a.code.localeCompare(b.code);
  });
  const sortedOpenings = [...(project.openings ?? [])].sort((a, b) => {
    const aLvl = a.levelId === activeLevelId ? 0 : 1;
    const bLvl = b.levelId === activeLevelId ? 0 : 1;
    if (aLvl !== bLvl) return aLvl - bLvl;
    return a.code.localeCompare(b.code);
  });
  const zoneById = new Map(project.zones.map((z) => [z.id, z]));
  const openingsCount = (project.openings ?? []).length;
  const blockedCount = blockedZoneIds.length + blockedOpeningIds.length;
  const hasDetour = blockedCount > 0;
  const extraHops = hasDetour && result && nominalResult ? result.hops - nominalResult.hops : 0;

  return (
    <div
      className="kjl-bevel absolute top-16 right-4 w-[320px] max-w-[92vw] max-h-[78vh] overflow-y-auto rounded-2xl border studio-border studio-glass shadow-2xl p-3.5 z-20 space-y-3"
      role="region"
      aria-label={fr ? 'Parcours PMR et évacuation' : 'PMR and evacuation path'}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-violet-600 text-white flex items-center justify-center shrink-0">
            <Accessibility className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-bold studio-ink truncate">
            {fr ? 'Parcours PMR / Évacuation' : 'PMR / Evacuation Path'}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onClear}
            title={fr ? 'Réinitialiser' : 'Reset'}
            className="p-1 rounded-lg studio-ink-muted hover:text-violet-600 hover:bg-slate-500/10 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title={fr ? 'Fermer' : 'Close'}
            className="p-1 rounded-lg studio-ink-muted hover:bg-slate-500/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {openingsCount === 0 && (
        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[10.5px] text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            {fr
              ? 'Aucune ouverture enregistrée. Posez ou enregistrez des portes/sas (avec largeur ≥ 0,90 m) pour calculer un parcours.'
              : 'No registered openings yet. Place or register doors/airlocks (width ≥ 0.90 m) to compute paths.'}
          </span>
        </div>
      )}

      <div className="space-y-2 text-[11px]">
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-medium studio-ink-2">{fr ? 'Zone de départ' : 'Start zone'}</span>
            <button
              type="button"
              onClick={() => onSetPickTarget(pickTarget === 'from' ? null : 'from')}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                pickTarget === 'from'
                  ? 'bg-violet-600 border-violet-600 text-white'
                  : 'studio-border studio-ink-2 hover:border-violet-500/50'
              }`}
            >
              {pickTarget === 'from'
                ? (fr ? 'Cliquer une zone…' : 'Click a zone…')
                : (fr ? 'Choisir sur le plan' : 'Pick on plan')}
            </button>
          </div>
          <select
            value={fromZoneId}
            onChange={(e) => onChangeFrom(e.target.value)}
            className="studio-input w-full px-2 py-1 text-[11px]"
          >
            <option value="">{fr ? '— Sélectionner —' : '— Select —'}</option>
            {sortedZones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.code} · {z.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-medium studio-ink-2">{fr ? 'Destination' : 'Destination'}</span>
            <button
              type="button"
              onClick={() => onSetPickTarget(pickTarget === 'to' ? null : 'to')}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                pickTarget === 'to'
                  ? 'bg-violet-600 border-violet-600 text-white'
                  : 'studio-border studio-ink-2 hover:border-violet-500/50'
              }`}
            >
              {pickTarget === 'to'
                ? (fr ? 'Cliquer une zone…' : 'Click a zone…')
                : (fr ? 'Choisir sur le plan' : 'Pick on plan')}
            </button>
          </div>
          <select
            value={toZoneId}
            onChange={(e) => onChangeTo(e.target.value)}
            className="studio-input w-full px-2 py-1 text-[11px]"
          >
            <option value={PMR_EXTERIOR}>{fr ? 'EXT · Sortie vers l’extérieur' : 'EXT · Exterior egress'}</option>
            {sortedZones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.code} · {z.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="studio-ink-2">{fr ? 'Largeur mini conforme' : 'Min compliant width'}</span>
          <div className="inline-flex items-center gap-1">
            <input
              type="number"
              min={0.6}
              max={3}
              step={0.05}
              value={minWidthM}
              onChange={(e) => onChangeMinWidth(Math.max(0.5, Number(e.target.value) || 0.9))}
              className="studio-input w-16 px-1.5 py-0.5 font-mono text-[11px] text-right"
            />
            <span className="font-mono text-[10px] studio-ink-muted">m</span>
          </div>
        </div>
      </div>

      {/* Closure & detour simulator */}
      {(onToggleBlockedZone || onToggleBlockedOpening) && (
        <div className="rounded-xl border studio-border studio-surface-alt overflow-hidden">
          <button
            type="button"
            onClick={() => setSimOpen((v) => !v)}
            className="w-full px-2.5 py-2 flex items-center justify-between text-[11px] font-semibold studio-ink hover:bg-slate-500/10 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <Ban className={`w-3.5 h-3.5 ${blockedCount > 0 ? 'text-rose-500' : 'studio-ink-muted'}`} />
              {fr ? 'Simuler fermetures & déviations' : 'Simulate closures & detours'}
              {blockedCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 font-mono text-[9.5px]">
                  {blockedCount}
                </span>
              )}
            </span>
            <ChevronDown className={`w-3.5 h-3.5 studio-ink-muted transition-transform ${simOpen ? 'rotate-180' : ''}`} />
          </button>
          {simOpen && (
            <div className="px-2.5 pb-2.5 space-y-2 border-t studio-border pt-2 text-[10px]">
              <div className="flex items-center justify-between">
                <span className="studio-ink-muted">{fr ? 'Cochez pour fermer temporairement' : 'Toggle to close temporarily'}</span>
                {blockedCount > 0 && onClearBlocked && (
                  <button type="button" onClick={onClearBlocked} className="text-sky-500 hover:underline font-semibold cursor-pointer">
                    {fr ? 'Tout rouvrir' : 'Reopen all'}
                  </button>
                )}
              </div>
              {onToggleBlockedOpening && sortedOpenings.length > 0 && (
                <div className="space-y-1">
                  <div className="font-semibold uppercase tracking-wider text-[9.5px] studio-ink-muted">{fr ? 'Portes / Baies' : 'Doors / Bays'}</div>
                  <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1">
                    {sortedOpenings.slice(0, 24).map((op) => {
                      const blocked = blockedOpeningIds.includes(op.id);
                      return (
                        <button
                          key={op.id}
                          type="button"
                          onClick={() => onToggleBlockedOpening(op.id)}
                          className={`px-1.5 py-0.5 rounded border font-mono cursor-pointer transition-colors ${
                            blocked
                              ? 'bg-rose-600 border-rose-600 text-white'
                              : 'studio-border studio-ink-2 hover:border-rose-500/50'
                          }`}
                        >
                          {op.code}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {onToggleBlockedZone && sortedZones.length > 0 && (
                <div className="space-y-1">
                  <div className="font-semibold uppercase tracking-wider text-[9.5px] studio-ink-muted">{fr ? 'Zones (travaux / incident)' : 'Zones (works / incident)'}</div>
                  <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1">
                    {sortedZones.slice(0, 24).map((z) => {
                      const blocked = blockedZoneIds.includes(z.id);
                      return (
                        <button
                          key={z.id}
                          type="button"
                          onClick={() => onToggleBlockedZone(z.id)}
                          className={`px-1.5 py-0.5 rounded border font-mono cursor-pointer transition-colors ${
                            blocked
                              ? 'bg-rose-600 border-rose-600 text-white'
                              : 'studio-border studio-ink-2 hover:border-rose-500/50'
                          }`}
                        >
                          {z.code}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Result */}
      {fromZoneId && toZoneId && (
        <div
          className={`p-2.5 rounded-xl border text-[11px] space-y-1.5 ${
            result
              ? hasDetour
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:text-rose-200'
          }`}
        >
          {result ? (
            <>
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {hasDetour
                    ? (fr
                      ? `Déviation PMR active (${result.hops} franch.${extraHops > 0 ? `, +${extraHops}` : ''})`
                      : `PMR detour active (${result.hops} hop${result.hops > 1 ? 's' : ''}${extraHops > 0 ? `, +${extraHops}` : ''})`)
                    : (fr
                      ? `Parcours conforme trouvé (${result.hops} franchissement${result.hops > 1 ? 's' : ''})`
                      : `Compliant path found (${result.hops} crossing${result.hops > 1 ? 's' : ''})`)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1 text-[10px] font-mono">
                {result.zonePath.map((zid, idx) => (
                  <React.Fragment key={`${zid}-${idx}`}>
                    {idx > 0 && <ArrowRight className="w-2.5 h-2.5 opacity-60" />}
                    <span className="px-1.5 py-0.5 rounded bg-white/60 dark:bg-slate-900/50">
                      {zid === PMR_EXTERIOR ? 'EXT' : (zoneById.get(zid)?.code ?? zid)}
                    </span>
                  </React.Fragment>
                ))}
              </div>
              <div className="text-[10px] opacity-90 flex items-center gap-1.5">
                <Route className="w-3 h-3 shrink-0" />
                {result.bottleneckWidthM !== null
                  ? (fr
                    ? `Étranglement min : ${result.bottleneckWidthM.toFixed(2)} m`
                    : `Min bottleneck: ${result.bottleneckWidthM.toFixed(2)} m`)
                  : (fr ? 'Liaison verticale sans largeur déclarée.' : 'Vertical step-free link (undeclared width).')}
              </div>
            </>
          ) : (
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {hasDetour && nominalResult
                  ? (fr
                    ? `Rupture de continuité PMR : les fermetures simulées coupent le parcours (nominal : ${nominalResult.hops} franch.).`
                    : `PMR break: simulated closures sever the path (nominal: ${nominalResult.hops} hops).`)
                  : (fr
                    ? `Aucun parcours PMR conforme (≥ ${minWidthM.toFixed(2)} m) trouvé entre ces points.`
                    : `No compliant PMR path (≥ ${minWidthM.toFixed(2)} m) found between these points.`)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
