import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CopyMinus,
  Layers,
  MousePointerClick,
  Scissors,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import type { AirportProject, AppLanguage } from '../schema/types';
import { auditZones } from '../engines/zoneAuditEngine';
import { analyzeTopoCoverage } from '../engines/topoTwinEngine';

interface ZoneAuditModalProps {
  open: boolean;
  onClose: () => void;
  project: AirportProject;
  activeLevelId: string;
  lang: AppLanguage;
  onSelectZones: (ids: string[]) => void;
  onDeleteZones: (ids: string[]) => void;
  onAutoNameZones: (ids?: string[], overwriteVerified?: boolean) => void;
  onFixSlivers?: (levelId?: string) => void;
}

export function ZoneAuditModal({
  open,
  onClose,
  project,
  activeLevelId,
  lang,
  onSelectZones,
  onDeleteZones,
  onAutoNameZones,
  onFixSlivers,
}: ZoneAuditModalProps) {
  const fr = lang === 'fr';
  const [scope, setScope] = useState<'level' | 'all'>('level');
  const [minAreaM2, setMinAreaM2] = useState(2.0);
  const [overwriteVerified, setOverwriteVerified] = useState(false);

  const report = useMemo(() => {
    if (!open) return null;
    return auditZones(project.zones, project.geometries, project.layers, {
      minAreaM2,
      levelId: scope === 'level' ? activeLevelId : undefined,
    });
  }, [open, project.zones, project.geometries, project.layers, minAreaM2, scope, activeLevelId]);

  const sliverInfo = useMemo(() => {
    if (!open) return null;
    const topo = analyzeTopoCoverage(project, scope === 'level' ? { levelId: activeLevelId } : undefined);
    const slivers = topo.overlaps.filter((ov) => ov.isSliver);
    const zoneIds = [...new Set(slivers.flatMap((s) => [s.zoneAId, s.zoneBId]))];
    const totalM2 = slivers.reduce((acc, s) => acc + s.overlapM2, 0);
    return { count: slivers.length, totalM2, zoneIds };
  }, [open, project, scope, activeLevelId]);

  if (!open || !report) return null;

  const zoneById = new Map(project.zones.map((z) => [z.id, z]));
  const activeLevel = project.levels.find((l) => l.id === activeLevelId);
  const cadTextCount = project.cadTexts?.length ?? 0;

  return (
    <div
      className="kjl-backdrop-in fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="kjl-modal-in kjl-glass-card kjl-glass w-full max-w-2xl max-h-[86vh] rounded-2xl border studio-border studio-surface shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={fr ? 'Audit et nettoyage des zones' : 'Zone audit and cleanup'}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b studio-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Wand2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold studio-ink truncate">
                {fr ? 'Audit & nettoyage des zones' : 'Zone audit & cleanup'}
              </h2>
              <p className="text-[11px] studio-ink-muted truncate">
                {report.totalZones} {fr ? 'zone(s) analysée(s)' : 'zone(s) analyzed'} · {cadTextCount}{' '}
                {fr ? 'texte(s) CAD en mémoire' : 'CAD text(s) cached'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg studio-ink-muted hover:bg-slate-500/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scope & threshold controls */}
        <div className="px-5 py-2.5 border-b studio-border studio-surface-alt flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="inline-flex items-center gap-1 p-0.5 rounded-lg border studio-border studio-surface">
            <button
              type="button"
              onClick={() => setScope('level')}
              className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                scope === 'level' ? 'bg-sky-600 text-white' : 'studio-ink-2 hover:bg-slate-500/10'
              }`}
            >
              {fr ? `Niveau ${activeLevel?.code ?? 'actif'}` : `Level ${activeLevel?.code ?? 'active'}`}
            </button>
            <button
              type="button"
              onClick={() => setScope('all')}
              className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                scope === 'all' ? 'bg-sky-600 text-white' : 'studio-ink-2 hover:bg-slate-500/10'
              }`}
            >
              {fr ? 'Tout le projet' : 'Whole project'}
            </button>
          </div>
          <label className="inline-flex items-center gap-2 studio-ink-2">
            <span>{fr ? 'Seuil micro-zone :' : 'Micro-zone threshold:'}</span>
            <input
              type="number"
              min={0.1}
              max={100}
              step={0.5}
              value={minAreaM2}
              onChange={(e) => setMinAreaM2(Math.max(0.1, Number(e.target.value) || 0.1))}
              className="studio-input w-20 px-2 py-1 font-mono text-[11px] text-right"
            />
            <span className="font-mono studio-ink-muted">m²</span>
          </label>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* 4 summary cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Duplicates */}
            <div className="p-3.5 rounded-xl border studio-border studio-surface-alt space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CopyMinus className={`w-4 h-4 shrink-0 ${report.duplicateZoneIds.length > 0 ? 'text-amber-500' : 'text-emerald-500'}`} />
                  <div>
                    <div className="text-xs font-bold studio-ink">
                      {fr ? 'Doublons détectés' : 'Duplicates detected'}
                    </div>
                    <div className="text-[10.5px] studio-ink-muted">
                      {report.duplicateGroups.length} {fr ? 'groupe(s)' : 'group(s)'} · {report.duplicateZoneIds.length}{' '}
                      {fr ? 'à supprimer' : 'removable'}
                    </div>
                  </div>
                </div>
                <span className={`font-mono text-sm font-bold ${report.duplicateZoneIds.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {report.duplicateZoneIds.length}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={report.duplicateZoneIds.length === 0}
                  onClick={() => { onSelectZones(report.duplicateZoneIds); onClose(); }}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink hover:bg-slate-500/10 disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <MousePointerClick className="w-3.5 h-3.5" />
                  {fr ? 'Sélectionner' : 'Select'}
                </button>
                <button
                  type="button"
                  disabled={report.duplicateZoneIds.length === 0}
                  onClick={() => onDeleteZones(report.duplicateZoneIds)}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {fr ? 'Nettoyer' : 'Clean up'}
                </button>
              </div>
            </div>

            {/* Micro-zones */}
            <div className="p-3.5 rounded-xl border studio-border studio-surface-alt space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Scissors className={`w-4 h-4 shrink-0 ${report.microZoneIds.length > 0 ? 'text-rose-500' : 'text-emerald-500'}`} />
                  <div>
                    <div className="text-xs font-bold studio-ink">
                      {fr ? `Micro-zones (< ${minAreaM2} m²)` : `Micro-zones (< ${minAreaM2} m²)`}
                    </div>
                    <div className="text-[10.5px] studio-ink-muted">
                      {fr ? 'Résidus de hachures ou fentes CAD' : 'Hatch slivers or CAD artifacts'}
                    </div>
                  </div>
                </div>
                <span className={`font-mono text-sm font-bold ${report.microZoneIds.length > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {report.microZoneIds.length}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={report.microZoneIds.length === 0}
                  onClick={() => { onSelectZones(report.microZoneIds); onClose(); }}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink hover:bg-slate-500/10 disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <MousePointerClick className="w-3.5 h-3.5" />
                  {fr ? 'Sélectionner' : 'Select'}
                </button>
                <button
                  type="button"
                  disabled={report.microZoneIds.length === 0}
                  onClick={() => onDeleteZones(report.microZoneIds)}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {fr ? 'Supprimer' : 'Delete'}
                </button>
              </div>
            </div>

            {/* Unclassified */}
            <div className="p-3.5 rounded-xl border studio-border studio-surface-alt space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className={`w-4 h-4 shrink-0 ${report.unclassifiedZoneIds.length > 0 ? 'text-sky-500' : 'text-emerald-500'}`} />
                  <div>
                    <div className="text-xs font-bold studio-ink">
                      {fr ? 'Zones non classées' : 'Unclassified zones'}
                    </div>
                    <div className="text-[10.5px] studio-ink-muted">
                      {fr ? 'À catégoriser par édition en lot' : 'Ready for bulk categorization'}
                    </div>
                  </div>
                </div>
                <span className={`font-mono text-sm font-bold ${report.unclassifiedZoneIds.length > 0 ? 'text-sky-600 dark:text-sky-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {report.unclassifiedZoneIds.length}
                </span>
              </div>
              <button
                type="button"
                disabled={report.unclassifiedZoneIds.length === 0}
                onClick={() => { onSelectZones(report.unclassifiedZoneIds); onClose(); }}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink hover:bg-slate-500/10 disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                <MousePointerClick className="w-3.5 h-3.5" />
                {fr ? 'Sélectionner pour éditer en lot' : 'Select for bulk edit'}
              </button>
            </div>

            {/* Auto-naming from CAD texts */}
            <div className="p-3.5 rounded-xl border studio-border studio-surface-alt space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className={`w-4 h-4 shrink-0 ${report.unnamedZoneIds.length > 0 ? 'text-indigo-500' : 'text-emerald-500'}`} />
                  <div>
                    <div className="text-xs font-bold studio-ink">
                      {fr ? 'Auto-nommage AutoCAD' : 'AutoCAD auto-naming'}
                    </div>
                    <div className="text-[10.5px] studio-ink-muted">
                      {report.unnamedZoneIds.length} {fr ? 'nom(s) générique(s) détecté(s)' : 'generic name(s) found'}
                    </div>
                  </div>
                </div>
                <span className={`font-mono text-sm font-bold ${report.unnamedZoneIds.length > 0 ? 'text-indigo-600 dark:text-indigo-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {report.unnamedZoneIds.length}
                </span>
              </div>
              <label className="flex items-center gap-1.5 text-[10.5px] studio-ink-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overwriteVerified}
                  onChange={(e) => setOverwriteVerified(e.target.checked)}
                  className="accent-indigo-600"
                />
                {fr ? 'Écraser aussi les zones vérifiées' : 'Also overwrite verified zones'}
              </label>
              <button
                type="button"
                disabled={report.totalZones === 0}
                onClick={() => onAutoNameZones(scope === 'level' ? project.zones.filter((z) => z.levelId === activeLevelId).map((z) => z.id) : undefined, overwriteVerified)}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-default"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {fr ? 'Auto-nommer & reclasser' : 'Auto-name & classify'}
              </button>
            </div>
          </div>

          {/* TopoTwin sliver auto-fix bar */}
          {sliverInfo && onFixSlivers && (
            <div className="p-3.5 rounded-xl border studio-border studio-surface-alt flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-bold studio-ink flex items-center gap-2">
                  <Sparkles className={`w-4 h-4 shrink-0 ${sliverInfo.count > 0 ? 'text-teal-500' : 'text-emerald-500'}`} />
                  {fr ? 'Micro-recouvrements TopoTwin (slivers)' : 'TopoTwin micro-overlaps (slivers)'}
                </div>
                <div className="text-[10.5px] studio-ink-muted mt-0.5">
                  {sliverInfo.count > 0
                    ? (fr
                      ? `${sliverInfo.count} paire(s) détectée(s) · ${sliverInfo.totalM2.toFixed(2)} m² au total — recalage des sommets sans supprimer aucune zone.`
                      : `${sliverInfo.count} pair(s) detected · ${sliverInfo.totalM2.toFixed(2)} m² total — snaps overlapping vertices with zero zone deletion.`)
                    : (fr ? 'Aucun micro-recouvrement (sliver) détecté.' : 'No micro-overlaps (slivers) detected.')}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={sliverInfo.count === 0}
                  onClick={() => { onSelectZones(sliverInfo.zoneIds); onClose(); }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink hover:bg-slate-500/10 disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <MousePointerClick className="w-3.5 h-3.5" />
                  {fr ? 'Voir' : 'Select'}
                </button>
                <button
                  type="button"
                  disabled={sliverInfo.count === 0}
                  onClick={() => onFixSlivers(scope === 'level' ? activeLevelId : undefined)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold disabled:opacity-40 cursor-pointer disabled:cursor-default"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  {fr ? 'Corriger auto' : 'Auto-fix'}
                </button>
              </div>
            </div>
          )}

          {/* Duplicate group preview */}
          {report.duplicateGroups.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[10px] font-bold tracking-wider uppercase studio-ink-muted flex items-center gap-1.5">
                <AlertTriangle className="w-3 h-3 text-amber-500" />
                {fr ? 'Aperçu des doublons (la meilleure zone est conservée)' : 'Duplicate preview (best zone is kept)'}
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                {report.duplicateGroups.slice(0, 40).map((grp) => {
                  const keep = zoneById.get(grp.keepZoneId);
                  return (
                    <div
                      key={grp.key}
                      className="px-2.5 py-1.5 rounded-lg border studio-border studio-surface flex items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="min-w-0 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        <span className="font-mono font-semibold studio-ink truncate">
                          {keep?.code ?? grp.keepZoneId}
                        </span>
                        <span className="studio-ink-muted truncate">
                          {keep?.name ?? ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono">
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          {grp.reason === 'hatch-contour' ? (fr ? 'hachure/contour' : 'hatch/contour') : (fr ? 'identique' : 'exact')}
                        </span>
                        <span className="studio-ink-muted">+{grp.duplicateZoneIds.length}</span>
                        <span className="studio-ink-2">{grp.areaMeters2.toFixed(1)} m²</span>
                      </div>
                    </div>
                  );
                })}
                {report.duplicateGroups.length > 40 && (
                  <div className="text-[10px] studio-ink-muted text-center py-1">
                    {fr
                      ? `… et ${report.duplicateGroups.length - 40} autre(s) groupe(s).`
                      : `… and ${report.duplicateGroups.length - 40} more group(s).`}
                  </div>
                )}
              </div>
            </div>
          )}

          {report.duplicateGroups.length === 0 && report.microZoneIds.length === 0 && (
            <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/8 text-emerald-700 dark:text-emerald-300 flex items-center gap-2 text-xs">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {fr
                ? 'Aucun doublon ni micro-zone détecté sur ce périmètre.'
                : 'No duplicates or micro-zones detected in this scope.'}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t studio-border studio-surface-alt flex items-center justify-between gap-2 text-[11px] studio-ink-muted">
          <span>
            {fr
              ? 'Toutes les actions de nettoyage sont annulables (Ctrl+Z).'
              : 'All cleanup actions can be undone (Ctrl+Z).'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border studio-border studio-surface studio-ink font-medium hover:bg-slate-500/10 cursor-pointer"
          >
            {fr ? 'Fermer' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
