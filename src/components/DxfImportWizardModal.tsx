import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Building2, Check, CheckCircle2, FileUp, Layers, Loader2, Play, Search, Square, X } from 'lucide-react';
import {
  extractDxfClosedColorSummary,
  importFromParsedDxfAsync,
  parseDxfRawAsync,
  summarizeDxfInspection,
  type DxfImportResult,
  type DxfImportStageInfo,
  type DxfInspectionSummary,
  type RawDxfParseResult,
} from '../engines/dxfParser';
import {
  detectImportBudget,
  estimateStagePauseMs,
  planDxfImportStages,
  type DxfAutoBudget,
  type DxfImportStagePlan,
} from '../engines/dxfBatchPlanner';
import { hashString } from '../engines/geometryEngine';
import type { AppLanguage, Category, DrawingUnits, Level } from '../schema/types';

interface DxfImportWizardModalProps {
  open: boolean;
  onClose: () => void;
  levels: Level[];
  categories?: Category[];
  activeLevelId: string;
  lang: AppLanguage;
  onCompleteImport: (
    result: DxfImportResult,
    autoDetectZones: boolean,
    newLevelsCreated: Level[],
    options?: {
      isBatchIntermediate?: boolean;
      isBatchFinal?: boolean;
      batchTotalEntities?: number;
      batchStageCount?: number;
      batchWarnings?: string[];
      colorCategoryMap?: Record<string, string>;
    },
  ) => void;
  onImportProjectJson: (jsonText: string) => void;
  /**
   * Fichier DXF déjà chargé en amont — import local direct ou DXF fraîchement
   * converti depuis un DWG via le Bridge V01 (Import Drawing). Le nonce
   * garantit qu'un même pré-remplissage n'est appliqué qu'une seule fois.
   */
  prefilledFile?: { fileName: string; content: string; nonce: number } | null;
}

type BlockExpandMode = 'fast' | 'partial' | 'full';
type StageRunStatus = 'pending' | 'running' | 'done' | 'error';

const UNIT_OPTIONS: DrawingUnits[] = ['Meters', 'Millimeters', 'Centimeters', 'Feet', 'Inches', 'Unitless'];
const HEAVY_LAYER_THRESHOLD = 2_000;
const PARTIAL_BLOCK_CAP = 25_000;

/**
 * Journal de reprise d'import par paliers (M2) : les calques déjà importés
 * pour un fichier donné (même signature fichier + même projet (niveaux) +
 * même niveau cible) sont persistés en localStorage (TTL 7 j). Sans cela,
 * fermer l'assistant ou recharger la page perdait la mémoire de reprise et
 * réimportait tout (temps + textes CAD dupliqués — l'App déduplique déjà
 * géométries/zones/calques par ids déterministes).
 */
const DXF_JOURNAL_PREFIX = 'kjl-dxf-journal-v1:';
const DXF_JOURNAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function dxfJournalKey(fileName: string, contentHead: string, levels: Level[], targetLevelId: string): string {
  const signature = `${fileName}|${contentHead}|${targetLevelId}|${levels.map((l) => `${l.id}:${l.code}`).join(',')}`;
  return `${DXF_JOURNAL_PREFIX}${hashString(signature).slice(0, 12)}`;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new Error('Import interrompu.')); return; }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(new Error('Import interrompu.'));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

