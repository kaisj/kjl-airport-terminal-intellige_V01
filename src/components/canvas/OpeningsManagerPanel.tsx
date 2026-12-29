import React, { useEffect, useMemo, useState } from 'react';
import {
  Accessibility,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Copy,
  Crosshair,
  DoorClosed,
  DoorOpen,
  Eye,
  EyeOff,
  Luggage,
  Magnet,
  Minus,
  MousePointerClick,
  MoveHorizontal,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import type {
  AirportProject,
  AppLanguage,
  Opening,
  OpeningDirection,
  OpeningKind,
  OpeningState,
  Point2D,
} from '../../schema/types';
import {
  OPENING_KIND_META,
  OPENING_KIND_ORDER,
  OPENING_MAX_WIDTH_M,
  OPENING_MIN_WIDTH_M,
  PMR_MIN_CLEAR_WIDTH_M,
  clampOpeningWidth,
  computeOpeningStats,
  findNearestOpeningAnchor,
  nudgeOpeningAlongBoundary,
  openingCandidateMatchesStored,
  openingIsControlled,
  resizeOpeningWidth,
  type ManualOpeningInput,
  type OpeningCandidate,
} from '../../engines/openingEngine';
import type { TopoCoverageReport } from '../../engines/topoTwinEngine';

export interface OpeningPlacementPreset {
  kind: OpeningKind;
  widthMeters: number;
  direction: OpeningDirection;
  state: OpeningState;
  requiredBadgeTier?: Opening['requiredBadgeTier'];
}

interface OpeningsManagerPanelProps {
  lang: AppLanguage;
  project: AirportProject;
  activeLevelId: string;
  selectedOpeningId: string | null;
  topoReport: TopoCoverageReport | null;
  detectedCandidates: OpeningCandidate[];
  placementActive: boolean;
  placementPreset: OpeningPlacementPreset;
  showAllModes: boolean;
  onToggleShowAllModes: (next: boolean) => void;
  onChangePlacementPreset: (next: OpeningPlacementPreset) => void;
  onTogglePlacementMode: (active: boolean) => void;
  onSelectOpening: (openingId: string | null) => void;
  onFocusPoint: (pos: Point2D) => void;
  onCreateOpening: (input: ManualOpeningInput) => void;
  onUpdateOpening: (id: string, patch: Partial<Opening>) => void;
  onResizeOpening: (id: string, widthM: number) => void;
  onMoveOpening: (id: string, position: Point2D, angleRad: number) => void;
  onDuplicateOpening: (id: string) => void;
  onDeleteOpening: (id: string) => void;
  onRegisterDetected?: () => void;
  onClose: () => void;
}

type ManagerTab = 'list' | 'create' | 'edit';

const ALL_PRESET_WIDTHS = [0.9, 1.2, 1.8, 2.4, 3.6, 4.5];

function kindIcon(kind: OpeningKind, className = 'w-3.5 h-3.5') {
  switch (kind) {
    case 'DOOR': return <DoorOpen className={className} />;
    case 'AIRLOCK_SAS': return <DoorClosed className={className} />;
    case 'SECURITY_CHECKPOINT': return <ShieldCheck className={className} />;
    case 'BAGGAGE_PASS': return <Luggage className={className} />;
    case 'VEHICLE_GATE': return <Truck className={className} />;
    case 'PASSAGE': return <ArrowLeftRight className={className} />;
    default: return <SlidersHorizontal className={className} />;
  }
}

function stateDotClass(state: OpeningState): string {
  switch (state) {
    case 'OPEN': return 'bg-emerald-500';
    case 'CONTROLLED': return 'bg-amber-500';
    case 'CLOSED': return 'bg-rose-500';
    default: return 'bg-slate-400';
  }
}

function stateLabel(state: OpeningState, fr: boolean): string {
  switch (state) {
    case 'OPEN': return fr ? 'Ouvert' : 'Open';
    case 'CONTROLLED': return fr ? 'Contrôlé' : 'Controlled';
    case 'CLOSED': return fr ? 'Fermé' : 'Closed';
    default: return fr ? 'Inconnu' : 'Unknown';
  }
}

function directionLabel(dir: OpeningDirection, fr: boolean): string {
  if (dir === 'A_TO_B') return 'A → B';
  if (dir === 'B_TO_A') return 'B → A';
  return fr ? 'Bidirectionnel (↔)' : 'Bidirectional (↔)';
}

export function OpeningsManagerPanel({
  lang,
  project,
  activeLevelId,
  selectedOpeningId,
  topoReport,
  detectedCandidates,
  placementActive,
  placementPreset,
  showAllModes,
  onToggleShowAllModes,
  onChangePlacementPreset,
  onTogglePlacementMode,
  onSelectOpening,
  onFocusPoint,
  onCreateOpening,
  onUpdateOpening,
  onResizeOpening,
  onMoveOpening,
  onDuplicateOpening,
  onDeleteOpening,
  onRegisterDetected,
  onClose,
}: OpeningsManagerPanelProps) {
  const fr = lang === 'fr';
  const [tab, setTab] = useState<ManagerTab>(selectedOpeningId ? 'edit' : 'list');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'ALL' | OpeningKind>('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Form state for precision creation
  const levelZones = useMemo(
    () => [...project.zones.filter((z) => z.levelId === activeLevelId)].sort((a, b) => a.code.localeCompare(b.code)),
    [project.zones, activeLevelId]
  );
  const [createZoneAId, setCreateZoneAId] = useState<string>(() => levelZones[0]?.id ?? '');
  const [createZoneBId, setCreateZoneBId] = useState<string>('__EXT__');
  const [createName, setCreateName] = useState('');

  useEffect(() => {
    if (levelZones.length > 0 && !levelZones.some((z) => z.id === createZoneAId)) {
      setCreateZoneAId(levelZones[0].id);
    }
    if (createZoneBId !== '__EXT__' && !levelZones.some((z) => z.id === createZoneBId)) {
      setCreateZoneBId('__EXT__');
    }
  }, [levelZones, createZoneAId, createZoneBId]);

  // Switch automatically to Edit tab when a user clicks an opening on canvas
  useEffect(() => {
    if (selectedOpeningId) {
      setTab('edit');
      setConfirmDeleteId(null);
    }
  }, [selectedOpeningId]);

  const activeLevel = project.levels.find((l) => l.id === activeLevelId);
  const zoneById = useMemo(() => new Map(project.zones.map((z) => [z.id, z])), [project.zones]);

  const levelOpenings = useMemo(
    () => (project.openings ?? []).filter((op) => op.levelId === activeLevelId),
    [project.openings, activeLevelId]
  );
  const stats = useMemo(() => computeOpeningStats(project.openings ?? [], activeLevelId), [project.openings, activeLevelId]);

  const unregisteredCandidates = useMemo(
    () => detectedCandidates.filter((c) => c.levelId === activeLevelId && !openingCandidateMatchesStored(c, project.openings ?? [])),
    [detectedCandidates, activeLevelId, project.openings]
  );

  const filteredOpenings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return levelOpenings.filter((op) => {
      if (kindFilter !== 'ALL' && op.kind !== kindFilter) return false;
      if (!q) return true;
      const zA = zoneById.get(op.zoneAId);
      const zB = op.zoneBId ? zoneById.get(op.zoneBId) : undefined;
      const hay = `${op.code} ${op.name} ${zA?.code ?? ''} ${zA?.name ?? ''} ${zB?.code ?? ''} ${zB?.name ?? 'EXT'}`.toLowerCase();
      return hay.includes(q);
    });
  }, [levelOpenings, kindFilter, search, zoneById]);

  const selectedOpening = useMemo(
    () => (selectedOpeningId ? (project.openings ?? []).find((op) => op.id === selectedOpeningId) ?? null : null),
    [project.openings, selectedOpeningId]
  );

  const selectedZoneLabel = (op: Opening) => {
    const a = zoneById.get(op.zoneAId)?.code ?? op.zoneAId;
    const b = op.zoneBId ? (zoneById.get(op.zoneBId)?.code ?? op.zoneBId) : 'EXT';
    return `${a} ↔ ${b}`;
  };

  const handleFormCreate = () => {
    const zA = createZoneAId || levelZones[0]?.id;
    if (!zA) return;
    const zB = createZoneBId === '__EXT__' || createZoneBId === zA ? null : createZoneBId;
    const anchor = findNearestOpeningAnchor(zA, zB, activeLevelId, project, topoReport ?? undefined);
    const zoneA = zoneById.get(zA);
    const fallbackPos: Point2D = anchor?.position ?? { x: 0, y: 0 };
    onCreateOpening({
      levelId: activeLevelId,
      zoneAId: zA,
      zoneBId: zB,
      position: fallbackPos,
      angleRad: anchor?.angleRad ?? 0,
      kind: placementPreset.kind,
      name: createName.trim() || undefined,
      widthMeters: placementPreset.widthMeters,
      direction: placementPreset.direction,
      state: placementPreset.state,
      requiredBadgeTier: placementPreset.requiredBadgeTier,
    });
    if (zoneA || anchor) onFocusPoint(fallbackPos);
    setCreateName('');
    setTab('edit');
  };

  const selectedWidth = selectedOpening?.widthMeters?.value ?? null;
  const selectedPmrOk = selectedWidth !== null && selectedWidth >= PMR_MIN_CLEAR_WIDTH_M;
  const selectedAngleDeg = selectedOpening ? Math.round(((selectedOpening.angleRad ?? 0) * 180) / Math.PI) : 0;

  return (
    <div
      className="absolute top-14 right-3 bottom-10 w-[392px] max-w-[94vw] rounded-2xl border studio-border studio-glass shadow-2xl z-30 flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="false"
      aria-label={fr ? 'Gestionnaire des baies et ouvertures' : 'Bays and openings manager'}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b studio-border flex items-center justify-between gap-2 shrink-0 bg-teal-500/5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <DoorOpen className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-xs font-bold studio-ink truncate">
                {fr ? 'Baies & Ouvertures' : 'Bays & Openings'}
              </h2>
              <span className="px-1.5 py-0.5 rounded bg-teal-500/15 text-teal-700 dark:text-teal-300 font-mono text-[9.5px] font-bold shrink-0">
                {activeLevel?.code ?? 'L?'}
              </span>
            </div>
            <p className="text-[10px] studio-ink-muted truncate">
              {fr
                ? 'Ajout, déplacement, dimensionnement & contrôle PMR'
                : 'Add, move, resize & PMR compliance control'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onToggleShowAllModes(!showAllModes)}
            title={showAllModes
              ? (fr ? 'Baies visibles sur toutes les vues (cliquer pour masquer hors TopoTwin)' : 'Visible in all symbologies')
              : (fr ? 'Afficher les baies sur toutes les vues' : 'Show openings in all symbologies')}
            className={`p-1.5 rounded-lg border text-[10px] cursor-pointer transition-colors ${
              showAllModes
                ? 'border-teal-500/40 bg-teal-500/12 text-teal-700 dark:text-teal-300'
                : 'studio-border studio-ink-muted hover:bg-slate-500/10'
            }`}
          >
            {showAllModes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              onTogglePlacementMode(false);
              onClose();
            }}
            title={fr ? 'Fermer la fenêtre' : 'Close window'}
            className="p-1.5 rounded-lg studio-ink-muted hover:bg-slate-500/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="px-3.5 py-2 border-b studio-border grid grid-cols-4 gap-1.5 shrink-0 studio-surface-alt">
        <div className="rounded-lg border studio-border studio-surface px-2 py-1 text-center">
          <div className="font-mono text-xs font-bold studio-ink tabular-nums">{stats.total}</div>
          <div className="text-[9px] studio-ink-muted">{fr ? 'Baies' : 'Total'}</div>
        </div>
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2 py-1 text-center">
          <div className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{stats.pmrCompliant}</div>
          <div className="text-[9px] text-emerald-700/80 dark:text-emerald-400/80">{fr ? 'PMR OK' : 'PMR OK'}</div>
        </div>
        <div className={`rounded-lg border px-2 py-1 text-center ${
          stats.pmrNonCompliant > 0
            ? 'border-rose-500/30 bg-rose-500/8'
            : 'border-amber-500/25 bg-amber-500/5'
        }`}>
          <div className={`font-mono text-xs font-bold tabular-nums ${
            stats.pmrNonCompliant > 0
              ? 'text-rose-600 dark:text-rose-400'
              : 'text-amber-700 dark:text-amber-400'
          }`}>
            {stats.widthUnknown + stats.pmrNonCompliant}
          </div>
          <div className="text-[9px] studio-ink-muted">{fr ? 'À coter' : 'Check'}</div>
        </div>
        <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-2 py-1 text-center">
          <div className="font-mono text-xs font-bold text-sky-700 dark:text-sky-400 tabular-nums">{stats.controlled}</div>
          <div className="text-[9px] text-sky-700/80 dark:text-sky-400/80">{fr ? 'Sûreté' : 'Ctrl.'}</div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="px-3.5 pt-2.5 pb-2 border-b studio-border flex items-center gap-1 shrink-0">
        {([
          { id: 'list' as ManagerTab, fr: `Inventaire (${stats.total})`, en: `List (${stats.total})` },
          { id: 'create' as ManagerTab, fr: 'Ajouter / Poser', en: 'Add / Place' },
          { id: 'edit' as ManagerTab, fr: selectedOpening ? selectedOpening.code : 'Édition', en: selectedOpening ? selectedOpening.code : 'Edit' },
        ]).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              if (t.id !== 'create' && placementActive) onTogglePlacementMode(false);
            }}
            className={`flex-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
              tab === t.id
                ? 'bg-teal-600 text-white shadow-sm'
                : 'studio-ink-2 hover:bg-slate-500/10 border studio-border'
            }`}
          >
            {fr ? t.fr : t.en}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
        {/* ==================== TAB: LIST / INVENTORY ==================== */}
        {tab === 'list' && (
          <>
            {/* AutoCAD Detection Banner OR Honest Status */}
            {unregisteredCandidates.length > 0 ? (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    {fr
                      ? `${unregisteredCandidates.length} ouverture(s) détectée(s)`
                      : `${unregisteredCandidates.length} detected opening(s)`}
                  </div>
                  <div className="text-[10px] text-amber-700/85 dark:text-amber-300/85">
                    {fr ? 'Blocs AutoCAD ou croisements de flux trouvés' : 'CAD blocks or flow crossings found'}
                  </div>
                </div>
                {onRegisterDetected && (
                  <button
                    type="button"
                    onClick={onRegisterDetected}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10.5px] font-semibold cursor-pointer shrink-0"
                  >
                    {fr ? 'Importer' : 'Import'}
                  </button>
                )}
              </div>
            ) : (
              <div className="rounded-xl border studio-border studio-surface-alt px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-[10.5px] studio-ink-muted leading-snug">
                  {fr
                    ? 'Aucun bloc porte AutoCAD non importé sur ce niveau. Posez vos baies manuellement.'
                    : 'No unimported CAD door blocks on this level. Place bays manually.'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setTab('create');
                    onTogglePlacementMode(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[10.5px] font-semibold cursor-pointer shrink-0"
                >
                  <Plus className="w-3 h-3" />
                  {fr ? 'Poser' : 'Place'}
                </button>
              </div>
            )}

            {/* Search & Type Filter */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 studio-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={fr ? 'Rechercher code, nom, zone…' : 'Search code, name, zone…'}
                  className="studio-input w-full pl-8 pr-2.5 py-1.5 text-[11px]"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setKindFilter('ALL')}
                  className={`px-2 py-0.5 rounded-md text-[10px] font-medium border cursor-pointer ${
                    kindFilter === 'ALL'
                      ? 'bg-teal-600 border-teal-600 text-white'
                      : 'studio-border studio-ink-2 hover:bg-slate-500/10'
                  }`}
                >
                  {fr ? 'Tous' : 'All'} ({stats.total})
                </button>
                {OPENING_KIND_ORDER.filter((k) => (stats.byKind[k] ?? 0) > 0).map((k) => {
                  const meta = OPENING_KIND_META[k];
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKindFilter(k)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-medium border cursor-pointer ${
                        kindFilter === k
                          ? 'text-white border-transparent'
                          : 'studio-border studio-ink-2 hover:bg-slate-500/10'
                      }`}
                      style={kindFilter === k ? { backgroundColor: meta.colorHex } : undefined}
                    >
                      {fr ? meta.shortFr : meta.shortEn} ({stats.byKind[k]})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Opening Cards */}
            {filteredOpenings.length === 0 ? (
              <div className="rounded-xl border border-dashed studio-border p-6 text-center space-y-2.5">
                <div className="w-10 h-10 rounded-full bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center mx-auto">
                  <DoorOpen className="w-5 h-5" />
                </div>
                <div className="text-xs font-semibold studio-ink">
                  {stats.total === 0
                    ? (fr ? 'Aucune baie enregistrée sur ce niveau' : 'No bays registered on this level')
                    : (fr ? 'Aucun résultat pour ce filtre' : 'No openings match this filter')}
                </div>
                <p className="text-[11px] studio-ink-muted leading-relaxed">
                  {fr
                    ? 'Ajoutez des portes, sas, passages PMR, baies bagages ou portails véhicules directement sur le plan ou via le formulaire.'
                    : 'Add doors, airlocks, PMR passages, baggage bays or vehicle gates directly on the plan or via the form.'}
                </p>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setTab('create');
                      onTogglePlacementMode(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    <MousePointerClick className="w-3.5 h-3.5" />
                    {fr ? 'Poser sur le plan' : 'Place on plan'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('create');
                      onTogglePlacementMode(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border studio-border studio-surface studio-ink text-[11px] font-medium hover:border-teal-500/50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {fr ? 'Formulaire' : 'Form'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredOpenings.map((op) => {
                  const meta = OPENING_KIND_META[op.kind] ?? OPENING_KIND_META.UNKNOWN;
                  const w = op.widthMeters?.value ?? null;
                  const pmrOk = w !== null && w >= PMR_MIN_CLEAR_WIDTH_M;
                  const pmrFail = w !== null && w < PMR_MIN_CLEAR_WIDTH_M;
                  const isSel = op.id === selectedOpeningId;
                  const confirmDel = confirmDeleteId === op.id;

                  return (
                    <div
                      key={op.id}
                      onClick={() => {
                        onSelectOpening(op.id);
                        setTab('edit');
                      }}
                      className={`rounded-xl border p-2.5 space-y-2 transition-colors cursor-pointer ${
                        isSel
                          ? 'border-teal-500 bg-teal-500/8 shadow-sm'
                          : 'studio-border studio-surface hover:border-teal-500/40'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-6 h-6 rounded-lg text-white flex items-center justify-center shrink-0"
                            style={{ backgroundColor: meta.colorHex }}
                          >
                            {kindIcon(op.kind, 'w-3.5 h-3.5')}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold studio-ink">{op.code}</span>
                              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${stateDotClass(op.state)}`} title={stateLabel(op.state, fr)} />
                              {openingIsControlled(op) && (
                                <ShieldCheck className="w-3 h-3 text-rose-500 shrink-0" />
                              )}
                            </div>
                            <div className="text-[10.5px] studio-ink-2 truncate">{op.name}</div>
                            <div className="font-mono text-[9.5px] studio-ink-muted">{selectedZoneLabel(op)}</div>
                          </div>
                        </div>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono font-semibold shrink-0 ${
                            pmrOk
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : pmrFail
                                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                : 'bg-slate-500/15 studio-ink-muted'
                          }`}
                        >
                          {w !== null ? `${w.toFixed(2)} m` : (fr ? 'n/d' : 'n/a')}
                        </span>
                      </div>

                      {/* Inline Quick Stepper + Actions */}
                      <div
                        className="flex items-center justify-between gap-1.5 pt-1.5 border-t studio-border"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center rounded-lg border studio-border studio-surface-alt overflow-hidden">
                          <button
                            type="button"
                            onClick={() => onResizeOpening(op.id, clampOpeningWidth((w ?? meta.defaultWidthM) - 0.1))}
                            title={fr ? 'Diminuer (−0,10 m)' : 'Shrink (−0.10 m)'}
                            className="p-1 hover:bg-slate-500/15 studio-ink-2 cursor-pointer"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="px-1.5 font-mono text-[10px] studio-ink tabular-nums min-w-[44px] text-center">
                            {w !== null ? `${w.toFixed(2)}m` : '?'}
                          </span>
                          <button
                            type="button"
                            onClick={() => onResizeOpening(op.id, clampOpeningWidth((w ?? meta.defaultWidthM) + 0.1))}
                            title={fr ? 'Agrandir (+0,10 m)' : 'Widen (+0.10 m)'}
                            className="p-1 hover:bg-slate-500/15 studio-ink-2 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>

                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectOpening(op.id);
                              onFocusPoint(op.position);
                            }}
                            title={fr ? 'Centrer sur le plan' : 'Center on plan'}
                            className="p-1 rounded-md studio-ink-muted hover:text-sky-600 hover:bg-slate-500/10 cursor-pointer"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDuplicateOpening(op.id)}
                            title={fr ? 'Dupliquer sur la même paroi' : 'Duplicate along wall'}
                            className="p-1 rounded-md studio-ink-muted hover:text-teal-600 hover:bg-slate-500/10 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          {confirmDel ? (
                            <button
                              type="button"
                              onClick={() => {
                                onDeleteOpening(op.id);
                                setConfirmDeleteId(null);
                              }}
                              className="px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold cursor-pointer"
                            >
                              {fr ? 'Confirmer' : 'Confirm'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(op.id)}
                              title={fr ? 'Supprimer la baie' : 'Delete opening'}
                              className="p-1 rounded-md studio-ink-muted hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ==================== TAB: CREATE / PLACE ==================== */}
        {tab === 'create' && (
          <div className="space-y-3">
            {/* Kind Picker Grid */}
            <div className="space-y-1.5">
              <label className="text-[10.5px] font-semibold uppercase tracking-wide studio-ink-muted block">
                {fr ? '1. Type de baie / ouverture' : '1. Bay / opening type'}
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {OPENING_KIND_ORDER.filter((k) => k !== 'UNKNOWN').map((k) => {
                  const meta = OPENING_KIND_META[k];
                  const active = placementPreset.kind === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        onChangePlacementPreset({
                          ...placementPreset,
                          kind: k,
                          widthMeters: meta.defaultWidthM,
                          state: meta.defaultState,
                        })
                      }
                      className={`p-2 rounded-xl border text-left transition-all cursor-pointer flex items-start gap-2 ${
                        active
                          ? 'border-teal-500 bg-teal-500/10 shadow-sm'
                          : 'studio-border studio-surface hover:border-teal-500/40'
                      }`}
                    >
                      <span
                        className="w-6 h-6 rounded-lg text-white flex items-center justify-center shrink-0 mt-0.5"
                        style={{ backgroundColor: meta.colorHex }}
                      >
                        {kindIcon(k, 'w-3.5 h-3.5')}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold studio-ink truncate">
                          {fr ? meta.shortFr : meta.shortEn}
                        </div>
                        <div className="font-mono text-[9.5px] studio-ink-muted">
                          {meta.defaultWidthM.toFixed(2)} m
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Clear Width Presets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[10.5px] font-semibold uppercase tracking-wide studio-ink-muted">
                  {fr ? '2. Largeur libre (m)' : '2. Clear width (m)'}
                </label>
                <span className="font-mono text-xs font-bold text-teal-600 dark:text-teal-400">
                  {placementPreset.widthMeters.toFixed(2)} m
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangePlacementPreset({ ...placementPreset, widthMeters: clampOpeningWidth(placementPreset.widthMeters - 0.1) })}
                  className="p-1.5 rounded-lg border studio-border studio-surface hover:bg-slate-500/10 cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={OPENING_MIN_WIDTH_M}
                  max={10}
                  step={0.1}
                  value={Math.min(10, placementPreset.widthMeters)}
                  onChange={(e) => onChangePlacementPreset({ ...placementPreset, widthMeters: clampOpeningWidth(Number(e.target.value)) })}
                  className="flex-1 accent-teal-600 cursor-pointer"
                />
                <button
                  type="button"
                  onClick={() => onChangePlacementPreset({ ...placementPreset, widthMeters: clampOpeningWidth(placementPreset.widthMeters + 0.1) })}
                  className="p-1.5 rounded-lg border studio-border studio-surface hover:bg-slate-500/10 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {OPENING_KIND_META[placementPreset.kind].presetsM.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onChangePlacementPreset({ ...placementPreset, widthMeters: w })}
                    className={`px-2 py-0.5 rounded-md border font-mono text-[10px] font-medium cursor-pointer ${
                      Math.abs(placementPreset.widthMeters - w) < 0.01
                        ? 'bg-teal-600 border-teal-600 text-white'
                        : 'studio-border studio-surface studio-ink-2 hover:border-teal-500/50'
                    }`}
                  >
                    {w.toFixed(2)}m{w === 0.9 ? ' PMR' : ''}
                  </button>
                ))}
              </div>
            </div>

            {/* Direction & State */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                  {fr ? 'Sens de passage' : 'Direction'}
                </label>
                <select
                  value={placementPreset.direction}
                  onChange={(e) => onChangePlacementPreset({ ...placementPreset, direction: e.target.value as OpeningDirection })}
                  className="studio-input w-full px-2 py-1.5 text-[11px]"
                >
                  <option value="BIDIRECTIONAL">{fr ? 'Bidirectionnel' : 'Bidirectional'}</option>
                  <option value="A_TO_B">A → B</option>
                  <option value="B_TO_A">B → A</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                  {fr ? 'État' : 'State'}
                </label>
                <select
                  value={placementPreset.state}
                  onChange={(e) => onChangePlacementPreset({ ...placementPreset, state: e.target.value as OpeningState })}
                  className="studio-input w-full px-2 py-1.5 text-[11px]"
                >
                  <option value="OPEN">{fr ? 'Ouvert' : 'Open'}</option>
                  <option value="CONTROLLED">{fr ? 'Contrôlé' : 'Controlled'}</option>
                  <option value="CLOSED">{fr ? 'Fermé' : 'Closed'}</option>
                  <option value="UNKNOWN">{fr ? 'Inconnu' : 'Unknown'}</option>
                </select>
              </div>
            </div>

            {/* Interactive Canvas Placement Card */}
            <div className={`rounded-xl border p-3 space-y-2 ${
              placementActive
                ? 'border-teal-500 bg-teal-500/12'
                : 'studio-border studio-surface-alt'
            }`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold studio-ink flex items-center gap-1.5">
                    <MousePointerClick className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    {fr ? 'Pose interactive sur le plan' : 'Interactive plan placement'}
                  </div>
                  <p className="text-[10px] studio-ink-muted leading-snug mt-0.5">
                    {placementActive
                      ? (fr
                        ? 'Actif ! Cliquez sur n’importe quelle paroi (frontière entre zones ou façade extérieure).'
                        : 'Active! Click any interior wall or exterior zone facade.')
                      : (fr
                        ? 'Aimante automatiquement la baie sur les parois communes ou les façades — même sans bloc AutoCAD.'
                        : 'Auto-snaps the bay onto shared walls or exterior facades — even without CAD blocks.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onTogglePlacementMode(!placementActive)}
                className={`w-full py-2 px-3 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors inline-flex items-center justify-center gap-1.5 ${
                  placementActive
                    ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 hover:opacity-90'
                    : 'bg-teal-600 hover:bg-teal-700 text-white'
                }`}
              >
                <MousePointerClick className="w-3.5 h-3.5" />
                {placementActive
                  ? (fr ? 'Arrêter la pose sur le plan' : 'Stop placement mode')
                  : (fr ? 'Activer la pose au clic' : 'Activate click placement')}
              </button>
            </div>

            {/* Precision Form Creation (No canvas click needed!) */}
            <div className="rounded-xl border studio-border studio-surface p-3 space-y-2.5">
              <div className="text-[11px] font-bold studio-ink flex items-center gap-1.5">
                <Plus className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                {fr ? 'Créer directement entre deux zones' : 'Create directly between zones'}
              </div>
              {levelZones.length === 0 ? (
                <div className="text-[10.5px] text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  {fr ? 'Créez d’abord une zone sur ce niveau.' : 'Create a zone on this level first.'}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">Zone A</label>
                      <select
                        value={createZoneAId}
                        onChange={(e) => setCreateZoneAId(e.target.value)}
                        className="studio-input w-full px-2 py-1 text-[10.5px]"
                      >
                        {levelZones.map((z) => (
                          <option key={z.id} value={z.id}>{z.code} · {z.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">Zone B</label>
                      <select
                        value={createZoneBId}
                        onChange={(e) => setCreateZoneBId(e.target.value)}
                        className="studio-input w-full px-2 py-1 text-[10.5px]"
                      >
                        <option value="__EXT__">{fr ? 'EXT · Façade' : 'EXT · Facade'}</option>
                        {levelZones
                          .filter((z) => z.id !== createZoneAId)
                          .map((z) => (
                            <option key={z.id} value={z.id}>{z.code} · {z.name}</option>
                          ))}
                      </select>
                    </div>
                  </div>
                  <input
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                    placeholder={fr ? 'Libellé personnalisé (ex: Porte PIF Nord)' : 'Custom label (e.g. North Gate)'}
                    className="studio-input w-full px-2.5 py-1.5 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={handleFormCreate}
                    className="w-full py-2 px-3 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold cursor-pointer inline-flex items-center justify-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {fr ? 'Créer la baie maintenant' : 'Create opening now'}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* ==================== TAB: EDIT SELECTED ==================== */}
        {tab === 'edit' && (
          selectedOpening ? (
            <div className="space-y-3">
              {/* Identity header */}
              <div className="rounded-xl border studio-border studio-surface-alt p-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-8 h-8 rounded-xl text-white flex items-center justify-center shrink-0"
                    style={{ backgroundColor: (OPENING_KIND_META[selectedOpening.kind] ?? OPENING_KIND_META.UNKNOWN).colorHex }}
                  >
                    {kindIcon(selectedOpening.kind, 'w-4 h-4')}
                  </span>
                  <div className="min-w-0">
                    <div className="font-mono text-xs font-bold studio-ink">{selectedOpening.code}</div>
                    <div className="text-[10px] studio-ink-muted truncate">{selectedZoneLabel(selectedOpening)}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onFocusPoint(selectedOpening.position)}
                    title={fr ? 'Centrer sur le plan' : 'Center on plan'}
                    className="p-1.5 rounded-lg border studio-border studio-surface studio-ink-2 hover:text-sky-600 cursor-pointer"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDuplicateOpening(selectedOpening.id)}
                    title={fr ? 'Dupliquer' : 'Duplicate'}
                    className="p-1.5 rounded-lg border studio-border studio-surface studio-ink-2 hover:text-teal-600 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Code & Name */}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Code</label>
                  <input
                    value={selectedOpening.code}
                    onChange={(e) => onUpdateOpening(selectedOpening.id, { code: e.target.value })}
                    className="studio-input w-full px-2 py-1.5 font-mono text-[11px]"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{fr ? 'Nom de la baie' : 'Opening name'}</label>
                  <input
                    value={selectedOpening.name}
                    onChange={(e) => onUpdateOpening(selectedOpening.id, { name: e.target.value })}
                    className="studio-input w-full px-2.5 py-1.5 text-[11px]"
                  />
                </div>
              </div>

              {/* Type selector grid */}
              <div className="space-y-1">
                <label className="text-[10px] font-semibold studio-ink-muted block">{fr ? 'Type d’ouverture' : 'Opening type'}</label>
                <div className="grid grid-cols-3 gap-1">
                  {OPENING_KIND_ORDER.filter((k) => k !== 'UNKNOWN').map((k) => {
                    const meta = OPENING_KIND_META[k];
                    const active = selectedOpening.kind === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => onUpdateOpening(selectedOpening.id, { kind: k })}
                        className={`px-1.5 py-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer inline-flex items-center justify-center gap-1 transition-colors ${
                          active
                            ? 'text-white border-transparent shadow-sm'
                            : 'studio-border studio-surface studio-ink-2 hover:bg-slate-500/10'
                        }`}
                        style={active ? { backgroundColor: meta.colorHex } : undefined}
                      >
                        {kindIcon(k, 'w-3 h-3')}
                        <span className="truncate">{fr ? meta.shortFr : meta.shortEn}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Resize Panel (Agrandir / Diminuer) */}
              <div className="rounded-xl border studio-border studio-surface p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-bold studio-ink flex items-center gap-1">
                    <MoveHorizontal className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    {fr ? 'Largeur libre (agrandir / diminuer)' : 'Clear width (resize)'}
                  </span>
                  <span className="font-mono text-sm font-bold studio-ink tabular-nums">
                    {selectedWidth !== null ? `${selectedWidth.toFixed(2)} m` : (fr ? 'n/d' : 'n/a')}
                  </span>
                </div>

                {/* PMR Status Pill */}
                <div className={`px-2 py-1 rounded-lg text-[10px] font-medium flex items-center gap-1.5 ${
                  selectedWidth === null
                    ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : selectedPmrOk
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-300'
                }`}>
                  {selectedWidth === null ? (
                    <AlertTriangle className="w-3 h-3 shrink-0" />
                  ) : selectedPmrOk ? (
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                  ) : (
                    <Accessibility className="w-3 h-3 shrink-0" />
                  )}
                  {selectedWidth === null
                    ? (fr ? 'Largeur non renseignée — non prise en compte PMR.' : 'Width unset — excluded from PMR checks.')
                    : selectedPmrOk
                      ? (fr ? `Conforme PMR (≥ ${PMR_MIN_CLEAR_WIDTH_M.toFixed(2)} m)` : `PMR compliant (≥ ${PMR_MIN_CLEAR_WIDTH_M.toFixed(2)} m)`)
                      : (fr ? `Trop étroit pour PMR (< ${PMR_MIN_CLEAR_WIDTH_M.toFixed(2)} m)` : `Below PMR width (< ${PMR_MIN_CLEAR_WIDTH_M.toFixed(2)} m)`)}
                </div>

                {/* Precision Slider & Stepper */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onResizeOpening(selectedOpening.id, clampOpeningWidth((selectedWidth ?? 1.2) - 0.5))}
                    className="px-1.5 py-1 rounded-md border studio-border studio-surface-alt font-mono text-[10px] studio-ink hover:bg-slate-500/10 cursor-pointer"
                  >
                    −0.5
                  </button>
                  <button
                    type="button"
                    onClick={() => onResizeOpening(selectedOpening.id, clampOpeningWidth((selectedWidth ?? 1.2) - 0.1))}
                    className="p-1 rounded-md border studio-border studio-surface-alt studio-ink hover:bg-slate-500/10 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <input
                    type="range"
                    min={OPENING_MIN_WIDTH_M}
                    max={Math.max(12, selectedWidth ?? 1.2)}
                    step={0.05}
                    value={selectedWidth ?? 1.2}
                    onChange={(e) => onResizeOpening(selectedOpening.id, Number(e.target.value))}
                    className="flex-1 accent-teal-600 cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => onResizeOpening(selectedOpening.id, clampOpeningWidth((selectedWidth ?? 1.2) + 0.1))}
                    className="p-1 rounded-md border studio-border studio-surface-alt studio-ink hover:bg-slate-500/10 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onResizeOpening(selectedOpening.id, clampOpeningWidth((selectedWidth ?? 1.2) + 0.5))}
                    className="px-1.5 py-1 rounded-md border studio-border studio-surface-alt font-mono text-[10px] studio-ink hover:bg-slate-500/10 cursor-pointer"
                  >
                    +0.5
                  </button>
                </div>

                {/* Standard Airport Width Presets */}
                <div className="flex flex-wrap gap-1">
                  {ALL_PRESET_WIDTHS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => onResizeOpening(selectedOpening.id, w)}
                      className={`px-2 py-0.5 rounded-md border font-mono text-[10px] cursor-pointer ${
                        selectedWidth !== null && Math.abs(selectedWidth - w) < 0.01
                          ? 'bg-teal-600 border-teal-600 text-white'
                          : 'studio-border studio-surface-alt studio-ink-2 hover:border-teal-500/50'
                      }`}
                    >
                      {w.toFixed(2)}m
                    </button>
                  ))}
                  <input
                    type="number"
                    min={OPENING_MIN_WIDTH_M}
                    max={OPENING_MAX_WIDTH_M}
                    step={0.05}
                    value={selectedWidth ?? ''}
                    placeholder="m"
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      if (raw === '') {
                        onUpdateOpening(selectedOpening.id, {
                          widthMeters: { value: null, unit: 'm', dataSource: 'USER_INPUT', isEstimate: false },
                        });
                      } else {
                        const v = Number.parseFloat(raw);
                        if (Number.isFinite(v)) {
                          onUpdateOpening(selectedOpening.id, { widthMeters: resizeOpeningWidth(selectedOpening, v) });
                        }
                      }
                    }}
                    className="studio-input w-16 px-1.5 py-0.5 font-mono text-[10px] text-right ml-auto"
                  />
                </div>
                <p className="text-[9.5px] studio-ink-muted">
                  {fr
                    ? 'Astuce : glissez aussi les 2 poignées rondes aux extrémités de la baie directement sur le plan.'
                    : 'Tip: drag either round jamb handle on the plan to resize live.'}
                </p>
              </div>

              {/* Move & Position */}
              <div className="rounded-xl border studio-border studio-surface p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-bold studio-ink flex items-center gap-1">
                    <Magnet className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    {fr ? 'Déplacement sur la paroi' : 'Move along wall'}
                  </span>
                  <span className="font-mono text-[9.5px] studio-ink-muted">
                    {fr ? 'Glisser = libre' : 'Drag = live'}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[-0.5, -0.1, 0.1, 0.5].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => {
                        const next = nudgeOpeningAlongBoundary(selectedOpening, delta, project, topoReport ?? undefined);
                        onMoveOpening(selectedOpening.id, next.position, next.angleRad);
                      }}
                      className="py-1 px-1.5 rounded-lg border studio-border studio-surface-alt font-mono text-[10px] font-medium studio-ink hover:border-sky-500/50 cursor-pointer"
                    >
                      {delta > 0 ? `+${delta}m` : `${delta}m`}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="text-[9.5px] studio-ink-muted block mb-0.5">X (m)</label>
                    <input
                      type="number"
                      step={0.1}
                      value={Number(selectedOpening.position.x.toFixed(2))}
                      onChange={(e) => {
                        const x = Number.parseFloat(e.target.value);
                        if (Number.isFinite(x)) {
                          onUpdateOpening(selectedOpening.id, { position: { ...selectedOpening.position, x } });
                        }
                      }}
                      className="studio-input w-full px-1.5 py-1 font-mono text-[10.5px]"
                    />
                  </div>
                  <div>
                    <label className="text-[9.5px] studio-ink-muted block mb-0.5">Y (m)</label>
                    <input
                      type="number"
                      step={0.1}
                      value={Number(selectedOpening.position.y.toFixed(2))}
                      onChange={(e) => {
                        const y = Number.parseFloat(e.target.value);
                        if (Number.isFinite(y)) {
                          onUpdateOpening(selectedOpening.id, { position: { ...selectedOpening.position, y } });
                        }
                      }}
                      className="studio-input w-full px-1.5 py-1 font-mono text-[10.5px]"
                    />
                  </div>
                  <div>
                    <label className="text-[9.5px] studio-ink-muted block mb-0.5">{fr ? 'Angle (°)' : 'Angle (°)'}</label>
                    <input
                      type="number"
                      step={5}
                      value={selectedAngleDeg}
                      onChange={(e) => {
                        const deg = Number.parseFloat(e.target.value);
                        if (Number.isFinite(deg)) {
                          onUpdateOpening(selectedOpening.id, { angleRad: Number(((deg * Math.PI) / 180).toFixed(4)) });
                        }
                      }}
                      className="studio-input w-full px-1.5 py-1 font-mono text-[10.5px]"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const snapped = nudgeOpeningAlongBoundary(selectedOpening, 0, project, topoReport ?? undefined);
                    onMoveOpening(selectedOpening.id, snapped.position, snapped.angleRad);
                  }}
                  className="w-full py-1.5 rounded-lg border studio-border studio-surface-alt text-[10.5px] font-medium studio-ink-2 hover:border-sky-500/50 cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  <Magnet className="w-3 h-3" />
                  {fr ? 'Ré-aimanter exactement sur la paroi' : 'Re-snap exactly onto wall'}
                </button>
              </div>

              {/* Flow & Security Controls */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{fr ? 'Direction' : 'Direction'}</label>
                  <select
                    value={selectedOpening.direction}
                    onChange={(e) => onUpdateOpening(selectedOpening.id, { direction: e.target.value as OpeningDirection })}
                    className="studio-input w-full px-2 py-1.5 text-[11px]"
                  >
                    <option value="BIDIRECTIONAL">{directionLabel('BIDIRECTIONAL', fr)}</option>
                    <option value="A_TO_B">A → B</option>
                    <option value="B_TO_A">B → A</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{fr ? 'État' : 'State'}</label>
                  <select
                    value={selectedOpening.state}
                    onChange={(e) => onUpdateOpening(selectedOpening.id, { state: e.target.value as OpeningState })}
                    className="studio-input w-full px-2 py-1.5 text-[11px]"
                  >
                    <option value="OPEN">{fr ? 'Ouvert' : 'Open'}</option>
                    <option value="CONTROLLED">{fr ? 'Contrôlé' : 'Controlled'}</option>
                    <option value="CLOSED">{fr ? 'Fermé' : 'Closed'}</option>
                    <option value="UNKNOWN">{fr ? 'Inconnu' : 'Unknown'}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                  {fr ? 'Badge de sûreté requis' : 'Required security badge'}
                </label>
                <select
                  value={selectedOpening.requiredBadgeTier ?? ''}
                  onChange={(e) =>
                    onUpdateOpening(selectedOpening.id, {
                      requiredBadgeTier: e.target.value === '' ? undefined : (e.target.value as Opening['requiredBadgeTier']),
                    })
                  }
                  className="studio-input w-full px-2 py-1.5 text-[11px]"
                >
                  <option value="">{fr ? 'Dérivé automatiquement des zones' : 'Derived from zones'}</option>
                  <option value="LANDSIDE_PUBLIC">{fr ? 'Public (Landside)' : 'Public (Landside)'}</option>
                  <option value="AIRSIDE_ALPHA">Alpha — Zones sensibles</option>
                  <option value="AIRSIDE_BRAVO">Bravo — Côté piste</option>
                  <option value="AIRSIDE_CHARLIE">Charlie — Sûreté générale</option>
                </select>
              </div>

              {/* Zone A / Zone B Reassignment */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Zone A</label>
                  <select
                    value={selectedOpening.zoneAId}
                    onChange={(e) => onUpdateOpening(selectedOpening.id, { zoneAId: e.target.value })}
                    className="studio-input w-full px-2 py-1 text-[10.5px]"
                  >
                    {levelZones.map((z) => (
                      <option key={z.id} value={z.id}>{z.code}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Zone B</label>
                  <select
                    value={selectedOpening.zoneBId ?? '__EXT__'}
                    onChange={(e) =>
                      onUpdateOpening(selectedOpening.id, {
                        zoneBId: e.target.value === '__EXT__' ? null : e.target.value,
                      })
                    }
                    className="studio-input w-full px-2 py-1 text-[10.5px]"
                  >
                    <option value="__EXT__">EXT</option>
                    {levelZones
                      .filter((z) => z.id !== selectedOpening.zoneAId)
                      .map((z) => (
                        <option key={z.id} value={z.id}>{z.code}</option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Inline Delete Action (no window.confirm) */}
              <div className="pt-2 border-t studio-border">
                {confirmDeleteId === selectedOpening.id ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteOpening(selectedOpening.id);
                        setConfirmDeleteId(null);
                        onSelectOpening(null);
                        setTab('list');
                      }}
                      className="flex-1 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {fr ? `Confirmer la suppression (${selectedOpening.code})` : `Confirm delete (${selectedOpening.code})`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-3 py-2 rounded-lg border studio-border studio-ink-2 text-[11px] hover:bg-slate-500/10 cursor-pointer"
                    >
                      {fr ? 'Annuler' : 'Cancel'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(selectedOpening.id)}
                    className="w-full py-2 rounded-lg border border-rose-500/40 text-rose-600 dark:text-rose-400 text-[11px] font-semibold hover:bg-rose-500/10 cursor-pointer inline-flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {fr ? 'Supprimer cette baie (Ctrl+Z pour annuler)' : 'Delete this opening (Ctrl+Z to undo)'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed studio-border p-6 text-center space-y-2">
              <div className="text-xs font-semibold studio-ink">
                {fr ? 'Aucune baie sélectionnée' : 'No opening selected'}
              </div>
              <p className="text-[11px] studio-ink-muted">
                {fr
                  ? 'Cliquez sur une baie dans le plan ou dans l’inventaire pour modifier son type, sa largeur, sa position et ses règles de sûreté.'
                  : 'Click an opening on the plan or in the list to edit its type, width, position and security rules.'}
              </p>
              <button
                type="button"
                onClick={() => setTab('list')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-teal-600 text-white text-[11px] font-semibold cursor-pointer"
              >
                {fr ? 'Voir l’inventaire' : 'Open list'}
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}
