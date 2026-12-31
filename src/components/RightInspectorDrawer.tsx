import React, { useState } from 'react';
import { AlertTriangle, ArrowUpDown, BadgeCheck, Car, CheckCircle2, Combine, Crosshair, Eye, EyeOff, Layers, PlaneTakeoff, Scissors, Shield, ShieldAlert, ShieldCheck, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import type {
  AccessRestriction,
  AirportProject,
  AppLanguage,
  CirculationNode,
  CirculationSegment,
  DrawnFlowLine,
  Equipment,
  FlowAnimationDir,
  FlowArrowHead,
  FlowLineStyle,
  FlowRoutingMode,
  Opening,
  OpeningDirection,
  OpeningKind,
  OpeningState,
  ProgressRecord,
  TerminalFlowCategory,
  VerticalElementCategory,
  Zone,
} from '../schema/types';
import {
  LINE_STYLE_OPTIONS,
  TERMINAL_FLOW_PRESETS,
  VERTICAL_ELEMENT_PRESETS,
} from '../engines/cadDrawingEngine';
import {
  getHighestSecurityBadgeTier,
  getRequiredSecurityBadgeForEquipment,
  getRequiredSecurityBadgeForFlowLine,
  getRequiredSecurityBadgeForNode,
  getRequiredSecurityBadgeForSegment,
  getRequiredSecurityBadgeForZone,
  isAirsideZone,
  RESTRICTED_ACCESS_LEVELS,
  SECURITY_BADGE_META,
  verifyAirsideZoneAccess,
  type SecurityBadgeInfo,
} from '../engines/airsideSecurityEngine';
import type { SelectionTarget } from './PlanCanvas';
import { ACCESS_LABELS } from '../i18n';

interface RightInspectorDrawerProps {
  project: AirportProject;
  selectedTargets: SelectionTarget[];
  onClose: () => void;
  onUpdateZone: (id: string, patch: Partial<Zone>) => void;
  onBulkUpdateZones?: (ids: string[], patch: { categoryId?: string; lotId?: string; accessRestriction?: AccessRestriction; verifiedByUser?: boolean }) => void;
  onMergeZones?: (ids: string[]) => void;
  onSplitZone?: (id: string, mode: 'horizontal' | 'vertical' | 'canvas') => void;
  onAutoNameZones?: (ids?: string[], overwriteVerified?: boolean) => void;
  onOpenZoneAudit?: () => void;
  onDeleteZone?: (id: string) => void;
  onDeleteZones?: (ids: string[]) => void;
  onUpdateProgress: (zoneId: string, patch: Partial<ProgressRecord>) => void;
  onUpdateNode: (id: string, patch: Partial<CirculationNode>) => void;
  onUpdateSegment: (id: string, patch: Partial<CirculationSegment>) => void;
  onUpdateEquipment: (id: string, patch: Partial<Equipment>) => void;
  onDeleteEquipment: (id: string) => void;
  onUpdateFlowLine?: (id: string, patch: Partial<DrawnFlowLine>) => void;
  onDeleteFlowLine?: (id: string) => void;
  onUpdateOpening?: (id: string, patch: Partial<Opening>) => void;
  onDeleteOpening?: (id: string) => void;
  onJumpToLevel: (lvId: string) => void;
  domainFilter?: 'ALL' | 'AIRSIDE' | 'LANDSIDE';
  onSetDomainFilter?: (next: 'ALL' | 'AIRSIDE' | 'LANDSIDE') => void;
  showZoneRestrictions?: boolean;
  onToggleZoneRestrictions?: () => void;
  lang: AppLanguage;
}

const ZONE_COLOR_SWATCHES = ['#0284C7', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#22C55E', '#CA8A04'];

function ProvenanceBadge({ src }: { src: string }) {
  const col =
    src === 'DEMO_SAMPLE' ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/40' :
    src === 'USER_INPUT' ? 'bg-sky-500/15 text-sky-800 dark:text-sky-200 border-sky-500/40' :
    src === 'ESTIMATED' ? 'bg-purple-500/15 text-purple-800 dark:text-purple-200 border-purple-500/40' :
    'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border-emerald-500/40';
  return <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono font-semibold ${col}`}>{src.replace('_', ' ')}</span>;
}

function MandatorySecurityBadgeCard({
  badge,
  lang,
  subtitle,
  isOverridden,
  onOverrideTier,
}: {
  badge: SecurityBadgeInfo;
  lang: AppLanguage;
  subtitle?: string;
  isOverridden?: boolean;
  onOverrideTier?: (tier: 'AIRSIDE_ALPHA' | 'AIRSIDE_BRAVO' | 'AIRSIDE_CHARLIE' | 'LANDSIDE_PUBLIC' | undefined) => void;
}) {
  const surfaceCls =
    badge.tier === 'AIRSIDE_ALPHA'
      ? 'border-red-500/40 bg-red-500/8'
      : badge.tier === 'AIRSIDE_BRAVO'
        ? 'border-indigo-500/40 bg-indigo-500/8'
        : badge.tier === 'AIRSIDE_CHARLIE'
          ? 'border-amber-500/40 bg-amber-500/10'
          : 'border-emerald-500/30 bg-emerald-500/8';

  const emblemCls =
    badge.tier === 'AIRSIDE_ALPHA'
      ? 'bg-red-600 text-white'
      : badge.tier === 'AIRSIDE_BRAVO'
        ? 'bg-indigo-600 text-white'
        : badge.tier === 'AIRSIDE_CHARLIE'
          ? 'bg-amber-500 text-slate-950'
          : 'bg-emerald-600 text-white';

  const tagCls =
    badge.tier === 'AIRSIDE_ALPHA'
      ? 'bg-red-500/15 text-red-700 dark:text-red-200 border border-red-500/30'
      : badge.tier === 'AIRSIDE_BRAVO'
        ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-200 border border-indigo-500/30'
        : badge.tier === 'AIRSIDE_CHARLIE'
          ? 'bg-amber-500/20 text-amber-900 dark:text-amber-200 border border-amber-500/35'
          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-200 border border-emerald-500/30';

  return (
    <div
      data-testid="mandatory-security-badge"
      data-badge-tier={badge.tier}
      className={`rounded-xl border overflow-hidden shadow-xs ${surfaceCls}`}
    >
      {/* Top pass lanyard strip */}
      <div
        className="px-2.5 py-1 flex items-center justify-between text-[9px] font-mono font-bold tracking-wider uppercase text-white"
        style={{ backgroundColor: badge.accentHex }}
      >
        <span className="inline-flex items-center gap-1">
          <BadgeCheck className="w-3 h-3 shrink-0" />
          {lang === 'fr' ? 'Badge de sécurité obligatoire' : 'Mandatory security badge'}
        </span>
        {isOverridden ? (
          <span className="px-1 py-0.2 rounded bg-white/25 text-[8px] font-bold">
            {lang === 'fr' ? 'FORÇAGE' : 'OVERRIDE'}
          </span>
        ) : (
          <span className="w-4 h-1 rounded-full bg-white/45" aria-hidden="true" />
        )}
      </div>

      {/* Pass body */}
      <div className="p-2.5 flex items-start gap-2.5">
        <div
          className={`w-10 h-10 rounded-lg shrink-0 flex flex-col items-center justify-center shadow-sm font-mono leading-none ${emblemCls}`}
        >
          <span className="text-[17px] font-black">{badge.code}</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <span className="text-xs font-bold studio-ink">
              {lang === 'fr' ? badge.nameFr : badge.nameEn}
            </span>
            <span className={`px-1.5 py-0.5 rounded font-mono text-[9px] font-bold uppercase tracking-wide ${tagCls}`}>
              {lang === 'fr' ? badge.clearanceTagFr : badge.clearanceTagEn}
            </span>
          </div>
          {subtitle && (
            <div className="text-[10px] font-mono studio-ink-muted">{subtitle}</div>
          )}
          <div className="text-[10.5px] leading-snug studio-ink-2">
            {lang === 'fr' ? badge.descFr : badge.descEn}
          </div>
          <div className="flex items-center gap-1 pt-0.5 flex-wrap" aria-label={lang === 'fr' ? 'Niveaux de badge' : 'Badge tiers'}>
            {onOverrideTier && (
              <button
                type="button"
                onClick={() => onOverrideTier(undefined)}
                data-testid="badge-override-auto"
                className={`px-1.5 py-0.5 rounded font-mono text-[8.5px] font-bold border transition-colors cursor-pointer ${
                  !isOverridden
                    ? 'bg-slate-800 text-white border-slate-800 dark:bg-slate-200 dark:text-slate-950 dark:border-slate-200'
                    : 'studio-border studio-ink-muted hover:studio-ink'
                }`}
              >
                Auto
              </button>
            )}
            {(['AIRSIDE_ALPHA', 'AIRSIDE_BRAVO', 'AIRSIDE_CHARLIE', 'LANDSIDE_PUBLIC'] as const).map((t) => {
              const meta = SECURITY_BADGE_META[t];
              const active = badge.tier === t;
              if (onOverrideTier) {
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onOverrideTier(t)}
                    data-testid={`badge-override-${meta.code}`}
                    title={lang === 'fr' ? `Forcer badge ${meta.nameFr}` : `Force ${meta.nameEn} badge`}
                    className={`px-1.5 py-0.5 rounded font-mono text-[8.5px] font-bold border transition-all cursor-pointer ${
                      active ? 'text-white border-transparent shadow-xs' : 'studio-border studio-ink-muted hover:studio-ink opacity-85 hover:opacity-100'
                    }`}
                    style={active ? { backgroundColor: meta.accentHex } : undefined}
                  >
                    {meta.code}
                  </button>
                );
              }
              if (t === 'LANDSIDE_PUBLIC') return null;
              return (
                <span
                  key={t}
                  className={`px-1.5 py-0.5 rounded font-mono text-[8.5px] font-bold border transition-opacity ${
                    active ? 'text-white border-transparent' : 'studio-border studio-ink-muted opacity-65'
                  }`}
                  style={active ? { backgroundColor: meta.accentHex } : undefined}
                >
                  {meta.code} · {t === 'AIRSIDE_ALPHA' ? 'Alpha' : t === 'AIRSIDE_BRAVO' ? 'Bravo' : 'Charlie'}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export function RightInspectorDrawer({
  project, selectedTargets, onClose, onUpdateZone, onBulkUpdateZones, onMergeZones,
  onSplitZone, onAutoNameZones, onOpenZoneAudit, onDeleteZone, onDeleteZones, onUpdateProgress,
  onUpdateNode, onUpdateSegment, onUpdateEquipment, onDeleteEquipment,
  onUpdateFlowLine, onDeleteFlowLine, onUpdateOpening, onDeleteOpening, onJumpToLevel,
  domainFilter = 'ALL', onSetDomainFilter, showZoneRestrictions = true, onToggleZoneRestrictions,
  lang,
}: RightInspectorDrawerProps) {
  const [bulkCatId, setBulkCatId] = useState('');
  const [bulkLotId, setBulkLotId] = useState('');
  const [bulkAccess, setBulkAccess] = useState('');
  const primary = selectedTargets[0];

  if (!primary) {
    return (
      <aside className="kjl-drawer-in kjl-bevel w-[304px] shrink-0 border-l studio-border studio-surface flex flex-col items-center justify-center p-6 text-center z-10">
        <Layers className="w-8 h-8 studio-ink-muted opacity-65 mb-2" />
        <p className="text-xs font-semibold studio-ink">{lang === 'fr' ? 'Aucune sélection' : 'Nothing selected'}</p>
        <p className="text-[11px] studio-ink-muted mt-1 leading-relaxed">
          {lang === 'fr'
            ? 'Cliquez sur une zone, un nœud, un segment ou un équipement BHS pour afficher et éditer ses propriétés. Plusieurs objets superposés au même endroit ? Tab (Maj+Tab) bascule la sélection entre eux.'
            : 'Click any zone, node, segment, or BHS equipment to inspect and edit its properties. Several objects stacked at the same spot? Tab (Shift+Tab) cycles the selection between them.'}
        </p>
        {onOpenZoneAudit && (
          <button
            type="button"
            onClick={onOpenZoneAudit}
            className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-amber-500/50 text-[11px] font-medium studio-ink cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5 text-amber-500" />
            {lang === 'fr' ? 'Audit & nettoyage zones' : 'Zone audit & cleanup'}
          </button>
        )}
      </aside>
    );
  }

  // Multi-zone summary
  if (selectedTargets.length > 1 && selectedTargets.every((t) => t.kind === 'ZONE')) {
    const catById = new Map(project.categories.map((c) => [c.id, c]));
    const zones = selectedTargets.map((t) => project.zones.find((z) => z.id === t.id)).filter(Boolean) as Zone[];
    const totalArea = zones.reduce((s, z) => s + z.areaMeters2, 0);
    const airCount = zones.filter((z) => isAirsideZone(z, catById)).length;
    const landCount = zones.length - airCount;
    const highestBadge = SECURITY_BADGE_META[
      getHighestSecurityBadgeTier(zones.map((z) => getRequiredSecurityBadgeForZone(z, catById).tier))
    ];
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between">
          <div>
            <div className="text-xs font-bold studio-ink">{zones.length} {lang === 'fr' ? 'zones sélectionnées' : 'zones selected'}</div>
            <div className="font-mono text-[10px] studio-ink-muted">{totalArea.toFixed(1)} m² total</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="px-3 pt-3">
          <MandatorySecurityBadgeCard
            badge={highestBadge}
            lang={lang}
            subtitle={lang === 'fr' ? 'Niveau max requis sur la sélection' : 'Highest tier required across selection'}
          />
        </div>
        {onSetDomainFilter && (
          <div className="px-3 pt-3 pb-1">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg border studio-border studio-surface-alt">
              <button
                type="button"
                onClick={() => onSetDomainFilter('ALL')}
                className={`py-1 px-1.5 rounded-md text-[10px] font-mono font-semibold cursor-pointer ${
                  domainFilter === 'ALL' ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-950' : 'studio-ink-2 hover:bg-slate-500/10'
                }`}
              >
                {lang === 'fr' ? 'Tout' : 'All'} {zones.length}
              </button>
              <button
                type="button"
                onClick={() => onSetDomainFilter('AIRSIDE')}
                className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-md text-[10px] font-mono font-semibold cursor-pointer ${
                  domainFilter === 'AIRSIDE' ? 'bg-indigo-600 text-white' : 'studio-ink-2 hover:bg-indigo-500/10'
                }`}
              >
                <PlaneTakeoff className="w-2.5 h-2.5" />
                {airCount}
              </button>
              <button
                type="button"
                onClick={() => onSetDomainFilter('LANDSIDE')}
                className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-md text-[10px] font-mono font-semibold cursor-pointer ${
                  domainFilter === 'LANDSIDE' ? 'bg-amber-500 text-slate-950' : 'studio-ink-2 hover:bg-amber-500/10'
                }`}
              >
                <Car className="w-2.5 h-2.5" />
                {landCount}
              </button>
            </div>
          </div>
        )}
        {/* Édition en lot & actions rapides */}
        <div className="px-3 pt-2.5 pb-2 border-b studio-border space-y-2">
          <div className="text-[10px] font-bold tracking-wider uppercase studio-ink-muted">
            {lang === 'fr' ? 'Édition en lot' : 'Bulk edit'}
          </div>
          {onBulkUpdateZones && (
            <div className="space-y-1.5">
              <select
                value={bulkCatId}
                onChange={(e) => setBulkCatId(e.target.value)}
                aria-label={lang === 'fr' ? 'Catégorie en lot' : 'Bulk category'}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                <option value="">{lang === 'fr' ? '— Catégorie (inchangée) —' : '— Category (unchanged) —'}</option>
                {project.categories.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
              <select
                value={bulkLotId}
                onChange={(e) => setBulkLotId(e.target.value)}
                aria-label={lang === 'fr' ? 'Lot en lot' : 'Bulk lot'}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                <option value="">{lang === 'fr' ? '— Lot (inchangé) —' : '— Lot (unchanged) —'}</option>
                {project.lots.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
              <select
                value={bulkAccess}
                onChange={(e) => setBulkAccess(e.target.value)}
                aria-label={lang === 'fr' ? 'Accès en lot' : 'Bulk access'}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                <option value="">{lang === 'fr' ? '— Accès (inchangé) —' : '— Access (unchanged) —'}</option>
                {Object.entries(ACCESS_LABELS).map(([k, v]) => <option key={k} value={k}>{lang === 'fr' ? v.fr : v.en}</option>)}
              </select>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!bulkCatId && !bulkLotId && !bulkAccess}
                  onClick={() => {
                    onBulkUpdateZones(zones.map((z) => z.id), {
                      ...(bulkCatId ? { categoryId: bulkCatId } : {}),
                      ...(bulkLotId ? { lotId: bulkLotId } : {}),
                      ...(bulkAccess ? { accessRestriction: bulkAccess as AccessRestriction } : {}),
                    });
                    setBulkCatId('');
                    setBulkLotId('');
                    setBulkAccess('');
                  }}
                  className="px-2 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-40 text-white text-[10.5px] font-semibold cursor-pointer disabled:cursor-default"
                >
                  {lang === 'fr' ? `Appliquer (${zones.length})` : `Apply (${zones.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => onBulkUpdateZones(zones.map((z) => z.id), { verifiedByUser: true })}
                  className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-emerald-500/50 text-[10.5px] font-medium studio-ink cursor-pointer"
                >
                  <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                  {lang === 'fr' ? 'Vérifiées' : 'Verify'}
                </button>
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
            {onMergeZones && (
              <button
                type="button"
                onClick={() => onMergeZones(zones.map((z) => z.id))}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-semibold cursor-pointer"
              >
                <Combine className="w-3 h-3" />
                {lang === 'fr' ? 'Fusionner' : 'Merge'}
              </button>
            )}
            {onAutoNameZones && (
              <button
                type="button"
                onClick={() => onAutoNameZones(zones.map((z) => z.id), true)}
                className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 hover:bg-violet-500/20 text-violet-700 dark:text-violet-300 text-[10.5px] font-semibold cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                {lang === 'fr' ? 'Auto-nommer' : 'Auto-name'}
              </button>
            )}
          </div>
          {(onDeleteZones || onDeleteZone) && (
            <button
              type="button"
              onClick={() => {
                const ids = zones.map((z) => z.id);
                if (onDeleteZones) onDeleteZones(ids);
                else if (onDeleteZone) ids.forEach((id) => onDeleteZone(id));
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-300 hover:bg-red-500/15 text-[10.5px] font-medium cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              {lang === 'fr' ? `Supprimer les ${zones.length} zones` : `Delete ${zones.length} zones`}
            </button>
          )}
        </div>
        <div className="p-3 overflow-y-auto space-y-1.5 flex-1">
          {zones.map((z) => {
            const isAir = isAirsideZone(z, catById);
            return (
              <div key={z.id} className="px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between gap-2 text-[11px]">
                <span className="font-mono font-semibold studio-ink truncate">{z.code}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`px-1 py-0.2 rounded font-mono text-[9px] font-bold ${
                    isAir ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300' : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                  }`}>
                    {isAir ? 'AIR' : 'LND'}
                  </span>
                  <span className="font-mono studio-ink-muted">{z.areaMeters2.toFixed(1)} m²</span>
                </div>
              </div>
            );
          })}
        </div>
      </aside>
    );
  }

  // Sélection multiple mixte (fenêtre de sélection, Ctrl+A…)
  if (selectedTargets.length > 1) {
    const fr = lang === 'fr';
    const kindLabel: Record<SelectionTarget['kind'], string> = {
      ZONE: fr ? 'Zones' : 'Zones',
      NODE: fr ? 'Nœuds' : 'Nodes',
      SEGMENT: fr ? 'Segments' : 'Segments',
      EQUIPMENT: fr ? 'Équipements' : 'Equipment',
      FLOW_LINE: fr ? 'Flux' : 'Flow lines',
      ISSUE: fr ? 'Anomalies' : 'Issues',
      GEOMETRY: fr ? 'Géométries CAD' : 'CAD geometries',
      OPENING: fr ? 'Ouvertures' : 'Openings',
    };
    const describe = (t: SelectionTarget): string => {
      switch (t.kind) {
        case 'ZONE': return project.zones.find((z) => z.id === t.id)?.code ?? t.id;
        case 'NODE': return project.nodes.find((n) => n.id === t.id)?.code ?? t.id;
        case 'SEGMENT': return project.segments.find((s) => s.id === t.id)?.code ?? t.id;
        case 'EQUIPMENT': return project.equipment.find((e) => e.id === t.id)?.code ?? t.id;
        case 'FLOW_LINE': return (project.drawnFlowLines ?? []).find((f) => f.id === t.id)?.code ?? t.id;
        case 'ISSUE': return project.validationIssues.find((i) => i.id === t.id)?.code ?? t.id;
        case 'GEOMETRY': {
          const g = project.geometries.find((x) => x.id === t.id);
          const layer = g ? project.layers.find((l) => l.id === g.layerId) : undefined;
          return `${layer?.name ?? 'CAD'} · ${g?.entityType ?? ''}`;
        }
        case 'OPENING': return (project.openings ?? []).find((o) => o.id === t.id)?.code ?? t.id;
      }
    };
    const kinds = Object.keys(kindLabel) as SelectionTarget['kind'][];
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-bold studio-ink">{selectedTargets.length} {fr ? 'objets sélectionnés' : 'objects selected'}</div>
            <div className="text-[10px] studio-ink-muted">{fr ? 'Fenêtre de sélection / Ctrl+A' : 'Window selection / Ctrl+A'}</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="px-3 pt-3 flex flex-wrap gap-1.5">
          {kinds.map((k) => {
            const n = selectedTargets.filter((t) => t.kind === k).length;
            if (n === 0) return null;
            return (
              <span key={k} className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 text-[10px] font-semibold">
                {n} {kindLabel[k]}
              </span>
            );
          })}
        </div>
        <div className="p-3 overflow-y-auto space-y-1.5 flex-1">
          {selectedTargets.slice(0, 120).map((t) => (
            <div key={`${t.kind}:${t.id}`} className="px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono font-semibold studio-ink truncate">{describe(t)}</span>
              <span className="font-mono text-[9px] studio-ink-muted shrink-0">{kindLabel[t.kind]}</span>
            </div>
          ))}
          {selectedTargets.length > 120 && (
            <p className="text-[10px] studio-ink-muted text-center pt-1">
              … +{selectedTargets.length - 120} {fr ? 'autres objets' : 'more objects'}
            </p>
          )}
        </div>
        <p className="px-4 pb-3 text-[10px] studio-ink-muted leading-relaxed">
          {fr
            ? 'Cliquez le fond du plan pour effacer la sélection. Les zones restent actionnables en lot (fusion, etc. depuis le panneau de gauche).'
            : 'Click the plan background to clear the selection. Zones remain batch-actionable (merge, etc. from the left panel).'}
        </p>
      </aside>
    );
  }

  // ZONE
  if (primary.kind === 'ZONE') {
    const zone = project.zones.find((z) => z.id === primary.id);
    if (!zone) return null;
    const prog = project.progressRecords.find((r) => r.zoneId === zone.id);
    const issues = project.validationIssues.filter((i) => i.targetRef === zone.id && i.status === 'OPEN');
    const level = project.levels.find((l) => l.id === zone.levelId);

    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-xs font-bold studio-ink">{zone.code}</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-500/10 studio-ink-2">{level?.code}</span>
              <ProvenanceBadge src={zone.identificationSource} />
            </div>
            <div className="text-[11px] studio-ink-muted truncate mt-0.5">{zone.name}</div>
            <div className="text-[10px] text-violet-600 dark:text-violet-300 mt-0.5">
              {lang === 'fr' ? 'Double-cliquez la zone sur le plan pour modifier ses coins.' : 'Double-click the zone on the plan to edit its corners.'}
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Metrics strip */}
          <div className="grid grid-cols-2 gap-2">
            <div className="p-2.5 rounded-lg border studio-border studio-surface-alt">
              <div className="text-[10px] studio-ink-muted">{lang === 'fr' ? 'Surface nette' : 'Net area'}</div>
              <div className="font-mono text-sm font-bold studio-ink tabular-nums">{zone.areaMeters2.toFixed(2)} m²</div>
            </div>
            <div className="p-2.5 rounded-lg border studio-border studio-surface-alt">
              <div className="text-[10px] studio-ink-muted">{lang === 'fr' ? 'Périmètre' : 'Perimeter'}</div>
              <div className="font-mono text-sm font-bold studio-ink tabular-nums">{zone.perimeterMeters.toFixed(2)} m</div>
            </div>
          </div>

          {/* Mandatory Security Badge (Airside Alpha / Bravo / Charlie) */}
          <MandatorySecurityBadgeCard
            badge={getRequiredSecurityBadgeForZone(zone, new Map(project.categories.map((c) => [c.id, c])))}
            lang={lang}
            isOverridden={Boolean(zone.securityBadgeOverride)}
            onOverrideTier={(tier) => onUpdateZone(zone.id, { securityBadgeOverride: tier })}
          />

          {/* Quick Airside / Landside Restriction Filter */}
          {(onToggleZoneRestrictions || onSetDomainFilter) && (() => {
            const zCat = project.categories.find((c) => c.id === zone.categoryId);
            const isAirsideZone =
              RESTRICTED_ACCESS_LEVELS.has(zone.accessRestriction) ||
              zCat?.domain === 'AIRSIDE_CONTROLLED' ||
              zCat?.domain === 'BHS';
            const zoneDomainLabel = isAirsideZone ? 'AIRSIDE' : 'LANDSIDE';
            return (
              <div className="p-2 rounded-lg border studio-border studio-surface-alt space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold studio-ink-muted">
                    <Shield className="w-3 h-3" />
                    <span>{lang === 'fr' ? 'Restrictions A/L' : 'A/L Restrictions'}</span>
                    <span className={`px-1 py-0.2 rounded font-mono text-[9px] font-bold ${
                      isAirsideZone
                        ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                        : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    }`}>
                      {zoneDomainLabel}
                    </span>
                  </div>
                  {onToggleZoneRestrictions && (
                    <button
                      type="button"
                      onClick={onToggleZoneRestrictions}
                      aria-pressed={showZoneRestrictions}
                      data-testid="zone-restrictions-toggle"
                      title={
                        lang === 'fr'
                          ? showZoneRestrictions
                            ? `Masquer les restrictions Airside/Landside sur ${zone.code}`
                            : `Afficher les restrictions Airside/Landside sur ${zone.code}`
                          : showZoneRestrictions
                            ? `Hide Airside/Landside restrictions on ${zone.code}`
                            : `Show Airside/Landside restrictions on ${zone.code}`
                      }
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium border transition-colors cursor-pointer ${
                        showZoneRestrictions
                          ? 'bg-sky-500/15 border-sky-500/35 text-sky-700 dark:text-sky-300'
                          : 'studio-surface studio-border studio-ink-muted hover:studio-ink'
                      }`}
                    >
                      {showZoneRestrictions ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                      <span>{showZoneRestrictions ? (lang === 'fr' ? 'Visibles' : 'Shown') : (lang === 'fr' ? 'Masquées' : 'Hidden')}</span>
                    </button>
                  )}
                </div>
                {onSetDomainFilter && (
                  <div className="grid grid-cols-3 gap-1">
                    {(['ALL', 'AIRSIDE', 'LANDSIDE'] as const).map((mode) => {
                      const active = domainFilter === mode;
                      const cls =
                        mode === 'AIRSIDE'
                          ? active
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                            : 'studio-surface studio-border studio-ink-2 hover:border-indigo-500/40'
                          : mode === 'LANDSIDE'
                            ? active
                              ? 'bg-amber-500 text-slate-950 border-amber-500 shadow-xs'
                              : 'studio-surface studio-border studio-ink-2 hover:border-amber-500/40'
                            : active
                              ? 'bg-slate-800 text-white border-slate-800 dark:bg-slate-200 dark:text-slate-950 dark:border-slate-200'
                              : 'studio-surface studio-border studio-ink-2 hover:border-slate-500/40';
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => onSetDomainFilter(mode)}
                          aria-pressed={active}
                          data-testid={`zone-domain-filter-${mode.toLowerCase()}`}
                          className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-md border text-[10px] font-mono font-semibold transition-all cursor-pointer ${cls}`}
                        >
                          {mode === 'AIRSIDE' && <PlaneTakeoff className="w-2.5 h-2.5" />}
                          {mode === 'LANDSIDE' && <Car className="w-2.5 h-2.5" />}
                          <span>{mode === 'ALL' ? (lang === 'fr' ? 'Tout' : 'All') : mode === 'AIRSIDE' ? 'Airside' : 'Landside'}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {showZoneRestrictions && RESTRICTED_ACCESS_LEVELS.has(zone.accessRestriction) && (() => {
            const check = verifyAirsideZoneAccess(zone, project);
            const tone =
              check.status === 'COMPLIANT'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : check.status === 'CRITICAL'
                  ? 'bg-red-500/10 border-red-500/35 text-red-700 dark:text-red-300'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300';
            return (
              <div className={`p-2.5 rounded-lg border space-y-1.5 ${tone}`}>
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  {check.status === 'COMPLIANT' && <ShieldCheck className="w-3.5 h-3.5 shrink-0" />}
                  {check.status === 'WARNING' && <Shield className="w-3.5 h-3.5 shrink-0" />}
                  {check.status === 'CRITICAL' && <ShieldAlert className="w-3.5 h-3.5 shrink-0" />}
                  <span>{lang === 'fr' ? 'Accès Airside' : 'Airside Access'}</span>
                  <span className="ml-auto font-mono text-[9.5px] uppercase tracking-wider">
                    {check.status === 'COMPLIANT' ? (lang === 'fr' ? 'Conforme' : 'OK') : check.status}
                  </span>
                </div>
                <div className="text-[10.5px] leading-snug">{lang === 'fr' ? check.summaryFr : check.summaryEn}</div>
                <div className="space-y-0.5 text-[10px] font-mono">
                  <div className="flex items-center gap-1">
                    <CheckCircle2 className={`w-3 h-3 shrink-0 ${check.hasCheckpoint ? 'text-emerald-500' : 'opacity-40'}`} />
                    <span>
                      {check.hasCheckpoint
                        ? `PIF: ${check.checkpointCodes.join(', ')}`
                        : (lang === 'fr' ? 'Aucun PIF / Checkpoint proche' : 'No nearby PIF / Checkpoint')}
                    </span>
                  </div>
                  {check.unscreenedSegmentCodes.length > 0 && (
                    <div>{lang === 'fr' ? 'Entrées non filtrées' : 'Unscreened'}: {check.unscreenedSegmentCodes.join(', ')}</div>
                  )}
                  {check.overlappingPublicZoneCodes.length > 0 && (
                    <div>{lang === 'fr' ? 'Chevauchement public' : 'Public overlap'}: {check.overlappingPublicZoneCodes.join(', ')}</div>
                  )}
                  {check.crossingFlowLineCodes.length > 0 && (
                    <div>{lang === 'fr' ? 'Flux en conflit' : 'Flow breaches'}: {check.crossingFlowLineCodes.join(', ')}</div>
                  )}
                </div>
              </div>
            );
          })()}

          {showZoneRestrictions && !RESTRICTED_ACCESS_LEVELS.has(zone.accessRestriction) && (
            <div className="p-2.5 rounded-lg border bg-amber-500/8 border-amber-500/25 text-amber-800 dark:text-amber-300 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] font-bold">
                <Car className="w-3.5 h-3.5 shrink-0" />
                <span>{lang === 'fr' ? 'Restriction Landside' : 'Landside Restriction'}</span>
                <span className="ml-auto font-mono text-[9.5px] uppercase tracking-wider">
                  {lang === 'fr' ? ACCESS_LABELS[zone.accessRestriction]?.fr : ACCESS_LABELS[zone.accessRestriction]?.en}
                </span>
              </div>
              <div className="text-[10.5px] leading-snug opacity-90">
                {lang === 'fr'
                  ? 'Zone publique ou côté ville. Aucune barrière sûreté Airside active sur ce périmètre.'
                  : 'Public or landside zone. No active Airside security barrier on this perimeter.'}
              </div>
            </div>
          )}

          {issues.length > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-1">
              {issues.map((iss) => (
                <div key={iss.id} className="flex items-start gap-1.5 text-[10.5px] text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{lang === 'fr' ? iss.titleFr : iss.titleEn}</span>
                </div>
              ))}
            </div>
          )}

          {/* Core Functional Properties */}
          <div className="space-y-2.5">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Nom officiel' : 'Official name'}</label>
              <input value={zone.name} onChange={(e) => onUpdateZone(zone.id, { name: e.target.value, identificationSource: 'MANUAL', identificationConfidence: 1, verifiedByUser: true })} className="studio-input w-full px-2.5 py-1.5" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Code</label>
                <input value={zone.code} onChange={(e) => onUpdateZone(zone.id, { code: e.target.value })} className="studio-input w-full px-2.5 py-1.5 font-mono" />
              </div>
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Niveau' : 'Level'}</label>
                <select value={zone.levelId} onChange={(e) => onUpdateZone(zone.id, { levelId: e.target.value })} className="studio-input w-full px-2 py-1.5 font-mono">
                  {project.levels.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Catégorie fonctionnelle' : 'Functional category'}</label>
              <select value={zone.categoryId} onChange={(e) => onUpdateZone(zone.id, { categoryId: e.target.value })} className="studio-input w-full px-2 py-1.5">
                {project.categories.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1 flex items-center gap-1"><Shield className="w-3 h-3" /> {lang === 'fr' ? 'Restriction d’accès' : 'Access restriction'}</label>
              <select value={zone.accessRestriction} onChange={(e) => onUpdateZone(zone.id, { accessRestriction: e.target.value as AccessRestriction })} className="studio-input w-full px-2 py-1.5">
                {Object.entries(ACCESS_LABELS).map(([k, v]) => <option key={k} value={k}>{lang === 'fr' ? v.fr : v.en}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Lot travaux' : 'Work lot'}</label>
              <select value={zone.lotId ?? 'lot-unassigned'} onChange={(e) => onUpdateZone(zone.id, { lotId: e.target.value })} className="studio-input w-full px-2 py-1.5">
                {project.lots.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-semibold studio-ink-muted">{lang === 'fr' ? 'Capacité théorique (pax)' : 'Theoretical capacity'}</label>
                <ProvenanceBadge src={zone.theoreticalCapacity.dataSource} />
              </div>
              <input
                type="number"
                value={zone.theoreticalCapacity.value ?? ''}
                placeholder={lang === 'fr' ? 'Non renseigné' : 'Not set'}
                onChange={(e) => {
                  const v = e.target.value === '' ? null : Number(e.target.value);
                  onUpdateZone(zone.id, {
                    theoreticalCapacity: { value: v, unit: 'pax', dataSource: 'USER_INPUT', isEstimate: false, assumptions: ['Saisie utilisateur manuelle.'] },
                  });
                }}
                className="studio-input w-full px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Couleur personnalisée' : 'Color override'}</label>
              <div className="flex items-center gap-1.5 flex-wrap">
                {ZONE_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => onUpdateZone(zone.id, { colorOverride: hex })}
                    className={`w-5 h-5 rounded border-2 cursor-pointer ${
                      zone.colorOverride?.toLowerCase() === hex.toLowerCase() ? 'border-white ring-1 ring-sky-500 scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                {zone.colorOverride && (
                  <button
                    type="button"
                    onClick={() => onUpdateZone(zone.id, { colorOverride: undefined })}
                    className="text-[10px] studio-ink-muted underline ml-1 cursor-pointer"
                  >
                    {lang === 'fr' ? 'Auto' : 'Reset'}
                  </button>
                )}
              </div>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Observations' : 'Notes'}</label>
              <textarea rows={2} value={zone.observations} onChange={(e) => onUpdateZone(zone.id, { observations: e.target.value })} className="studio-input w-full px-2.5 py-1.5 resize-none" />
            </div>
          </div>

          {/* Independent Construction Progress snippet */}
          <div className="border-t studio-border pt-3 space-y-2">
            <div className="text-[10px] font-bold tracking-wider studio-ink-muted">
              {lang === 'fr' ? 'SUIVI CHANTIER (INDÉPENDANT)' : 'CONSTRUCTION (INDEPENDENT)'}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select value={prog?.status ?? 'NOT_STARTED'} onChange={(e) => onUpdateProgress(zone.id, { status: e.target.value })} className="studio-input px-2 py-1.5 text-[11px]">
                {project.constructionStatuses.map((s) => <option key={s.id} value={s.id}>{lang === 'fr' ? s.labelFr : s.labelEn}</option>)}
              </select>
              <input type="number" min={0} max={100} value={prog?.percentComplete ?? 0} onChange={(e) => onUpdateProgress(zone.id, { percentComplete: Math.max(0, Math.min(100, Number(e.target.value))) })} className="studio-input px-2 py-1.5 font-mono" />
            </div>
            <input value={prog?.contractor ?? ''} onChange={(e) => onUpdateProgress(zone.id, { contractor: e.target.value })} placeholder={lang === 'fr' ? 'Entreprise' : 'Contractor'} className="studio-input w-full px-2.5 py-1.5" />
          </div>

          {/* Outils de découpe, auto-nommage & audit */}
          {(onSplitZone || onAutoNameZones || onOpenZoneAudit) && (
            <div className="border-t studio-border pt-3 space-y-1.5">
              <div className="text-[10px] font-bold tracking-wider uppercase studio-ink-muted">
                {lang === 'fr' ? 'Outils de zone' : 'Zone tools'}
              </div>
              {onSplitZone && (
                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    onClick={() => onSplitZone(zone.id, 'horizontal')}
                    title={lang === 'fr' ? 'Diviser horizontalement au centre' : 'Split horizontally at center'}
                    className="inline-flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-sky-500/50 text-[10px] font-medium studio-ink cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-sky-500" />
                    {lang === 'fr' ? 'Coupe H' : 'Split H'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSplitZone(zone.id, 'vertical')}
                    title={lang === 'fr' ? 'Diviser verticalement au centre' : 'Split vertically at center'}
                    className="inline-flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-sky-500/50 text-[10px] font-medium studio-ink cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-sky-500 rotate-90" />
                    {lang === 'fr' ? 'Coupe V' : 'Split V'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSplitZone(zone.id, 'canvas')}
                    title={lang === 'fr' ? 'Tracer une ligne polygonale de découpe (2+ points, double-clic ou Entrée pour fractionner en plusieurs entités)' : 'Draw a polygonal cut line (2+ points, double-click or Enter to split into multiple entities)'}
                    className="inline-flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-[10px] font-semibold text-sky-700 dark:text-sky-300 cursor-pointer"
                  >
                    <Crosshair className="w-3 h-3" />
                    {lang === 'fr' ? 'Polyligne' : 'Polyline'}
                  </button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                {onAutoNameZones && (
                  <button
                    type="button"
                    onClick={() => onAutoNameZones([zone.id], true)}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-violet-500/50 text-[10.5px] font-medium studio-ink cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3 text-violet-500" />
                    {lang === 'fr' ? 'Auto-nommer' : 'Auto-name'}
                  </button>
                )}
                {onOpenZoneAudit && (
                  <button
                    type="button"
                    onClick={onOpenZoneAudit}
                    className="inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border studio-border studio-surface-alt hover:border-amber-500/50 text-[10.5px] font-medium studio-ink cursor-pointer"
                  >
                    <Wand2 className="w-3 h-3 text-amber-500" />
                    {lang === 'fr' ? 'Audit zones' : 'Zone audit'}
                  </button>
                )}
              </div>
            </div>
          )}

          {onDeleteZone && (
            <button
              type="button"
              onClick={() => onDeleteZone(zone.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-300 hover:bg-red-500/15 text-xs font-medium cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Supprimer cette zone' : 'Delete this zone'}
            </button>
          )}

          <div className="border-t studio-border pt-3 text-[10px] font-mono studio-ink-muted space-y-0.5">
            <div>geomRefs: {zone.geometryRefs.length} · conf: {Math.round(zone.identificationConfidence * 100)}%</div>
            <div>adjacentes: {zone.adjacentZoneIds.length} zone(s) · sync: {zone.syncState}</div>
          </div>
        </div>
      </aside>
    );
  }

  // NODE
  if (primary.kind === 'NODE') {
    const node = project.nodes.find((n) => n.id === primary.id);
    if (!node) return null;
    const otherLvId = node.connectedLevelIds?.find((id) => id !== node.levelId);
    const otherLevels = project.levels.filter((l) => l.id !== node.levelId);
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between">
          <div>
            <div className="font-mono text-xs font-bold studio-ink flex items-center gap-1.5">
              {node.code}
              {node.verticalCategory && (
                <span
                  className="px-1.5 py-0.5 rounded text-[9px] font-bold"
                  style={{
                    backgroundColor: VERTICAL_ELEMENT_PRESETS.find((v) => v.category === node.verticalCategory)?.colorHex,
                    color: VERTICAL_ELEMENT_PRESETS.find((v) => v.category === node.verticalCategory)?.textColorHex,
                  }}
                >
                  {node.verticalCategory}
                </span>
              )}
            </div>
            <div className="text-[10px] studio-ink-muted">{node.type}</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <MandatorySecurityBadgeCard badge={getRequiredSecurityBadgeForNode(node)} lang={lang} />
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Code</label>
              <input value={node.code} onChange={(e) => onUpdateNode(node.id, { code: e.target.value })} className="studio-input w-full px-2 py-1.5 font-mono" />
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Cat. verticale' : 'Vertical cat.'}</label>
              <select
                value={node.verticalCategory ?? ''}
                onChange={(e) =>
                  onUpdateNode(node.id, {
                    verticalCategory: (e.target.value || undefined) as VerticalElementCategory | undefined,
                    isVerticalConnector: Boolean(e.target.value) || node.isVerticalConnector,
                  })
                }
                className="studio-input w-full px-2 py-1.5 text-[11px]"
              >
                <option value="">—</option>
                {VERTICAL_ELEMENT_PRESETS.map((v) => (
                  <option key={v.category} value={v.category}>{v.category}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Label</label>
            <input value={node.label} onChange={(e) => onUpdateNode(node.id, { label: e.target.value })} className="studio-input w-full px-2.5 py-1.5" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Sens flux' : 'Flow dir.'}</label>
              <select
                value={node.flowDirectionLabel ?? 'Up/Down'}
                onChange={(e) => onUpdateNode(node.id, { flowDirectionLabel: e.target.value as 'Up' | 'Down' | 'Up/Down' })}
                className="studio-input w-full px-2 py-1.5 text-[11px]"
              >
                <option value="Up/Down">Up/Down</option>
                <option value="Up">Up</option>
                <option value="Down">Down</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Niveau relié' : 'Linked floor'}</label>
              <select
                value={otherLvId ?? ''}
                onChange={(e) => {
                  const target = e.target.value;
                  onUpdateNode(node.id, {
                    isVerticalConnector: Boolean(target),
                    connectedLevelIds: target ? [node.levelId, target] : [node.levelId],
                    connectionLabel: target
                      ? `${project.levels.find((l) => l.id === node.levelId)?.code ?? ''} - ${project.levels.find((l) => l.id === target)?.code ?? ''}`
                      : undefined,
                  });
                }}
                className="studio-input w-full px-2 py-1.5 text-[11px] font-mono"
              >
                <option value="">—</option>
                {otherLevels.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Connexion (libellé table)' : 'Connection label'}</label>
            <input
              value={node.connectionLabel ?? ''}
              onChange={(e) => onUpdateNode(node.id, { connectionLabel: e.target.value })}
              placeholder="Level 1- Level 2"
              className="studio-input w-full px-2.5 py-1.5"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Fonction' : 'Function'}</label>
            <textarea
              rows={2}
              value={node.functionDesc ?? ''}
              onChange={(e) => onUpdateNode(node.id, { functionDesc: e.target.value })}
              placeholder="For arriving international passengers"
              className="studio-input w-full px-2.5 py-1.5 resize-none"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Temps de traitement (s)' : 'Processing time (s)'}</label>
            <input
              type="number"
              value={node.processingTimeSec?.value ?? ''}
              placeholder="0"
              onChange={(e) => onUpdateNode(node.id, { processingTimeSec: { value: e.target.value === '' ? null : Number(e.target.value), unit: 's', dataSource: 'USER_INPUT', isEstimate: false } })}
              className="studio-input w-full px-2.5 py-1.5 font-mono"
            />
          </div>
          <div className="font-mono text-[10px] studio-ink-muted">WCS: X {node.position.x.toFixed(2)} · Y {node.position.y.toFixed(2)} m</div>
          {otherLvId && (
            <button type="button" onClick={() => onJumpToLevel(otherLvId)} className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 cursor-pointer">
              <Crosshair className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Aller à l’étage relié' : 'Jump to linked floor'} ({project.levels.find((l) => l.id === otherLvId)?.code})
            </button>
          )}
        </div>
      </aside>
    );
  }

  // SEGMENT
  if (primary.kind === 'SEGMENT') {
    const seg = project.segments.find((s) => s.id === primary.id);
    if (!seg) return null;
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between">
          <div>
            <div className="font-mono text-xs font-bold studio-ink">{seg.code}</div>
            <div className="text-[10px] studio-ink-muted">{seg.flowDomain} · {seg.lengthMeters} m</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <MandatorySecurityBadgeCard badge={getRequiredSecurityBadgeForSegment(seg)} lang={lang} />
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Sens de circulation' : 'Direction'}</label>
            <select value={seg.direction} onChange={(e) => onUpdateSegment(seg.id, { direction: e.target.value as CirculationSegment['direction'] })} className="studio-input w-full px-2.5 py-1.5">
              <option value="ONE_WAY">{lang === 'fr' ? 'Sens unique' : 'One way'}</option>
              <option value="BIDIRECTIONAL">{lang === 'fr' ? 'Bidirectionnel' : 'Bidirectional'}</option>
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[10px] font-semibold studio-ink-muted">{lang === 'fr' ? 'Capacité max' : 'Max capacity'} ({seg.maxCapacityPerHour.unit})</label>
              <ProvenanceBadge src={seg.maxCapacityPerHour.dataSource} />
            </div>
            <input
              type="number"
              value={seg.maxCapacityPerHour.value ?? ''}
              onChange={(e) => onUpdateSegment(seg.id, { maxCapacityPerHour: { value: e.target.value === '' ? null : Number(e.target.value), unit: seg.maxCapacityPerHour.unit, dataSource: 'USER_INPUT', isEstimate: false } })}
              className="studio-input w-full px-2.5 py-1.5 font-mono"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Largeur utile (m)' : 'Usable width (m)'}</label>
            <input
              type="number" step="0.5"
              value={seg.widthMeters.value ?? ''}
              onChange={(e) => onUpdateSegment(seg.id, { widthMeters: { value: e.target.value === '' ? null : Number(e.target.value), unit: 'm', dataSource: 'USER_INPUT', isEstimate: false } })}
              className="studio-input w-full px-2.5 py-1.5 font-mono"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs studio-ink cursor-pointer">
            <input type="checkbox" checked={seg.active} onChange={(e) => onUpdateSegment(seg.id, { active: e.target.checked })} className="accent-sky-600" />
            {lang === 'fr' ? 'Segment ouvert / actif' : 'Segment open / active'}
          </label>
        </div>
      </aside>
    );
  }

  // BHS EQUIPMENT
  if (primary.kind === 'EQUIPMENT') {
    const eq = project.equipment.find((e) => e.id === primary.id);
    if (!eq) return null;
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between">
          <div>
            <div className="font-mono text-xs font-bold studio-ink">{eq.code}</div>
            <div className="text-[10px] studio-ink-muted">{eq.type}</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3 text-xs overflow-y-auto">
          <MandatorySecurityBadgeCard badge={getRequiredSecurityBadgeForEquipment(eq)} lang={lang} />
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Nom' : 'Name'}</label>
            <input value={eq.name} onChange={(e) => onUpdateEquipment(eq.id, { name: e.target.value })} className="studio-input w-full px-2.5 py-1.5" />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'État opérationnel' : 'Status'}</label>
            <select value={eq.status} onChange={(e) => onUpdateEquipment(eq.id, { status: e.target.value as Equipment['status'] })} className="studio-input w-full px-2.5 py-1.5">
              <option value="OPERATIONAL">{lang === 'fr' ? 'Opérationnel' : 'Operational'}</option>
              <option value="DEGRADED">{lang === 'fr' ? 'Dégradé' : 'Degraded'}</option>
              <option value="OUT_OF_SERVICE">{lang === 'fr' ? 'Hors service / Bloqué' : 'Out of service'}</option>
              <option value="PLANNED">{lang === 'fr' ? 'Prévu' : 'Planned'}</option>
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[10px] font-semibold studio-ink-muted">{lang === 'fr' ? 'Capacité (bags/h)' : 'Capacity (bags/h)'}</label>
              <ProvenanceBadge src={eq.capacityBagsPerHour.dataSource} />
            </div>
            <input
              type="number"
              value={eq.capacityBagsPerHour.value ?? ''}
              placeholder={lang === 'fr' ? 'Non renseigné' : 'Not set'}
              onChange={(e) => onUpdateEquipment(eq.id, { capacityBagsPerHour: { value: e.target.value === '' ? null : Number(e.target.value), unit: 'bags/h', dataSource: 'USER_INPUT', isEstimate: false, assumptions: ['Capacité saisie par l’utilisateur.'] } })}
              className="studio-input w-full px-2.5 py-1.5 font-mono"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Vitesse convoyeur (m/s)' : 'Speed (m/s)'}</label>
            <input
              type="number" step="0.1"
              value={eq.speedMps.value ?? ''}
              onChange={(e) => onUpdateEquipment(eq.id, { speedMps: { value: e.target.value === '' ? null : Number(e.target.value), unit: 'm/s', dataSource: 'USER_INPUT', isEstimate: false } })}
              className="studio-input w-full px-2.5 py-1.5 font-mono"
            />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Connecté vers (sorties)' : 'Downstream connections'}</label>
            <div className="text-[10px] font-mono studio-ink-2">
              {eq.connectedToEquipmentIds.length === 0 ? (lang === 'fr' ? 'Aucune sortie liée' : 'No downstream links') : eq.connectedToEquipmentIds.map((id) => project.equipment.find((e) => e.id === id)?.code ?? id).join(' → ')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteEquipment(eq.id)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-300 hover:bg-red-500/15 text-xs font-medium cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {lang === 'fr' ? 'Retirer équipement' : 'Remove equipment'}
          </button>
        </div>
      </aside>
    );
  }

  // FLOW_LINE (Drawn modern animated terminal flow line)
  if (primary.kind === 'FLOW_LINE') {
    const fl = (project.drawnFlowLines ?? []).find((x) => x.id === primary.id);
    if (!fl || !onUpdateFlowLine) return null;
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-mono text-xs font-bold studio-ink flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: fl.colorHex }} />
              {fl.code}
            </div>
            <div className="text-[10px] studio-ink-muted truncate">{fl.domain} · {fl.points.length} pts</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <MandatorySecurityBadgeCard badge={getRequiredSecurityBadgeForFlowLine(fl)} lang={lang} />
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Nom du flux' : 'Flow name'}</label>
            <input value={fl.name} onChange={(e) => onUpdateFlowLine(fl.id, { name: e.target.value })} className="studio-input w-full px-2.5 py-1.5" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Code</label>
              <input value={fl.code} onChange={(e) => onUpdateFlowLine(fl.id, { code: e.target.value })} className="studio-input w-full px-2 py-1.5 font-mono" />
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Couleur' : 'Color'}</label>
              <input type="color" value={fl.colorHex} onChange={(e) => onUpdateFlowLine(fl.id, { colorHex: e.target.value })} className="w-full h-8 rounded border studio-border bg-transparent p-0.5 cursor-pointer" />
            </div>
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Catégorie terminal' : 'Terminal category'}</label>
            <select
              value={fl.category}
              onChange={(e) => {
                const cat = e.target.value as TerminalFlowCategory;
                const p = TERMINAL_FLOW_PRESETS.find((x) => x.category === cat);
                if (p) {
                  onUpdateFlowLine(fl.id, {
                    category: cat,
                    domain: p.domain,
                    colorHex: p.colorHex,
                    lineStyle: p.defaultStyle,
                    routing: p.defaultRouting,
                    glow: p.defaultGlow,
                  });
                }
              }}
              className="studio-input w-full px-2 py-1.5 text-[11px]"
            >
              {TERMINAL_FLOW_PRESETS.map((p) => (
                <option key={p.category} value={p.category}>{lang === 'fr' ? p.labelFr : p.labelEn}</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Style animé' : 'Line style'}</label>
              <select value={fl.lineStyle} onChange={(e) => onUpdateFlowLine(fl.id, { lineStyle: e.target.value as FlowLineStyle })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                {LINE_STYLE_OPTIONS.map((o) => <option key={o.id} value={o.id}>{lang === 'fr' ? o.labelFr : o.labelEn}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Routage' : 'Routing'}</label>
              <select value={fl.routing} onChange={(e) => onUpdateFlowLine(fl.id, { routing: e.target.value as FlowRoutingMode })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                <option value="orthogonal">Orthogonal</option>
                <option value="rounded">{lang === 'fr' ? 'Arrondi' : 'Rounded'}</option>
                <option value="bezier">Bezier</option>
                <option value="straight">{lang === 'fr' ? 'Direct' : 'Straight'}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Flèche début' : 'Start head'}</label>
              <select value={fl.startHead} onChange={(e) => onUpdateFlowLine(fl.id, { startHead: e.target.value as FlowArrowHead })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                <option value="dot">Dot</option>
                <option value="none">None</option>
                <option value="bar">Bar</option>
                <option value="arrow">Arrow</option>
                <option value="triangle">Triangle</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Flèche fin' : 'End head'}</label>
              <select value={fl.endHead} onChange={(e) => onUpdateFlowLine(fl.id, { endHead: e.target.value as FlowArrowHead })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                <option value="arrow">Arrow</option>
                <option value="triangle">Triangle</option>
                <option value="dot">Dot</option>
                <option value="bar">Bar</option>
                <option value="none">None</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Épaisseur' : 'Width'} {fl.width.toFixed(1)}</label>
              <input type="range" min={0.6} max={3.0} step={0.1} value={fl.width} onChange={(e) => onUpdateFlowLine(fl.id, { width: Number(e.target.value) })} className="w-full accent-sky-600" />
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Opacité' : 'Opacity'} {Math.round(fl.opacity * 100)}%</label>
              <input type="range" min={0.2} max={1} step={0.05} value={fl.opacity} onChange={(e) => onUpdateFlowLine(fl.id, { opacity: Number(e.target.value) })} className="w-full accent-sky-600" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 items-center">
            <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink cursor-pointer">
              <input type="checkbox" checked={fl.animated} onChange={(e) => onUpdateFlowLine(fl.id, { animated: e.target.checked })} className="accent-sky-600" />
              <Sparkles className="w-3 h-3 text-amber-500" />
              {lang === 'fr' ? 'Animée' : 'Animated'}
            </label>
            <select value={fl.animationDir} onChange={(e) => onUpdateFlowLine(fl.id, { animationDir: e.target.value as FlowAnimationDir })} className="studio-input px-2 py-1 text-[11px]">
              <option value="forward">{lang === 'fr' ? 'Avant →' : 'Forward →'}</option>
              <option value="reverse">{lang === 'fr' ? 'Inverse ←' : 'Reverse ←'}</option>
              <option value="bidirectional">{lang === 'fr' ? 'Double ↔' : 'Bi-dir ↔'}</option>
              <option value="none">{lang === 'fr' ? 'Statique' : 'Static'}</option>
            </select>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer studio-ink">
              <input type="checkbox" checked={fl.glow} onChange={(e) => onUpdateFlowLine(fl.id, { glow: e.target.checked })} className="accent-sky-600" />
              Glow
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer studio-ink">
              <input type="checkbox" checked={fl.showStepNumbers} onChange={(e) => onUpdateFlowLine(fl.id, { showStepNumbers: e.target.checked })} className="accent-sky-600" />
              ① ② ③
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer studio-ink">
              <input type="checkbox" checked={fl.visible} onChange={(e) => onUpdateFlowLine(fl.id, { visible: e.target.checked })} className="accent-sky-600" />
              {lang === 'fr' ? 'Visible' : 'Visible'}
            </label>
          </div>

          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Vitesse animation' : 'Speed'} {fl.animationSpeed.toFixed(1)}×</label>
            <input type="range" min={0.3} max={2.5} step={0.1} value={fl.animationSpeed} onChange={(e) => onUpdateFlowLine(fl.id, { animationSpeed: Number(e.target.value) })} className="w-full accent-sky-600" />
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <input value={fl.calloutFrom ?? ''} onChange={(e) => onUpdateFlowLine(fl.id, { calloutFrom: e.target.value || undefined })} placeholder="Tag début" className="studio-input px-2 py-1 text-[11px]" />
            <input value={fl.calloutTo ?? ''} onChange={(e) => onUpdateFlowLine(fl.id, { calloutTo: e.target.value || undefined })} placeholder="Tag fin" className="studio-input px-2 py-1 text-[11px]" />
          </div>

          {fl.steps.length > 0 && (
            <div className="border-t studio-border pt-2.5 space-y-1.5">
              <div className="text-[10px] font-bold uppercase tracking-wider studio-ink-muted flex items-center gap-1">
                <ArrowUpDown className="w-3 h-3" />
                {lang === 'fr' ? 'Étapes numérotées' : 'Numbered steps'} ({fl.steps.length})
              </div>
              {fl.steps.map((s) => (
                <div key={s.id} className="flex items-center gap-1.5">
                  <span className="w-5 h-5 rounded-full bg-slate-800 text-white font-mono text-[10px] font-bold flex items-center justify-center shrink-0">
                    {s.stepNumber}
                  </span>
                  <input
                    value={s.label}
                    onChange={(e) => {
                      const nextSteps = fl.steps.map((st) => (st.id === s.id ? { ...st, label: e.target.value } : st));
                      onUpdateFlowLine(fl.id, { steps: nextSteps });
                    }}
                    className="studio-input flex-1 px-2 py-1 text-[11px]"
                  />
                </div>
              ))}
            </div>
          )}

          {onDeleteFlowLine && (
            <button
              type="button"
              onClick={() => onDeleteFlowLine(fl.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-300 hover:bg-red-500/15 text-xs font-medium cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Supprimer cette ligne de flux' : 'Delete flow line'}
            </button>
          )}
        </div>
      </aside>
    );
  }

  // GEOMETRY (entité CAD d'arrière-plan importée, lecture seule)
  if (primary.kind === 'GEOMETRY') {
    const geom = project.geometries.find((g) => g.id === primary.id);
    if (!geom) return null;
    const layer = project.layers.find((l) => l.id === geom.layerId);
    const level = project.levels.find((l) => l.id === geom.levelId);
    const rows: Array<[string, string]> = [
      [lang === 'fr' ? 'Couche CAD' : 'CAD layer', layer ? `${layer.name}${layer.category ? ` · ${layer.category}` : ''}` : geom.layerId],
      [lang === 'fr' ? 'Type d’entité' : 'Entity type', geom.entityType],
      ['Handle DWG', geom.dwgHandle],
      [lang === 'fr' ? 'Niveau' : 'Level', level ? `${level.code} — ${level.name}` : geom.levelId],
      [lang === 'fr' ? 'Surface' : 'Area', geom.isClosed ? `${geom.areaMeters2.toFixed(2)} m²` : '—'],
      [lang === 'fr' ? 'Périmètre / longueur' : 'Perimeter / length', `${geom.perimeterMeters.toFixed(2)} m`],
      [lang === 'fr' ? 'Centroïde' : 'Centroid', `X ${geom.centroid.x.toFixed(2)} · Y ${geom.centroid.y.toFixed(2)} m`],
      ['BBox', `X ${geom.bbox.minX.toFixed(1)}…${geom.bbox.maxX.toFixed(1)} · Y ${geom.bbox.minY.toFixed(1)}…${geom.bbox.maxY.toFixed(1)} m`],
      [lang === 'fr' ? 'Couleur (vraie / ACI)' : 'Color (true / ACI)', `${geom.trueColorHex} · ${geom.aciColor}`],
      [lang === 'fr' ? 'État de synchro' : 'Sync state', geom.syncStatus],
    ];
    if (geom.textValue) rows.push([lang === 'fr' ? 'Texte' : 'Text', geom.textValue]);
    if (geom.blockName) rows.push(['Bloc', geom.blockName]);
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-bold studio-ink flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full shrink-0 border studio-border" style={{ backgroundColor: geom.trueColorHex }} />
              <span className="truncate">{layer?.name ?? geom.entityType}</span>
            </div>
            <div className="text-[10px] studio-ink-muted truncate">
              {geom.entityType} · {geom.dwgHandle}
              {geom.isClosed ? ` · ${geom.areaMeters2.toFixed(1)} m²` : ''}
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-2 text-[11px] leading-relaxed studio-ink-2">
            {lang === 'fr'
              ? 'Géométrie en lecture seule (miroir du plan DWG/DXF importé). Objets superposés au même endroit : Tab / Maj+Tab pour basculer la sélection.'
              : 'Read-only geometry (mirror of the imported DWG/DXF). Objects stacked at the same spot: Tab / Shift+Tab to cycle the selection.'}
          </div>
          <dl className="space-y-1.5">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-start justify-between gap-3 rounded-lg border studio-border studio-surface-alt px-2.5 py-1.5">
                <dt className="text-[10px] font-semibold uppercase tracking-wide studio-ink-muted shrink-0">{label}</dt>
                <dd className="font-mono text-[11px] studio-ink text-right break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </aside>
    );
  }

  // OPENING (TopoTwin : porte / sas / passage entre deux zones)
  if (primary.kind === 'OPENING') {
    const op = (project.openings ?? []).find((x) => x.id === primary.id);
    if (!op || !onUpdateOpening) return null;
    const zoneA = project.zones.find((z) => z.id === op.zoneAId);
    const zoneB = op.zoneBId ? project.zones.find((z) => z.id === op.zoneBId) : undefined;
    const level = project.levels.find((l) => l.id === op.levelId);
    const kindLabels: Array<{ id: OpeningKind; fr: string; en: string }> = [
      { id: 'DOOR', fr: 'Porte', en: 'Door' },
      { id: 'AIRLOCK_SAS', fr: 'Sas (airlock)', en: 'Airlock (sas)' },
      { id: 'SECURITY_CHECKPOINT', fr: 'Point de contrôle sûreté', en: 'Security checkpoint' },
      { id: 'BAGGAGE_PASS', fr: 'Passe-bagages', en: 'Baggage pass' },
      { id: 'VEHICLE_GATE', fr: 'Portail véhicule', en: 'Vehicle gate' },
      { id: 'PASSAGE', fr: 'Passage', en: 'Passage' },
      { id: 'UNKNOWN', fr: 'Non qualifié', en: 'Unqualified' },
    ];
    const rows: Array<[string, string]> = [
      [lang === 'fr' ? 'Zone A' : 'Zone A', zoneA ? `${zoneA.code} — ${zoneA.name}` : op.zoneAId],
      [lang === 'fr' ? 'Zone B' : 'Zone B', zoneB ? `${zoneB.code} — ${zoneB.name}` : op.zoneBId === null ? (lang === 'fr' ? 'Extérieur' : 'Outside') : op.zoneBId],
      [lang === 'fr' ? 'Niveau' : 'Level', level ? `${level.code} — ${level.name}` : op.levelId],
      [lang === 'fr' ? 'Position' : 'Position', `X ${op.position.x.toFixed(2)} · Y ${op.position.y.toFixed(2)} m`],
      [lang === 'fr' ? 'Source' : 'Source', op.source],
      [lang === 'fr' ? 'Confiance' : 'Confidence', `${Math.round(op.confidence * 100)} %`],
    ];
    return (
      <aside className="w-[304px] shrink-0 kjl-drawer-in kjl-bevel border-l studio-border studio-surface flex flex-col overflow-hidden z-10">
        <div className="px-4 py-3 border-b studio-border flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-mono text-xs font-bold studio-ink flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full shrink-0 bg-teal-600" />
              {op.code}
            </div>
            <div className="text-[10px] studio-ink-muted truncate">{op.name}</div>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Nom' : 'Name'}</label>
            <input value={op.name} onChange={(e) => onUpdateOpening(op.id, { name: e.target.value })} className="studio-input w-full px-2.5 py-1.5" />
          </div>
          <div>
            <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Type d’ouverture' : 'Opening type'}</label>
            <select value={op.kind} onChange={(e) => onUpdateOpening(op.id, { kind: e.target.value as OpeningKind })} className="studio-input w-full px-2 py-1.5 text-[11px]">
              {kindLabels.map((k) => <option key={k.id} value={k.id}>{lang === 'fr' ? k.fr : k.en}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Largeur libre (m)' : 'Clear width (m)'}</label>
              <input
                type="number" min="0" step="0.1"
                value={op.widthMeters?.value ?? ''}
                placeholder={lang === 'fr' ? 'Non renseignée' : 'Not set'}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  const value = raw === '' ? null : Number.parseFloat(raw);
                  onUpdateOpening(op.id, {
                    widthMeters: {
                      value: value !== null && Number.isFinite(value) && value >= 0 ? value : null,
                      unit: 'm', dataSource: 'USER_INPUT', isEstimate: false,
                    },
                  });
                }}
                className="studio-input w-full px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'État' : 'State'}</label>
              <select value={op.state} onChange={(e) => onUpdateOpening(op.id, { state: e.target.value as OpeningState })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                <option value="UNKNOWN">{lang === 'fr' ? 'Inconnu' : 'Unknown'}</option>
                <option value="OPEN">{lang === 'fr' ? 'Ouvert' : 'Open'}</option>
                <option value="CLOSED">{lang === 'fr' ? 'Fermé' : 'Closed'}</option>
                <option value="CONTROLLED">{lang === 'fr' ? 'Contrôlé' : 'Controlled'}</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Direction' : 'Direction'}</label>
              <select value={op.direction} onChange={(e) => onUpdateOpening(op.id, { direction: e.target.value as OpeningDirection })} className="studio-input w-full px-2 py-1.5 text-[11px]">
                <option value="BIDIRECTIONAL">{lang === 'fr' ? 'Bidirectionnel' : 'Bidirectional'}</option>
                <option value="A_TO_B">A → B</option>
                <option value="B_TO_A">B → A</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Badge requis' : 'Required badge'}</label>
              <select
                value={op.requiredBadgeTier ?? ''}
                onChange={(e) => onUpdateOpening(op.id, { requiredBadgeTier: e.target.value === '' ? undefined : e.target.value as Opening['requiredBadgeTier'] })}
                className="studio-input w-full px-2 py-1.5 text-[11px]"
              >
                <option value="">{lang === 'fr' ? 'Dérivé des zones' : 'Derived from zones'}</option>
                <option value="AIRSIDE_ALPHA">Alpha</option>
                <option value="AIRSIDE_BRAVO">Bravo</option>
                <option value="AIRSIDE_CHARLIE">Charlie</option>
                <option value="LANDSIDE_PUBLIC">Public</option>
              </select>
            </div>
          </div>

          <dl className="space-y-1.5">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-start justify-between gap-3 rounded-lg border studio-border studio-surface-alt px-2.5 py-1.5">
                <dt className="text-[10px] font-semibold uppercase tracking-wide studio-ink-muted shrink-0">{label}</dt>
                <dd className="font-mono text-[11px] studio-ink text-right break-words">{value}</dd>
              </div>
            ))}
          </dl>

          {(op.evidenceFr || op.evidenceEn) && (
            <div className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-2.5 py-2 text-[11px] leading-relaxed studio-ink-2">
              {lang === 'fr' ? (op.evidenceFr ?? op.evidenceEn) : (op.evidenceEn ?? op.evidenceFr)}
            </div>
          )}

          {onDeleteOpening && (
            <button
              type="button"
              onClick={() => onDeleteOpening(op.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 text-[11px] font-semibold hover:bg-red-500/10 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {lang === 'fr' ? 'Supprimer l’ouverture (Ctrl+Z)' : 'Delete opening (Ctrl+Z)'}
            </button>
          )}
        </div>
      </aside>
    );
  }

  // ISSUE
  const issue = project.validationIssues.find((i) => i.id === primary.id);
  if (!issue) return null;
  return (
    <aside className="kjl-drawer-in kjl-bevel w-[304px] shrink-0 border-l studio-border studio-surface flex flex-col p-4 space-y-3 z-10 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[11px] font-bold text-amber-600 dark:text-amber-400">{issue.code}</span>
        <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"><X className="w-4 h-4" /></button>
      </div>
      <div className="font-semibold studio-ink">{lang === 'fr' ? issue.titleFr : issue.titleEn}</div>
      <p className="text-[11px] studio-ink-2 leading-relaxed">{lang === 'fr' ? issue.descriptionFr : issue.descriptionEn}</p>
      {issue.suggestedFixFr && (
        <div className="p-2.5 rounded-lg bg-sky-500/10 border border-sky-500/25 text-[11px] text-sky-800 dark:text-sky-300">
          {lang === 'fr' ? issue.suggestedFixFr : issue.suggestedFixEn}
        </div>
      )}
    </aside>
  );
}