export function DxfImportWizardModal({
  open, onClose, levels, categories = [], activeLevelId, lang, onCompleteImport, onImportProjectJson, prefilledFile,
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
  const [autoPlanMode, setAutoPlanMode] = useState(true);
  const [stagedMode, setStagedMode] = useState(false);
  const [stageCount, setStageCount] = useState(0);
  const [autoDetectZones, setAutoDetectZones] = useState(true);
  const [useManualColorMap, setUseManualColorMap] = useState(false);
  const [colorCategoryMap, setColorCategoryMap] = useState<Record<string, string>>({});
  const [extraLevels, setExtraLevels] = useState<Level[]>([]);
  const [newLevelCode, setNewLevelCode] = useState('');
  const [newLevelName, setNewLevelName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const [autoBudget, setAutoBudget] = useState<DxfAutoBudget | null>(null);
  const [stageStatuses, setStageStatuses] = useState<Record<number, StageRunStatus>>({});
  const [activeBatchStages, setActiveBatchStages] = useState<DxfImportStagePlan[] | null>(null);
  const [batchCursor, setBatchCursor] = useState<{ current: number; total: number } | null>(null);

  const allLevels = useMemo(() => [...levels, ...extraLevels].sort((a, b) => a.order - b.order), [levels, extraLevels]);

  const parsedRawRef = useRef<RawDxfParseResult | null>(null);
  const contentHeadRef = useRef<string>('');
  const journalKeyRef = useRef<string>('');
  const abortRef = useRef<AbortController | null>(null);

  const [inspection, setInspection] = useState<DxfInspectionSummary | null>(null);
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [importProgress, setImportProgress] = useState<number | null>(null);
  const [stageInfo, setStageInfo] = useState<DxfImportStageInfo | null>(null);

  const isBusy = scanProgress !== null || importProgress !== null;



  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  // Persiste les calques déjà importés (reprise après fermeture/reload).
  useEffect(() => {
    const key = journalKeyRef.current;
    if (!key || alreadyImportedLayers.size === 0) return;
    try {
      localStorage.setItem(key, JSON.stringify({ layers: [...alreadyImportedLayers], ts: Date.now() }));
    } catch {
      // stockage indisponible : la reprise reste en mémoire de session
    }
  }, [alreadyImportedLayers]);

  useEffect(() => {
    if (!open) return;
    setExtraLevels([]);
    setErrorMsg(null);
    setInfoMsg(null);
    setStageStatuses({});
    setActiveBatchStages(null);
    setBatchCursor(null);
    setTargetLevelId(
      levels.some((l) => l.id === activeLevelId) ? activeLevelId : levels[0]?.id ?? activeLevelId,
    );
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
    setUseManualColorMap(false);
    setColorCategoryMap({});
    setLayerSearch('');
    setStageCount(0);
    setStageStatuses({});
    setActiveBatchStages(null);
    setBatchCursor(null);
    setAutoBudget(null);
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

      const nonEmpty = info.layers.filter((l) => l.count > 0);
      const totalEnt = nonEmpty.reduce((s, l) => s + l.count, 0);
      const insertCount = info.entityCounts['INSERT'] ?? 0;
      const detected = detectImportBudget({
        totalEntities: totalEnt,
        insertCount,
        layerCount: nonEmpty.length,
        totalVertices: nonEmpty.reduce((s, l) => s + (l.vertexCount ?? 0), 0),
      });
      setAutoBudget(detected);
      setBlockMode(detected.blockMode);
      setAutoPlanMode(true);
      setStagedMode(false);

      const suggestedMap: Record<string, string> = {};
      for (const l of info.layers) {
        if (l.suggestedLevelHint) {
          const match = levelsPool.find((lv) => lv.code.toUpperCase() === l.suggestedLevelHint?.toUpperCase());
          if (match) suggestedMap[l.name] = match.id;
        }
      }
      setLayerToLevelMap(suggestedMap);

      // Reprise d'import par paliers : si ce fichier a déjà été partiellement
      // importé dans ce projet/niveau (journal localStorage < 7 j), on
      // restaure les calques « déjà importés » pour ne pas les réimporter.
      const effectiveTargetId = levelsPool.some((l) => l.id === activeLevelId)
        ? activeLevelId
        : levelsPool[0]?.id ?? activeLevelId;
      const jKey = dxfJournalKey(name, contentHeadRef.current, levelsPool, effectiveTargetId);
      journalKeyRef.current = jKey;
      try {
        const saved = localStorage.getItem(jKey);
        if (saved) {
          const parsed = JSON.parse(saved) as { layers?: string[]; ts?: number };
          if (
            parsed.ts &&
            Date.now() - parsed.ts < DXF_JOURNAL_TTL_MS &&
            Array.isArray(parsed.layers) &&
            parsed.layers.length > 0
          ) {
            const validNames = new Set(info.layers.map((l) => l.name));
            const restored = parsed.layers.filter((n) => validNames.has(n));
            if (restored.length > 0) {
              setAlreadyImportedLayers(new Set(restored));
              setInfoMsg(
                lang === 'fr'
                  ? `Reprise détectée : ${restored.length} calque(s) déjà importé(s) pour ce fichier — marqués « importé » et exclus du plan automatique. Cliquez sur « Tout réimporter » pour relancer le plan complet.`
                  : `Resume detected: ${restored.length} layer(s) already imported for this file — marked as done and excluded from the automatic plan. Click "Re-import all" to run the full plan again.`,
              );
            }
          }
        }
      } catch {
        // stockage indisponible : pas de reprise persistée
      }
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
  }, [cancelActiveJob, lang, activeLevelId]);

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

  const activeLayersForPlan = useMemo(
    () => nonEmptyLayers.filter((l) => !excludedLayers.has(l.name) && !alreadyImportedLayers.has(l.name)),
    [nonEmptyLayers, excludedLayers, alreadyImportedLayers],
  );

  const selectedLayerCount = useMemo(
    () => nonEmptyLayers.filter((l) => !excludedLayers.has(l.name)).length,
    [nonEmptyLayers, excludedLayers],
  );

  const plannedStages: DxfImportStagePlan[] = useMemo(() => {
    if (!autoBudget || activeLayersForPlan.length === 0) return [];
    return planDxfImportStages(activeLayersForPlan, autoBudget);
  }, [autoBudget, activeLayersForPlan]);

  const closedColors = useMemo(() => {
    const raw = parsedRawRef.current;
    if (!hasParsedFile || !raw) return [];
    return extractDxfClosedColorSummary(raw, excludedLayers);
  }, [hasParsedFile, fileName, excludedLayers]);

  const activeColorMap = useMemo(() => {
    if (!useManualColorMap) return undefined;
    const filtered: Record<string, string> = {};
    for (const [hex, catId] of Object.entries(colorCategoryMap)) {
      if (catId) filtered[hex] = catId;
    }
    return Object.keys(filtered).length > 0 ? filtered : undefined;
  }, [useManualColorMap, colorCategoryMap]);

  const assignedColorCount = useMemo(
    () => Object.values(colorCategoryMap).filter(Boolean).length,
    [colorCategoryMap],
  );

  const resetResumeJournal = useCallback(() => {
    setStageStatuses({});
    setActiveBatchStages(null);
    setAlreadyImportedLayers(new Set());
    setExcludedLayers(new Set());
    setInfoMsg(null);
    const key = journalKeyRef.current;
    if (key) {
      try {
        localStorage.removeItem(key);
      } catch {
        // stockage indisponible
      }
    }
  }, []);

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
    setStageStatuses({});
    setActiveBatchStages(null);
    const becomesIncluded = excludedLayers.has(name);
    setExcludedLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    // Réinclure explicitement un calque marqué « importé » = volonté de le
    // réimporter : retirer le marquage, sinon le plan automatique l'exclut
    // toujours (availableLayers soustrait alreadyImportedLayers).
    if (becomesIncluded) {
      setAlreadyImportedLayers((prev) => {
        if (!prev.has(name)) return prev;
        const next = new Set(prev);
        next.delete(name);
        return next;
      });
    }
  };

  const applyLayerPreset = (preset: 'all' | 'none' | 'closed' | 'light') => {
    setStageStatuses({});
    setActiveBatchStages(null);
    if (preset === 'all') {
      resetResumeJournal();
      return;
    }
    const next = new Set<string>();
    for (const l of nonEmptyLayers) {
      if (preset === 'none') next.add(l.name);
      else if (preset === 'closed' && l.closedCount === 0) next.add(l.name);
      else if (preset === 'light' && l.count > HEAVY_LAYER_THRESHOLD) next.add(l.name);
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

  const buildSafeTargets = () => {
    const validLevelIds = new Set(allLevels.map((l) => l.id));
    const safeTargetLevelId = validLevelIds.has(targetLevelId)
      ? targetLevelId
      : validLevelIds.has(activeLevelId)
        ? activeLevelId
        : allLevels[0]?.id ?? targetLevelId;
    const safeLayerToLevelMap = Object.fromEntries(
      Object.entries(layerToLevelMap).filter(([, levelId]) => validLevelIds.has(levelId)),
    );
    return { safeTargetLevelId, safeLayerToLevelMap };
  };

  const runAutomaticBatch = async () => {
    const raw = parsedRawRef.current;
    if (!raw || !fileName || isBusy || plannedStages.length === 0) return;

    const { safeTargetLevelId, safeLayerToLevelMap } = buildSafeTargets();
    const stages = plannedStages;
    const allLayerNames = nonEmptyLayers.map((l) => l.name);
    const controller = new AbortController();
    abortRef.current = controller;

    const initStatuses: Record<number, StageRunStatus> = {};
    for (const s of stages) initStatuses[s.index] = 'pending';
    setActiveBatchStages(stages);
    setStageStatuses(initStatuses);
    setImportProgress(0);
    setErrorMsg(null);
    setInfoMsg(null);

    let totalImportedEntities = 0;
    let completedStages = 0;
    const batchWarnings: string[] = [];
    let pendingLevels = extraLevels;
    const importedNow = new Set(alreadyImportedLayers);
    const nextExcluded = new Set(excludedLayers);

    try {
      for (let idx = 0; idx < stages.length; idx++) {
        const stage = stages[idx];
        const isLast = idx === stages.length - 1;
        setBatchCursor({ current: idx + 1, total: stages.length });
        setStageStatuses((prev) => ({ ...prev, [stage.index]: 'running' }));
        setStageInfo({ stage: blockMode === 'fast' ? 'convert' : 'expand', progress: 0 });

        const stageLayerSet = new Set(stage.layers);
        const stageExcluded = allLayerNames.filter((name) => !stageLayerSet.has(name));

        const res = await importFromParsedDxfAsync(
          raw,
          fileName,
          contentHeadRef.current,
          {
            targetLevelId: safeTargetLevelId,
            mode,
            layerToLevelMap: safeLayerToLevelMap,
            excludedLayers: stageExcluded,
            overrideUnits,
            originOffset: { x: Number(offsetX) || 0, y: Number(offsetY) || 0 },
            expandBlocks: blockMode !== 'fast',
            maxExpandedChildren: blockMode === 'partial' ? PARTIAL_BLOCK_CAP : undefined,
          },
          allLevels,
          {
            onProgress: (p) => setImportProgress((idx + p) / stages.length),
            onStage: (info) => setStageInfo(info),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) break;

        totalImportedEntities += res.geometries.length;
        completedStages++;
        for (const w of res.warnings) {
          if (!batchWarnings.includes(w)) batchWarnings.push(w);
        }

        onCompleteImport(res, autoDetectZones, pendingLevels, {
          isBatchIntermediate: !isLast,
          isBatchFinal: isLast,
          batchTotalEntities: totalImportedEntities,
          batchStageCount: completedStages,
          batchWarnings: [...batchWarnings],
          colorCategoryMap: activeColorMap,
        });
        pendingLevels = [];
        setExtraLevels([]);

        for (const name of stage.layers) {
          importedNow.add(name);
          nextExcluded.add(name);
        }
        setAlreadyImportedLayers(new Set(importedNow));
        setExcludedLayers(new Set(nextExcluded));
        setStageStatuses((prev) => ({ ...prev, [stage.index]: 'done' }));
        setStageCount((c) => c + 1);

        if (!isLast && autoBudget) {
          await sleep(estimateStagePauseMs(stage.entityCount, autoBudget), controller.signal);
        }
      }

      if (!controller.signal.aborted) {
        setActiveBatchStages(null);
        onClose();
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setActiveBatchStages(null);
        setInfoMsg(
          lang === 'fr'
            ? `Import interrompu après ${completedStages} / ${stages.length} palier(s) (${totalImportedEntities.toLocaleString('fr-FR')} entités conservées). Les calques déjà importés ne seront pas dupliqués si vous relancez.`
            : `Import cancelled after ${completedStages} / ${stages.length} stage(s) (${totalImportedEntities} entities kept). Already imported layers will not be duplicated if you resume.`,
        );
      } else {
        const failedStage = stages[completedStages];
        if (failedStage) setStageStatuses((prev) => ({ ...prev, [failedStage.index]: 'error' }));
        setErrorMsg(
          lang === 'fr'
            ? `Échec au palier ${completedStages + 1} / ${stages.length} (${(err as Error).message}). Les ${completedStages} palier(s) précédents restent importés.`
            : `Failed on stage ${completedStages + 1} / ${stages.length} (${(err as Error).message}). Previous ${completedStages} stage(s) remain imported.`,
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setImportProgress(null);
      setStageInfo(null);
      setBatchCursor(null);
    }
  };

  const handleConfirmManual = async () => {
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

    const { safeTargetLevelId, safeLayerToLevelMap } = buildSafeTargets();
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

      onCompleteImport(res, autoDetectZones, extraLevels, activeColorMap ? { colorCategoryMap: activeColorMap } : undefined);

      if (stagedMode) {
        const nextImported = new Set(alreadyImportedLayers);
        for (const name of batchLayers) nextImported.add(name);
        setAlreadyImportedLayers(nextImported);
        setExcludedLayers((prev) => {
          const next = new Set(prev);
          for (const name of batchLayers) next.add(name);
          return next;
        });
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
            ? 'Import interrompu. Essayez le mode automatique par paliers.'
            : 'Import cancelled. Try automatic staged import.',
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
    const batchPrefix = batchCursor
      ? (lang === 'fr' ? `Palier ${batchCursor.current}/${batchCursor.total} · ` : `Stage ${batchCursor.current}/${batchCursor.total} · `)
      : '';
    if (!stageInfo) {
      return `${batchPrefix}${lang === 'fr' ? `Import… ${progressPct} %` : `Importing… ${progressPct}%`}`;
    }
    const countPart = stageInfo.total && stageInfo.total > 0
      ? ` · ${(stageInfo.done ?? 0).toLocaleString('fr-FR')} / ${stageInfo.total.toLocaleString('fr-FR')} ent.`
      : '';
    if (stageInfo.stage === 'expand') {
      return `${batchPrefix}${lang === 'fr' ? `Dépliage blocs… ${progressPct} %${countPart}` : `Expanding blocks… ${progressPct}%${countPart}`}`;
    }
    if (stageInfo.stage === 'convert') {
      return `${batchPrefix}${lang === 'fr' ? `Conversion… ${progressPct} %${countPart}` : `Converting… ${progressPct}%${countPart}`}`;
    }
    return `${batchPrefix}${lang === 'fr' ? `Finalisation… ${progressPct} %` : `Finalizing… ${progressPct}%`}`;
  })();

  const insertCount = inspection?.entityCounts['INSERT'] ?? 0;
  const tierLabel = autoBudget?.tier === 'safe'
    ? (lang === 'fr' ? 'Prudent' : 'Safe')
    : autoBudget?.tier === 'performance'
      ? (lang === 'fr' ? 'Performance' : 'Performance')
      : (lang === 'fr' ? 'Équilibré' : 'Balanced');

  const canRunAuto = hasParsedFile && !isBusy && plannedStages.length > 0 && autoPlanMode;
  const canRunManual = hasParsedFile && !isBusy && selectedLayerCount > 0 && !autoPlanMode;

  return (
    <div className="kjl-backdrop-in fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="kjl-modal-in kjl-bevel-card kjl-bevel w-full max-w-3xl max-h-[90vh] rounded-2xl border studio-border studio-surface shadow-2xl flex flex-col overflow-hidden">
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
                {lang === 'fr' ? 'Détection automatique des limites, découpage par paliers & import séquentiel.' : 'Automatic capacity detection, stage splitting & sequential import.'}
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
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-3 flex-wrap">
              <span>{infoMsg}</span>
              {alreadyImportedLayers.size > 0 && !isBusy && (
                <button
                  type="button"
                  onClick={resetResumeJournal}
                  className="shrink-0 px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-[11px] font-semibold text-emerald-800 dark:text-emerald-200 cursor-pointer"
                >
                  {lang === 'fr' ? 'Tout réimporter' : 'Re-import all'}
                </button>
              )}
            </div>
          )}

          {isBusy && (
            <div className="p-3 rounded-xl border border-sky-500/30 bg-sky-500/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium studio-ink">
                  <Loader2 className="w-3 h-3 animate-spin text-sky-500" />
                  {stageLabel}
                </span>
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
              {lang === 'fr' ? 'Analysé une seule fois localement — découpage automatique adapté à votre appareil.' : 'Parsed once locally — automatic staging matched to your device.'}
            </div>
          </label>

          {inspection && (
            <>
              {/* Quick stats */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  { label: lang === 'fr' ? 'Unité détectée' : 'Units', val: inspection.detectedUnits },
                  { label: lang === 'fr' ? 'Calques' : 'Layers', val: nonEmptyLayers.length },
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
                  {inspection.warnings.map((w, idx) => {
                    const displayWarning =
                      blockMode === 'fast' && /INSERT/i.test(w)
                        ? lang === 'fr'
                          ? `Présence de ${insertCount} blocs INSERT — mode Rapide actif : conservés en repères seuls (aucun dépliage géométrique).`
                          : `${insertCount} INSERT blocks detected — Fast mode active: kept as markers only (no geometry expansion).`
                        : w;
                    return (
                      <div key={idx} className="flex items-start gap-2 text-[11px] text-amber-800 dark:text-amber-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{displayWarning}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Automatic Staging Plan */}
              {autoBudget && (
                <div className="p-4 rounded-xl border border-sky-500/30 bg-sky-500/5 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold studio-ink">
                        {lang === 'fr'
                          ? `Plan d’import automatique (${plannedStages.length} palier${plannedStages.length > 1 ? 's' : ''})`
                          : `Automatic import plan (${plannedStages.length} stage${plannedStages.length > 1 ? 's' : ''})`}
                      </div>
                      <div className="text-[10px] studio-ink-muted font-mono">
                        {lang === 'fr'
                          ? `Profil ${tierLabel} · ~${autoBudget.deviceMemoryGb} Go RAM · ${autoBudget.hardwareConcurrency} cœurs · max ${autoBudget.maxEntitiesPerStage.toLocaleString('fr-FR')} ent. / ${autoBudget.maxLayersPerStage} calques par palier`
                          : `${tierLabel} profile · ~${autoBudget.deviceMemoryGb} GB RAM · ${autoBudget.hardwareConcurrency} cores · max ${autoBudget.maxEntitiesPerStage} ent. / ${autoBudget.maxLayersPerStage} layers per stage`}
                      </div>
                    </div>
                    <div className="inline-flex rounded-lg border studio-border overflow-hidden text-[10px] font-semibold">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setAutoPlanMode(true)}
                        className={`px-2.5 py-1 cursor-pointer ${autoPlanMode ? 'bg-sky-600 text-white' : 'studio-surface studio-ink-2 hover:bg-slate-500/10'}`}
                      >
                        {lang === 'fr' ? 'Auto' : 'Auto'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setAutoPlanMode(false)}
                        className={`px-2.5 py-1 cursor-pointer ${!autoPlanMode ? 'bg-sky-600 text-white' : 'studio-surface studio-ink-2 hover:bg-slate-500/10'}`}
                      >
                        {lang === 'fr' ? 'Manuel' : 'Manual'}
                      </button>
                    </div>
                  </div>

                  {autoPlanMode && plannedStages.length === 0 && alreadyImportedLayers.size > 0 && (
                    <div className="px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 flex items-center justify-between gap-2 flex-wrap text-[11px] text-amber-800 dark:text-amber-200">
                      <span>
                        {lang === 'fr'
                          ? `Tous les calques sélectionnés (${alreadyImportedLayers.size}) sont déjà marqués « importé ».`
                          : `All selected layers (${alreadyImportedLayers.size}) are already marked as imported.`}
                      </span>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={resetResumeJournal}
                        className="px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-700 text-white font-semibold text-[10px] cursor-pointer disabled:opacity-40"
                      >
                        {lang === 'fr' ? 'Réinitialiser et préparer les paliers' : 'Reset & rebuild stages'}
                      </button>
                    </div>
                  )}

                  {autoPlanMode && (activeBatchStages ?? plannedStages).length > 0 && (
                    <div className="max-h-36 overflow-y-auto rounded-lg border studio-border divide-y divide-slate-500/15 studio-surface">
                      {(activeBatchStages ?? plannedStages).map((st) => {
                        const status = stageStatuses[st.index] ?? 'pending';
                        const catLabel = st.isHeavySolo
                          ? (lang === 'fr' ? 'Lourd isolé' : 'Heavy solo')
                          : st.category === 'closed'
                            ? (lang === 'fr' ? 'Zones' : 'Zones')
                            : (lang === 'fr' ? 'Standard' : 'Standard');
                        return (
                          <div key={st.index} className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-2 min-w-0">
                              {status === 'done'
                                ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                : status === 'running'
                                  ? <Loader2 className="w-3.5 h-3.5 text-sky-500 animate-spin shrink-0" />
                                  : status === 'error'
                                    ? <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                                    : <span className="w-3.5 h-3.5 rounded-full border studio-border shrink-0" />}
                              <span className="font-mono font-semibold studio-ink shrink-0">
                                {lang === 'fr' ? `Palier ${st.index}` : `Stage ${st.index}`}
                              </span>
                              <span className="text-[10px] studio-ink-muted truncate">
                                {catLabel} · {st.isHeavySolo ? st.layers[0] : `${st.layers.length} calque(s)`}
                              </span>
                            </div>
                            <span className="font-mono text-[10px] studio-ink-muted tabular-nums shrink-0">
                              {st.entityCount.toLocaleString('fr-FR')} ent.
                              {st.vertexCount > 0 ? ` · ${st.vertexCount.toLocaleString('fr-FR')} somm.` : ''}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Units, Mode, Blocks & Origin Offset */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-4 rounded-xl border studio-border studio-surface-alt">
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Unité appliquée' : 'Applied units'}
                  </label>
                  <select value={overrideUnits} onChange={(e) => setOverrideUnits(e.target.value as DrawingUnits)} disabled={isBusy} className="studio-input w-full px-2.5 py-1.5">
                    {UNIT_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Affectation multi-niveaux' : 'Floor mapping mode'}
                  </label>
                  <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)} disabled={isBusy} className="studio-input w-full px-2.5 py-1.5">
                    <option value="SINGLE_LEVEL">{lang === 'fr' ? 'Un seul étage cible' : 'Single target floor'}</option>
                    <option value="SPLIT_BY_LAYER_MAP">{lang === 'fr' ? 'Répartir par calque' : 'Split by layer'}</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                    {lang === 'fr' ? 'Blocs INSERT' : 'INSERT blocks'}
                  </label>
                  <select value={blockMode} onChange={(e) => setBlockMode(e.target.value as BlockExpandMode)} disabled={isBusy} className="studio-input w-full px-2.5 py-1.5">
                    <option value="fast">{lang === 'fr' ? 'Rapide (repères seuls)' : 'Fast (markers only)'}</option>
                    <option value="partial">{lang === 'fr' ? 'Partiel (25 000 max)' : 'Partial (25k cap)'}</option>
                    <option value="full">{lang === 'fr' ? 'Complet (150 000 max)' : 'Full (150k cap)'}</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Offset X (m)</label>
                    <input type="number" value={offsetX} onChange={(e) => setOffsetX(Number(e.target.value))} disabled={isBusy} className="studio-input w-full px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="text-[10px] font-semibold studio-ink-muted block mb-1">Offset Y (m)</label>
                    <input type="number" value={offsetY} onChange={(e) => setOffsetY(Number(e.target.value))} disabled={isBusy} className="studio-input w-full px-2 py-1.5 font-mono" />
                  </div>
                </div>
              </div>

              {/* Floor selector or Quick Create Floor */}
              <div className="p-4 rounded-xl border studio-border studio-surface-alt space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
                    <Building2 className="w-3.5 h-3.5 text-sky-500" />
                    <span>{lang === 'fr' ? 'Étage cible (ou créer un nouveau niveau)' : 'Target level (or create one)'}</span>
                  </div>
                  {mode === 'SINGLE_LEVEL' && (
                    <select value={targetLevelId} onChange={(e) => setTargetLevelId(e.target.value)} disabled={isBusy} className="studio-input px-2.5 py-1 font-mono">
                      {allLevels.map((lv) => <option key={lv.id} value={lv.id}>{lv.code} — {lv.name}</option>)}
                    </select>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input value={newLevelCode} onChange={(e) => setNewLevelCode(e.target.value)} disabled={isBusy} placeholder="Code (ex. L2)" className="studio-input w-28 px-2.5 py-1 font-mono" />
                  <input value={newLevelName} onChange={(e) => setNewLevelName(e.target.value)} disabled={isBusy} placeholder="Nom (ex. Mezzanine)" className="studio-input flex-1 px-2.5 py-1" />
                  <button type="button" onClick={addQuickLevel} disabled={isBusy} className="px-3 py-1 rounded-lg bg-sky-600 text-white text-xs font-medium hover:bg-sky-700 disabled:opacity-40 cursor-pointer">
                    + {lang === 'fr' ? 'Niveau' : 'Level'}
                  </button>
                </div>
              </div>

              {/* Layer Cleanup & Selection */}
              <div className="space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
                    <Layers className="w-3.5 h-3.5 text-sky-500" />
                    <span>
                      {lang === 'fr'
                        ? `Calques inclus (${selectedLayerCount} / ${nonEmptyLayers.length})`
                        : `Included layers (${selectedLayerCount} / ${nonEmptyLayers.length})`}
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink-2 cursor-pointer">
                    <input type="checkbox" checked={autoDetectZones} onChange={(e) => setAutoDetectZones(e.target.checked)} disabled={isBusy} className="rounded accent-sky-600" />
                    {lang === 'fr' ? 'Convertir les contours fermés en zones' : 'Auto-convert closed contours into zones'}
                  </label>
                </div>

                {/* Manual Color -> Category Mapping (zero auto-guessing) */}
                {autoDetectZones && closedColors.length > 0 && categories.length > 0 && (
                  <div className="rounded-xl border studio-border studio-surface-alt p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <label className="inline-flex items-center gap-2 text-[11px] font-semibold studio-ink cursor-pointer">
                        <input
                          type="checkbox"
                          checked={useManualColorMap}
                          disabled={isBusy}
                          onChange={(e) => setUseManualColorMap(e.target.checked)}
                          className="rounded accent-sky-600"
                        />
                        {lang === 'fr'
                          ? 'Associer manuellement chaque couleur DXF à une catégorie'
                          : 'Manually map each DXF color to a zone category'}
                      </label>
                      <span className="font-mono text-[10px] studio-ink-muted">
                        {useManualColorMap
                          ? (lang === 'fr'
                              ? `${assignedColorCount} / ${closedColors.length} associée(s)`
                              : `${assignedColorCount} / ${closedColors.length} mapped`)
                          : (lang === 'fr'
                              ? `${closedColors.length} couleur(s) détectée(s)`
                              : `${closedColors.length} color(s) found`)}
                      </span>
                    </div>
                    {useManualColorMap && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[10px] studio-ink-muted">
                          <span>
                            {lang === 'fr'
                              ? 'Aucune classification automatique : choisissez librement la catégorie cible pour chaque couleur (les couleurs laissées en « Auto » suivent les règles classiques).'
                              : 'No automatic guessing: assign a target category to each color ("Auto" falls back to standard rules).'}
                          </span>
                          {assignedColorCount > 0 && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setColorCategoryMap({})}
                              className="shrink-0 text-sky-600 dark:text-sky-300 hover:underline cursor-pointer"
                            >
                              {lang === 'fr' ? 'Réinitialiser' : 'Reset'}
                            </button>
                          )}
                        </div>
                        <div className="max-h-44 overflow-y-auto rounded-lg border studio-border divide-y divide-slate-500/15 studio-surface">
                          {closedColors.slice(0, 500).map((entry) => {
                            const selectedCat = colorCategoryMap[entry.colorHex] ?? '';
                            return (
                              <div key={entry.colorHex} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="w-3.5 h-3.5 rounded border border-white/25 shrink-0"
                                    style={{ backgroundColor: entry.colorHex }}
                                  />
                                  <span className="font-mono font-semibold studio-ink shrink-0">{entry.colorHex}</span>
                                  <span className="text-[10px] studio-ink-muted truncate" title={entry.sampleLayer}>
                                    {entry.count}× · {entry.sampleLayer}
                                  </span>
                                </div>
                                <select
                                  value={selectedCat}
                                  disabled={isBusy}
                                  onChange={(e) => {
                                    const nextCat = e.target.value;
                                    setColorCategoryMap((prev) => {
                                      const next = { ...prev };
                                      if (nextCat) next[entry.colorHex] = nextCat;
                                      else delete next[entry.colorHex];
                                      return next;
                                    });
                                  }}
                                  className="studio-input px-2 py-1 text-[10.5px] max-w-[190px]"
                                >
                                  <option value="">{lang === 'fr' ? '— Ignorer / Auto —' : '— Skip / Auto —'}</option>
                                  {categories.map((cat) => (
                                    <option key={cat.id} value={cat.id}>
                                      {cat.code} · {lang === 'fr' ? cat.name : (cat.nameEn ?? cat.name)}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            );
                          })}
                        </div>
                        {closedColors.length > 500 && (
                          <p className="text-[10px] studio-ink-muted">
                            {lang === 'fr'
                              ? `+${closedColors.length - 500} autres couleurs non affichées (500 plus fréquentes listées, triées par effectif).`
                              : `+${closedColors.length - 500} more colors not shown (top 500 by count).`}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Search + Quick presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 studio-ink-muted pointer-events-none" />
                    <input
                      value={layerSearch}
                      onChange={(e) => setLayerSearch(e.target.value)}
                      disabled={isBusy}
                      placeholder={lang === 'fr' ? 'Filtrer les calques…' : 'Filter layers…'}
                      className="studio-input w-full pl-7 pr-2 py-1 text-[11px]"
                    />
                  </div>
                  <button type="button" disabled={isBusy} onClick={() => applyLayerPreset('all')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
                    {lang === 'fr' ? 'Tout cocher' : 'All'}
                  </button>
                  <button type="button" disabled={isBusy} onClick={() => applyLayerPreset('none')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
                    {lang === 'fr' ? 'Tout décocher' : 'None'}
                  </button>
                  <button type="button" disabled={isBusy} onClick={() => applyLayerPreset('closed')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
                    {lang === 'fr' ? 'Contours fermés' : 'Closed only'}
                  </button>
                  <button type="button" disabled={isBusy} onClick={() => applyLayerPreset('light')} className="px-2 py-1 rounded border studio-border text-[10px] studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
                    {lang === 'fr' ? 'Sans calques lourds' : 'Skip heavy'}
                  </button>
                </div>

                <div className="max-h-52 overflow-y-auto rounded-xl border studio-border divide-y studio-border">
                  {visibleLayers.map((lyr) => {
                    const included = !excludedLayers.has(lyr.name);
                    const doneBefore = alreadyImportedLayers.has(lyr.name);
                    return (
                      <div key={lyr.name} className="px-3 py-2 flex items-center justify-between gap-3 text-xs studio-surface">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input type="checkbox" checked={included} disabled={isBusy} onChange={() => toggleLayer(lyr.name)} className="accent-sky-600" />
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
                              disabled={isBusy}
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
          {!autoPlanMode ? (
            <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink-2 cursor-pointer">
              <input type="checkbox" checked={stagedMode} onChange={(e) => setStagedMode(e.target.checked)} disabled={isBusy} className="rounded accent-sky-600" />
              {lang === 'fr'
                ? 'Rester ouvert après import (manuel)'
                : 'Keep open after import (manual)'}
            </label>
          ) : (
            <span className="text-[11px] studio-ink-muted">
              {plannedStages.length > 1
                ? (lang === 'fr' ? `${plannedStages.length} paliers seront importés à la suite automatiquement.` : `${plannedStages.length} stages will run automatically in sequence.`)
                : (lang === 'fr' ? 'Le fichier tient en un seul palier.' : 'File fits in a single stage.')}
            </span>
          )}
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
              disabled={autoPlanMode ? !canRunAuto : !canRunManual}
              onClick={() => void (autoPlanMode ? runAutomaticBatch() : handleConfirmManual())}
              className="kjl-btn kjl-btn-primary kjl-btn-3d inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
            >
              {autoPlanMode && plannedStages.length > 1 ? <Play className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
              {importProgress !== null
                ? (lang === 'fr' ? `Import… ${progressPct} %` : `Importing… ${progressPct}%`)
                : autoPlanMode && plannedStages.length > 1
                  ? (lang === 'fr' ? `Importer automatiquement (${plannedStages.length} paliers)` : `Auto-import (${plannedStages.length} stages)`)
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
