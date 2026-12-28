import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Building2, Check, FileUp, Layers, X } from 'lucide-react';
import { importDxfFileAsync, inspectDxfFileAsync, type DxfImportResult, type DxfInspectionSummary } from '../engines/dxfParser';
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

const UNIT_OPTIONS: DrawingUnits[] = ['Meters', 'Millimeters', 'Centimeters', 'Feet', 'Inches', 'Unitless'];

export function DxfImportWizardModal({
  open, onClose, levels, activeLevelId, lang, onCompleteImport, onImportProjectJson, prefilledFile,
}: DxfImportWizardModalProps) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [rawContent, setRawContent] = useState<string | null>(null);
  const [mode, setMode] = useState<'SINGLE_LEVEL' | 'SPLIT_BY_LAYER_MAP'>('SINGLE_LEVEL');
  const [targetLevelId, setTargetLevelId] = useState<string>(activeLevelId);
  const [overrideUnits, setOverrideUnits] = useState<DrawingUnits>('Meters');
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [excludedLayers, setExcludedLayers] = useState<Set<string>>(new Set());
  const [layerToLevelMap, setLayerToLevelMap] = useState<Record<string, string>>({});
  const [autoDetectZones, setAutoDetectZones] = useState(true);
  const [extraLevels, setExtraLevels] = useState<Level[]>([]);
  const [newLevelCode, setNewLevelCode] = useState('');
  const [newLevelName, setNewLevelName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const allLevels = useMemo(() => [...levels, ...extraLevels].sort((a, b) => a.order - b.order), [levels, extraLevels]);

  // Inspection stockée en state (remplit par loadDxfContent) : l'ancien
  // useMemo re-parsait le fichier une 2e fois en synchrone — sur un DXF de
  // 58 Mo, l'onglet se figeait (« Page ne répondant pas ») dès l'ouverture.
  const [inspection, setInspection] = useState<DxfInspectionSummary | null>(null);
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [importProgress, setImportProgress] = useState<number | null>(null);

  // Resynchronisation à chaque ouverture : l'assistant est monté en permanence
  // par App, donc targetLevelId/extraLevels (useState initiaux) désignaient
  // encore les niveaux de l'ANCIEN projet après création/ouverture d'un projet
  // (ex. nouveau projet L0 'lvl-l0' vs cible figée 'lvl-1' de la démo) — les
  // entités importées partaient sur un niveau inexistant et l'interface
  // paraissait vide. On repart donc des niveaux actuels à chaque ouverture.
  useEffect(() => {
    if (!open) return;
    setExtraLevels([]);
    setTargetLevelId(
      levels.some((l) => l.id === activeLevelId) ? activeLevelId : levels[0]?.id ?? activeLevelId,
    );
    // Volontairement [open] uniquement : les niveaux capturés sont ceux du
    // projet au moment de l'ouverture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const appliedPrefillNonceRef = useRef<number | null>(null);

  const loadDxfContent = useCallback(async (name: string, text: string, levelsPool: Level[]) => {
    setFileName(name);
    setRawContent(text);
    setExcludedLayers(new Set());
    setInspection(null);
    setScanProgress(0);
    try {
      const info = await inspectDxfFileAsync(text, name, (p) => setScanProgress(p));
      setInspection(info);
      if (info.detectedUnits !== 'Unitless') setOverrideUnits(info.detectedUnits);
      const suggestedMap: Record<string, string> = {};
      for (const l of info.layers) {
        if (l.suggestedLevelHint) {
          const match = levelsPool.find((lv) => lv.code.toUpperCase() === l.suggestedLevelHint?.toUpperCase());
          if (match) suggestedMap[l.name] = match.id;
        }
      }
      setLayerToLevelMap(suggestedMap);
    } catch (err) {
      setErrorMsg(`Erreur lecture DXF : ${(err as Error).message}`);
    } finally {
      setScanProgress(null);
    }
  }, []);

  // Pré-remplissage Import Drawing : DXF direct ou DXF converti via le Bridge
  // (document/open + export-dxf). Appliqué une seule fois par nonce, pour ne
  // jamais écraser la sélection manuelle lors d'une réouverture ordinaire.
  useEffect(() => {
    if (!open || !prefilledFile) return;
    if (appliedPrefillNonceRef.current === prefilledFile.nonce) return;
    appliedPrefillNonceRef.current = prefilledFile.nonce;
    setErrorMsg(null);
    void loadDxfContent(prefilledFile.fileName, prefilledFile.content, levels);
  }, [open, prefilledFile, levels, loadDxfContent]);

  if (!open) return null;

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (file.name.toLowerCase().endsWith('.json')) {
      onImportProjectJson(text);
      onClose();
      return;
    }
    void loadDxfContent(file.name, text, allLevels);
  };

  const toggleLayer = (name: string) => {
    setExcludedLayers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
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
    if (!rawContent || !fileName || importProgress !== null) return;
    // Double garde-fou : ne jamais importer vers un niveau absent du projet
    // courant (cible ou mapping de calques hérités d'un ancien projet).
    const validLevelIds = new Set(allLevels.map((l) => l.id));
    const safeTargetLevelId = validLevelIds.has(targetLevelId)
      ? targetLevelId
      : validLevelIds.has(activeLevelId)
        ? activeLevelId
        : allLevels[0]?.id ?? targetLevelId;
    const safeLayerToLevelMap = Object.fromEntries(
      Object.entries(layerToLevelMap).filter(([, levelId]) => validLevelIds.has(levelId)),
    );
    setImportProgress(0);
    setErrorMsg(null);
    try {
      const res = await importDxfFileAsync(
        rawContent,
        fileName,
        {
          targetLevelId: safeTargetLevelId,
          mode,
          layerToLevelMap: safeLayerToLevelMap,
          excludedLayers: Array.from(excludedLayers),
          overrideUnits,
          originOffset: { x: Number(offsetX) || 0, y: Number(offsetY) || 0 },
        },
        allLevels,
        (p) => setImportProgress(p),
      );
      onCompleteImport(res, autoDetectZones, extraLevels);
      // Libère le texte brut du fichier (plusieurs dizaines de Mo) : l'assistant
      // reste monté sous App, sinon la chaîne resterait retenue toute la session.
      setRawContent(null);
      setInspection(null);
      setFileName(null);
      onClose();
    } catch (err) {
      setErrorMsg(`Erreur d'import DXF : ${(err as Error).message}`);
    } finally {
      setImportProgress(null);
    }
  };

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
                {lang === 'fr' ? 'Nettoyage des calques, unités réelles, décalage d’origine & affectation par étage.' : 'Layer cleanup, true units, origin offset & floor assignment.'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-500/10 studio-ink-muted cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
              {errorMsg}
            </div>
          )}

          {(scanProgress !== null || importProgress !== null) && (
            <div className="space-y-1.5">
              <div className="text-[11px] studio-ink-2">
                {scanProgress !== null
                  ? (lang === 'fr' ? `Analyse du DXF… ${Math.round(scanProgress * 100)} %` : `Analyzing DXF… ${Math.round(scanProgress * 100)}%`)
                  : (lang === 'fr' ? `Import en cours… ${Math.round((importProgress ?? 0) * 100)} %` : `Importing… ${Math.round((importProgress ?? 0) * 100)}%`)}
              </div>
              <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
                <div className="h-full bg-sky-500 transition-all duration-150" style={{ width: `${Math.round(((scanProgress ?? importProgress) ?? 0) * 100)}%` }} />
              </div>
            </div>
          )}

          {/* File drop zone */}
          <label className="block border-2 border-dashed studio-border-strong rounded-xl p-5 text-center hover:border-sky-500/60 hover:bg-sky-500/5 transition-colors cursor-pointer">
            <input type="file" accept=".dxf,.json" onChange={handleFilePick} className="sr-only" />
            <FileUp className="w-6 h-6 mx-auto text-sky-500 mb-2" />
            <div className="text-xs font-semibold studio-ink">
              {fileName ? `Fichier chargé : ${fileName}` : (lang === 'fr' ? 'Cliquez pour sélectionner un fichier .DXF ASCII ou .JSON v2' : 'Click to choose an ASCII .DXF or v2 .JSON file')}
            </div>
            <div className="text-[10px] studio-ink-muted mt-1">
              {lang === 'fr' ? 'Compatible plans AutoCAD nettoyés ou bruts — lecture locale (aucun upload serveur).' : 'Supports raw or cleaned AutoCAD DXF — parsed strictly locally.'}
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
                  { label: lang === 'fr' ? 'Textes' : 'Texts', val: inspection.textCount },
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

              {/* Units, Mode & Origin Offset */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-xl border studio-border studio-surface-alt">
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

              {/* Layer Cleanup & Floor Mapping Table */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
                    <Layers className="w-3.5 h-3.5 text-sky-500" />
                    <span>{lang === 'fr' ? 'Nettoyage des calques' : 'Layer filtering & mapping'}</span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] studio-ink-2 cursor-pointer">
                    <input type="checkbox" checked={autoDetectZones} onChange={(e) => setAutoDetectZones(e.target.checked)} className="rounded accent-sky-600" />
                    {lang === 'fr' ? 'Convertir automatiquement les contours fermés en zones' : 'Auto-convert closed contours into zones'}
                  </label>
                </div>
                <div className="max-h-56 overflow-y-auto rounded-xl border studio-border divide-y studio-border">
                  {inspection.layers.filter((lyr) => lyr.count > 0).map((lyr) => {
                    const included = !excludedLayers.has(lyr.name);
                    return (
                      <div key={lyr.name} className="px-3 py-2 flex items-center justify-between gap-3 text-xs studio-surface">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                          <input type="checkbox" checked={included} onChange={() => toggleLayer(lyr.name)} className="accent-sky-600" />
                          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: lyr.colorHex }} />
                          <span className={`font-mono truncate ${!included ? 'line-through studio-ink-muted' : 'studio-ink'}`}>{lyr.name}</span>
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
        <div className="px-5 py-3.5 border-t studio-border flex items-center justify-end gap-2 studio-surface-alt">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-lg border studio-border text-xs font-medium studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
            {lang === 'fr' ? 'Annuler' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={!rawContent || importProgress !== null || scanProgress !== null}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {importProgress !== null
              ? (lang === 'fr' ? `Import… ${Math.round(importProgress * 100)} %` : `Importing… ${Math.round(importProgress * 100)}%`)
              : (lang === 'fr' ? 'Importer dans le projet' : 'Import into project')}
          </button>
        </div>
      </div>
    </div>
  );
}
