import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Building2, Check, FileUp, Layers, Search, Square, X } from 'lucide-react';
import {
  importFromParsedDxfAsync,
  parseDxfRawAsync,
  summarizeDxfInspection,
  type DxfImportResult,
  type DxfImportStageInfo,
  type DxfInspectionSummary,
  type RawDxfParseResult,
} from '../engines/dxfParser';
import type { AppLanguage, DrawingUnits, Level } from '../schema/types';

interface DxfImportWizardModalProps {
  open: boolean;
  onClose: () => void;
  levels: Level[];
  activeLevelId: string;
  lang: AppLanguage;
  onCompleteImport: (result: DxfImportResult, autoDetectZones: boolean, newLevelsCreated: Level[]) => void;
  onImportProjectJson: (jsonText: string) => void;
  /**
   * Fichier DXF déjà chargé en amont — import local direct ou DXF fraîchement
   * converti depuis un DWG via le Bridge V01 (Import Drawing). Le nonce
   * garantit qu'un même pré-remplissage n'est appliqué qu'une seule fois.
   */
  prefilledFile?: { fileName: string; content: string; nonce: number } | null;
}

type BlockExpandMode = 'fast' | 'partial' | 'full';

const UNIT_OPTIONS: DrawingUnits[] = ['Meters', 'Millimeters', 'Centimeters', 'Feet', 'Inches', 'Unitless'];
const HEAVY_LAYER_THRESHOLD = 2_000;
const AUTO_FAST_INSERT_THRESHOLD = 1_500;
const PARTIAL_BLOCK_CAP = 25_000;

export function DxfImportWizardModal({
  open, onClose, levels, activeLevelId, lang, onCompleteImport, onImportProjectJson, prefilledFile,
}: DxfImportWizardModalProps) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [hasParsedFile, setHasParsedFile] = useState(false);
  const [mode, setMode] = useState<'SINGLE_LEVEL' | 'SPLIT_BY_LAYER_MAP'>('SINGLE_LEVEL');
  const [targetLevelId, setTargetLevelId] = useState<string>(activeLevelId);
  const [overrideUnits, setOverrideUnits] = useState<DrawingUnits>('Meters');
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [excludedLayers, setExcludedLayers] = useState<Set<string>>(new Set());
  const [alreadyImportedLayers, setAlreadyImportedLayers] = useState<Set<string>>(new Set());
  const [layerToLevelMap, setLayerToLevelMap] = useState<Record<string, string>>({});
  const [layerSearch, setLayerSearch] = useState('');
  const [blockMode, setBlockMode] = useState<BlockExpandMode>('full');
  const [stagedMode, setStagedMode] = useState(false);
  const [stageCount, setStageCount] = useState(0);
  const [autoDetectZones, setAutoDetectZones] = useState(true);
  const [extraLevels, setExtraLevels] = useState<Level[]>([]);
  const [newLevelCode, setNewLevelCode] = useState('');
  const [newLevelName, setNewLevelName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const allLevels = useMemo(() => [...levels, ...extraLevels].sort((a, b) => a.order - b.order), [levels, extraLevels]);

  // Résultat brut du parsing conservé en ref : l'import ne re-parse plus jamais
  // le fichier une 2e fois et la chaîne DXF brute peut être libérée de l'état.
  const parsedRawRef = useRef<RawDxfParseResult | null>(null);
  const contentHeadRef = useRef<string>('');
  const abortRef = useRef<AbortController | null>(null);

  const [inspection, setInspection] = useState<DxfInspectionSummary | null>(null);
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [importProgress, setImportProgress] = useState<number | null>(null);
  const [stageInfo, setStageInfo] = useState<DxfImportStageInfo | null>(null);

  const isBusy = scanProgress !== null || importProgress !== null;

  // Annulation propre si la modale est démontée en cours de traitement.
  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  // Resynchronisation à chaque ouverture : l'assistant est monté en permanence
  // par App, donc targetLevelId/extraLevels (useState initiaux) désignaient
  // encore les niveaux de l'ANCIEN projet après création/ouverture d'un projet.
  useEffect(() => {
    if (!open) return;
    setExtraLevels([]);
    setErrorMsg(null);
    setInfoMsg(null);
    setTargetLevelId(
      levels.some((l) => l.id === activeLevelId) ? activeLevelId : levels[0]?.id ?? activeLevelId,
    );
    // Volontairement [open] uniquement : les niveaux capturés sont ceux du
    // projet au moment de l'ouverture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const appliedPrefillNonceRef = useRef<number | null>(null);

  const cancelActiveJob = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const loadDxfContent = useCallback(async (name: string, text: string, levelsPool: Level[]) => {
    cancelActiveJob();
    const controller = new AbortController();
    abortRef.current = controller;

    setFileName(name);
    setHasParsedFile(false);
    parsedRawRef.current = null;
    contentHeadRef.current = text.slice(0, 512);
    setExcludedLayers(new Set());
    setAlreadyImportedLayers(new Set());
    setLayerSearch('');
    setStageCount(0);
    setInspection(null);
    setErrorMsg(null);
    setInfoMsg(null);
    setScanProgress(0);
    setStageInfo({ stage: 'parse', progress: 0 });
    try {
      const raw = await parseDxfRawAsync(text, (p) => {
        setScanProgress(p);
        setStageInfo({ stage: 'parse', progress: p });
      }, controller.signal);
      if (controller.signal.aborted) return;
      parsedRawRef.current = raw;
      const info = summarizeDxfInspection(raw, name);
      setInspection(info);
      setHasParsedFile(true);
      if (info.detectedUnits !== 'Unitless') setOverrideUnits(info.detectedUnits);
      const insertCount = info.entityCounts['INSERT'] ?? 0;
      if (insertCount > AUTO_FAST_INSERT_THRESHOLD) {
        setBlockMode('fast');
        setStagedMode(true);
      } else {
        setBlockMode('full');
      }
      const suggestedMap: Record<string, string> = {};
      for (const l of info.layers) {
        if (l.suggestedLevelHint) {
          const match = levelsPool.find((lv) => lv.code.toUpperCase() === l.suggestedLevelHint?.toUpperCase());
          if (match) suggestedMap[l.name] = match.id;
        }
      }
      setLayerToLevelMap(suggestedMap);
    } catch (err) {
      if (controller.signal.aborted) {
        setInfoMsg(lang === 'fr' ? 'Analyse DXF interrompue.' : 'DXF analysis cancelled.');
      } else {
        setErrorMsg(`Erreur lecture DXF : ${(err as Error).message}`);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setScanProgress(null);
      setStageInfo(null);
    }
  }, [cancelActiveJob, lang]);

  // Pré-remplissage Import Drawing : DXF direct ou DXF converti via le Bridge.
  useEffect(() => {
    if (!open || !prefilledFile) return;
    if (appliedPrefillNonceRef.current === prefilledFile.nonce) return;
    appliedPrefillNonceRef.current = prefilledFile.nonce;
    setErrorMsg(null);
    void loadDxfContent(prefilledFile.fileName, prefilledFile.content, levels);
  }, [open, prefilledFile, levels, loadDxfContent]);

  const nonEmptyLayers = useMemo(
    () => (inspection?.layers ?? []).filter((l) => l.count > 0),
    [inspection],
  );

  const visibleLayers = useMemo(() => {
    const q = layerSearch.trim().toLowerCase();
    if (!q) return nonEmptyLayers;
    return nonEmptyLayers.filter((l) => l.name.toLowerCase().includes(q));
  }, [nonEmptyLayers, layerSearch]);

  const selectedLayerCount = useMemo(
    () => nonEmptyLayers.filter((l) => !excludedLayers.has(l.name)).length,
    [nonEmptyLayers, excludedLayers],
  );

  if (!open) return null;

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setInfoMsg(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        onImportProjectJson(text);
        onClose();
        return;
      }
      void loadDxfContent(file.name, text, allLevels);
    } catch (err) {
      setErrorMsg(
        lang === 'fr'
          ? `Impossible de lire le fichier (${(err as Error).message}).`
          : `Failed to read file (${(err as Error).message}).`,
      );
    }
  };

  const toggleLayer = (name: string) => {
    setExcludedLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const applyLayerPreset = (preset: 'all' | 'none' | 'closed' | 'light') => {
    const next = new Set<string>();
    for (const l of nonEmptyLayers) {
      if (preset === 'none') next.add(l.name);
      else if (preset === 'closed' && l.closedCount === 0) next.add(l.name);
      else if (preset === 'light' && l.count > HEAVY_LAYER_THRESHOLD) next.add(l.name);
      else if (preset === 'all' && alreadyImportedLayers.has(l.name)) next.add(l.name);
    }
    setExcludedLayers(next);
  };

  const addQuickLevel = () => {
    if (!newLevelCode.trim() || !newLevelName.trim()) return;
    const maxOrder = allLevels.reduce((m, l) => Math.max(m, l.order), 0);
    const lv: Level = {
      id: `lvl-custom-${Date.now().toString(36)}`,
      code: newLevelCode.trim().toUpperCase(),
      name: newLevelName.trim(),
      elevationMeters: (maxOrder + 1) * 4.5,
      order: maxOrder + 1,
      drawingIds: [],
      originOffset: { x: 0, y: 0 },
      colorHex: '#6366F1',
      visible: true,
    };
    setExtraLevels((p) => [...p, lv]);
    setTargetLevelId(lv.id);
    setNewLevelCode('');
    setNewLevelName('');
  };

  const handleConfirm = async () => {
    const raw = parsedRawRef.current;
    if (!raw || !fileName || isBusy) return;
    if (selectedLayerCount === 0) {
      setErrorMsg(
        lang === 'fr'
          ? 'Sélectionnez au moins un calque à importer.'
          : 'Select at least one layer to import.',
      );
      return;
    }

    const validLevelIds = new Set(allLevels.map((l) => l.id));
    const safeTargetLevelId = validLevelIds.has(targetLevelId)
      ? targetLevelId
      : validLevelIds.has(activeLevelId)
        ? activeLevelId
        : allLevels[0]?.id ?? targetLevelId;
    const safeLayerToLevelMap = Object.fromEntries(
      Object.entries(layerToLevelMap).filter(([, levelId]) => validLevelIds.has(levelId)),
    );

    const controller = new AbortController();
    abortRef.current = controller;
    setImportProgress(0);
    setStageInfo({ stage: blockMode === 'fast' ? 'convert' : 'expand', progress: 0 });
    setErrorMsg(null);
    setInfoMsg(null);

    const batchLayers = nonEmptyLayers.filter((l) => !excludedLayers.has(l.name)).map((l) => l.name);

    try {
      const res = await importFromParsedDxfAsync(
        raw,
        fileName,
        contentHeadRef.current,
        {
          targetLevelId: safeTargetLevelId,
          mode,
          layerToLevelMap: safeLayerToLevelMap,
          excludedLayers: Array.from(excludedLayers),
          overrideUnits,
          originOffset: { x: Number(offsetX) || 0, y: Number(offsetY) || 0 },
          expandBlocks: blockMode !== 'fast',
          maxExpandedChildren: blockMode === 'partial' ? PARTIAL_BLOCK_CAP : undefined,
        },
        allLevels,
        {
          onProgress: (p) => setImportProgress(p),
          onStage: (info) => setStageInfo(info),
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;

      onCompleteImport(res, autoDetectZones, extraLevels);

      if (stagedMode) {
        const nextImported = new Set(alreadyImportedLayers);
        for (const name of batchLayers) nextImported.add(name);
        setAlreadyImportedLayers(nextImported);
        setExcludedLayers((prev) => {
          const next = new Set(prev);
          for (const name of batchLayers) next.add(name);
          return next;
        });
        // Les niveaux créés ont été intégrés au projet par onCompleteImport.
        setExtraLevels([]);
        const nextStage = stageCount + 1;
        setStageCount(nextStage);
        setInfoMsg(
          lang === 'fr'
            ? `Palier ${nextStage} importé (${res.geometries.length.toLocaleString('fr-FR')} entités, ${batchLayers.length} calque(s)). Cochez d’autres calques pour le palier suivant ou fermez l’assistant.`
            : `Stage ${nextStage} imported (${res.geometries.length} entities, ${batchLayers.length} layer(s)). Select more layers for the next stage or close.`,
        );
      } else {
        onClose();
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setInfoMsg(
          lang === 'fr'
            ? 'Import interrompu. Essayez le mode rapide (sans dépliage des blocs) ou importez moins de calques par palier.'
            : 'Import cancelled. Try fast mode or import fewer layers per stage.',
        );
      } else {
        setErrorMsg(`Erreur d'import DXF : ${(err as Error).message}`);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setImportProgress(null);
      setStageInfo(null);
    }
  };

  const progressPct = Math.round(((scanProgress ?? importProgress) ?? 0) * 100);
  const stageLabel = (() => {
    if (scanProgress !== null) {
      return lang === 'fr' ? `Analyse DXF… ${progressPct} %` : `Analyzing DXF… ${progressPct}%`;
    }
    if (!stageInfo) {
      return lang === 'fr' ? `Import en cours… ${progressPct} %` : `Importing… ${progressPct}%`;
    }
    const countPart = stageInfo.total && stageInfo.total > 0
      ? ` · ${(stageInfo.done ?? 0).toLocaleString('fr-FR')} / ${stageInfo.total.toLocaleString('fr-FR')} ent.`
      : '';
    if (stageInfo.stage === 'expand') {
      return lang === 'fr'
        ? `1/3 Dépliage des blocs… ${progressPct} %${countPart}`
        : `1/3 Expanding blocks… ${progressPct}%${countPart}`;
    }
    if (stageInfo.stage === 'convert') {
      return lang === 'fr'
        ? `2/3 Conversion des géométries… ${progressPct} %${countPart}`
        : `2/3 Converting geometries… ${progressPct}%${countPart}`;
    }
    return lang === 'fr' ? `3/3 Finalisation… ${progressPct} %` : `3/3 Finalizing… ${progressPct}%`;
  })();

  const insertCount = inspection?.entityCounts['INSERT'] ?? 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[90vh] rounded-2xl border studio-border studio-surface shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b studio-border flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <FileUp className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Assistant d’import DXF / JSON Multi-Niveaux' : 'Multi-Level DXF / JSON Import Wizard'}
              </h2>
              <p className="text-[11px] studio-ink-muted">
                {lang === 'fr' ? 'Import par paliers, nettoyage des calques, unités réelles & affectation par étage.' : 'Staged import, layer cleanup, true units & floor assignment.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-500/10 studio-ink-muted disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
              {infoMsg}
            </div>
          )}

          {isBusy && (
            <div className="p-3 rounded-xl border border-sky-500/30 bg-sky-500/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium studio-ink">{stageLabel}</span>
                <button
                  type="button"
                  onClick={cancelActiveJob}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-red-500/40 text-[10px] font-semibold text-red-600 dark:text-red-300 hover:bg-red-500/10 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  {lang === 'fr' ? 'Interrompre' : 'Cancel'}
                </button>
              </div>
              <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
                <div className="h-full bg-sky-500 transition-all duration-150" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          )}

          {/* File drop zone */}
          <label className={`block border-2 border-dashed studio-border-strong rounded-xl p-4 text-center transition-colors ${isBusy ? 'opacity-60 pointer-events-none' : 'hover:border-sky-500/60 hover:bg-sky-500/5 cursor-pointer'}`}>
            <input type="file" accept=".dxf,.json" onChange={handleFilePick} disabled={isBusy} className="sr-only" />
            <FileUp className="w-5 h-5 mx-auto text-sky-500 mb-1.5" />
            <div className="text-xs font-semibold studio-ink">
              {fileName ? `Fichier chargé : ${fileName}` : (lang === 'fr' ? 'Cliquez pour sélectionner un fichier .DXF ASCII ou .JSON v2' : 'Click to choose an ASCII .DXF or v2 .JSON file')}
            </div>
            <div className="text-[10px] studio-ink-muted mt-0.5">
              {lang === 'fr' ? 'Analysé une seule fois localement — prêt pour un import par paliers.' : 'Parsed once locally — ready for staged import.'}
            </div>
          </label>

          {inspection && (
            <>
              {/* Quick stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  { label: lang === 'fr' ? 'Unité détectée' : 'Units', val: inspection.detectedUnits },
                  { label: lang === 'fr' ? 'Calques' : 'Layers', val: inspection.layers.length },
                  { label: lang === 'fr' ? 'Contours fermés' : 'Closed', val: inspection.closedContourCount },
                  { label: lang === 'fr' ? 'Blocs INSERT' : 'INSERT blocks', val: insertCount },
                ].map((c) => (
                  <div key={c.label} className="p-3 rounded-xl border studio-border studio-surface-alt">
                    <div className="text-[10px] studio-ink-muted">{c.label}</div>
                    <div className="font-mono text-base font-bold studio-ink mt-0.5 tabular-nums">{c.val}</div>
                  </div>
                ))}
              </div>

              {inspection.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-1">
                  {inspection.warnings.map((w, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Units, Mode, Blocks & Origin Offset */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-4 rounded-xl border studio-border studio-surface-alt">
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Unité appliquée' : 'Applied units'}
                  </label>
                  <select value={overrideUnits} onChange={(e) => setOverrideUnits(e.target.value as DrawingUnits)} className="studio-input w-full px-2.5 py-1.5">
                    {UNIT_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Affectation multi-niveaux' : 'Floor mapping mode'}
                  </label>
                  <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} className="studio-input w-full px-2.5 py-1.5">
                    <option value="SINGLE_LEVEL">{lang === 'fr' ? 'Un seul étage cible' : 'Single target floor'}</option>
                    <option value="SPLIT_BY_LAYER_MAP">{lang === 'fr' ? 'Répartir par calque' : 'Split by layer'}</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Blocs INSERT' : 'INSERT blocks'}
                  </label>
                  <select value={blockMode} onChange={(e) => setBlockMode(e.target.value as BlockExpandMode)} className="studio-input w-full px-2.5 py-1.5">
                    <option value="fast">{lang === 'fr' ? 'Rapide (repères seuls)' : 'Fast (markers only)'}</option>
                    <option value="partial">{lang === 'fr' ? 'Partiel (25 000 max)' : 'Partial (25k cap)'}</option>
                    <option value="full">{lang === 'fr' ? 'Complet (150 000 max)' : 'Full (150k cap)'}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Offset X (m)</label>
                    <input type="number" value={offsetX} onChange={(e) => setOffsetX(Number(e.target.value))} className="studio-input w-full px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Offset Y (m)</label>
                    <input type="number" value={offsetY} onChange={(e) => setOffsetY(Number(e.target.value))} className="studio-input w-full px-2 py-1.5 font-mono" />
                  </div>
                </div>
              </div>

              {insertCount > AUTO_FAST_INSERT_THRESHOLD && blockMode === 'fast' && (
                <div className="p-2.5 rounded-lg bg-sky-500/10 border border-sky-500/30 text-[11px] text-sky-700 dark:text-sky-300">
                  {lang === 'fr'
                    ? `Mode rapide et import par paliers activés automatiquement (${insertCount.toLocaleString('fr-FR')} blocs INSERT détectés) pour éviter tout blocage. Les repères d’ouvertures restent conservés.`
                    : `Fast mode and staged import auto-enabled (${insertCount} INSERT blocks detected) to prevent freezes. Opening markers are preserved.`}
                </div>
              )}

              {/* Floor selector or Quick Create Floor */}
              <div className="p-4 rounded-xl border studio-border studio-surface-alt space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
                    <Building2 className="w-3.5 h-3.5 text-sky-500" />
                    <span>{lang === 'fr' ? 'Étage cible (ou créer un nouveau niveau)' : 'Target level (or create one)'}</span>
                  </div>
                  {mode === 'SINGLE_LEVEL' && (
                    <select value={targetLevelId} onChange={(e) => setTargetLevelId(e.target.value)} className="studio-input px-2.5 py-1 font-mono">
                      {allLevels.map((lv) => <option key={lv.id} value={lv.id}>{lv.code} — {lv.name}</option>)}
                    </select>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input value={newLevelCode} onChange={(e) => setNewLevelCode(e.target.value)} placeholder="Code (ex. L2)" className="studio-input w-28 px-2.5 py-1 font-mono" />
                  <input value={newLevelName} onChange={(e) => setNewLevelName(e.target.value)} placeholder="Nom (ex. Mezzanine)" className="studio-input flex-1 px-2.5 py-1" />
                  <button type="button" onClick={addQuickLevel} className="px-3 py-1 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700 cursor-pointer">
                    + {lang === 'fr' ? 'Niveau' : 'Level'}
                  </button>
                </div>
              </div>

              {/* Layer Cleanup & Staged Selection */}
              <div className="space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
                    <Layers className="w-3.5 h-3.5 text-sky-500" />
                    <span>
                      {lang === 'fr'
                        ? `Calques à importer (${selectedLayerCount} / ${nonEmptyLayers.length})`
                        : `Layers to import (${selectedLayerCount} / ${nonEmptyLayers.length})`}
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink-2 cursor-pointer">
                    <input type="checkbox" checked={autoDetectZones} onChange={(e) => setAutoDetectZones(e.target.checked)} className="rounded accent-sky-600" />
                    {lang === 'fr' ? 'Convertir les contours fermés en zones' : 'Auto-convert closed contours into zones'}
                  </label>
                </div>

                {/* Search + Quick presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 studio-ink-muted pointer-events-none" />
                    <input
                      value={layerSearch}
                      onChange={(e) => setLayerSearch(e.target.value)}
                      placeholder={lang === 'fr' ? 'Filtrer les calques…' : 'Filter layers…'}
                      className="studio-input w-full pl-7 pr-2 py-1 text-[11px]"
                    />
                  </div>
                  <button type="button" onClick={() => applyLayerPreset('all')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
                    {lang === 'fr' ? 'Tout cocher' : 'All'}
                  </button>
                  <button type="button" onClick={() => applyLayerPreset('none')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
                    {lang === 'fr' ? 'Tout décocher' : 'None'}
                  </button>
                  <button type="button" onClick={() => applyLayerPreset('closed')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
                    {lang === 'fr' ? 'Contours fermés' : 'Closed only'}
                  </button>
                  <button type="button" onClick={() => applyLayerPreset('light')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
                    {lang === 'fr' ? 'Sans calques lourds' : 'Skip heavy'}
                  </button>
                </div>

                <div className="max-h-56 overflow-y-auto rounded-xl border studio-border divide-y studio-border">
                  {visibleLayers.map((lyr) => {
                    const included = !excludedLayers.has(lyr.name);
                    const doneBefore = alreadyImportedLayers.has(lyr.name);
                    return (
                      <div key={lyr.name} className="px-3 py-2 flex items-center justify-between gap-3 text-xs studio-surface">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input type="checkbox" checked={included} onChange={() => toggleLayer(lyr.name)} className="accent-sky-600" />
                          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: lyr.colorHex }} />
                          <span className={`font-mono truncate ${!included ? 'line-through studio-ink-muted' : 'studio-ink'}`}>{lyr.name}</span>
                          {doneBefore && (
                            <span className="text-[9px] font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400 shrink-0">
                              {lang === 'fr' ? 'importé' : 'done'}
                            </span>
                          )}
                        </label>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono text-[10px] studio-ink-muted tabular-nums">{lyr.count} ent. · {lyr.closedCount} ferm.</span>
                          {mode === 'SPLIT_BY_LAYER_MAP' && included && (
                            <select
                              value={layerToLevelMap[lyr.name] ?? targetLevelId}
                              onChange={(e) => setLayerToLevelMap((m) => ({ ...m, [lyr.name]: e.target.value }))}
                              className="studio-input px-2 py-0.5 text-[10px] font-mono"
                            >
                              {allLevels.map((lv) => <option key={lv.id} value={lv.id}>{lv.code}</option>)}
                            </select>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {visibleLayers.length === 0 && (
                    <div className="px-3 py-4 text-center text-[11px] studio-ink-muted">
                      {lang === 'fr' ? 'Aucun calque ne correspond au filtre.' : 'No layer matches filter.'}
                    </div>
                  )}
                </div>
                {inspection.layers.some((l) => l.count === 0) && (
                  <p className="text-[10px] studio-ink-muted">
                    {lang === 'fr' ? `+ ${inspection.layers.filter((l) => l.count === 0).length} calque(s) sans entité masqué(s)` : `+ ${inspection.layers.filter((l) => l.count === 0).length} empty layer(s) hidden`}
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t studio-border flex items-center justify-between gap-3 flex-wrap studio-surface-alt">
          <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink-2 cursor-pointer">
            <input type="checkbox" checked={stagedMode} onChange={(e) => setStagedMode(e.target.checked)} className="rounded accent-sky-600" />
            {lang === 'fr'
              ? 'Import par paliers (rester ouvert après import)'
              : 'Staged import (keep open after import)'}
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border studio-border text-xs font-medium studio-ink-2 hover:bg-slate-500/10 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              {stageCount > 0 ? (lang === 'fr' ? 'Terminer' : 'Done') : (lang === 'fr' ? 'Annuler' : 'Cancel')}
            </button>
            <button
              type="button"
              disabled={!hasParsedFile || isBusy || selectedLayerCount === 0}
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {importProgress !== null
                ? (lang === 'fr' ? `Import… ${progressPct} %` : `Importing… ${progressPct}%`)
                : stagedMode
                  ? (lang === 'fr' ? `Importer ce palier (${selectedLayerCount})` : `Import stage (${selectedLayerCount})`)
                  : (lang === 'fr' ? 'Importer dans le projet' : 'Import into project')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
