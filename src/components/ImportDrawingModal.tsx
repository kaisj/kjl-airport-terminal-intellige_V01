import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FileUp, Loader2, PlugZap, X } from 'lucide-react';
import {
  drawingBaseName,
  drawingExtension,
  fetchFilteredExportedDxfContent,
  formatMegabytes,
  DXF_DIRECT_READ_LIMIT_BYTES,
  importDrawingViaBridge,
  importDwgFileViaBridge,
  importLargeDxfViaServer,
  validateWindowsDrawingPath,
  type DrawingImportStep,
  type ExportedDxfLayerInfo,
} from '../services/drawingImport';
import type { AppLanguage } from '../schema/types';

export interface PrefilledDrawingFile {
  fileName: string;
  content: string;
}

interface ImportDrawingModalProps {
  open: boolean;
  onClose: () => void;
  lang: AppLanguage;
  /** Port loopback de la session Bridge active, si connue. */
  bridgePort?: number;
  simulationMode?: boolean;
  bridgeConnected?: boolean;
  /** DXF prêt à importer (direct ou converti via Bridge) → l'assistant DXF prend le relais. */
  onReady: (file: PrefilledDrawingFile) => void;
}

interface LayerFilterState {
  dxfPath: string;
  sizeBytes: number;
  layers: ExportedDxfLayerInfo[];
  selected: Set<string>;
}

/**
 * Point d'entrée unique « Import Drawing (DWG & DXF) » du gestionnaire de plans.
 * - .dxf : lecture locale immédiate vers l'assistant d'import existant.
 * - .dwg : conversion via le Bridge V01 — document/open (lecture seule) puis
 *   export-dxf (DxfOut) — avant le même assistant. Le navigateur ne transmet
 *   pas de chemin hôte : l'utilisateur saisit le chemin DWG Windows complet
 *   (guide en 2 étapes dans la modale ; le sélecteur de fichier ne donne que
 *   le nom, jamais le chemin absolu).
 * - DWG volumineux → DXF exporté immense : le serveur inspecte les calques
 *   en streaming et l'utilisateur choisit ceux à réellement importer.
 */
export function ImportDrawingModal({
  open, onClose, lang, bridgePort, simulationMode, bridgeConnected, onReady,
}: ImportDrawingModalProps) {
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [pickedKind, setPickedKind] = useState<'dxf' | 'dwg' | null>(null);
  const [pickedFileSize, setPickedFileSize] = useState<number | null>(null);
  /** Octets du DWG choisi (flux par défaut : envoi à l'hôte, comme un DXF). */
  const [pickedDwgFile, setPickedDwgFile] = useState<File | null>(null);
  /** Mode avancé : chemin hôte explicite (plans à XREF relatifs, ou fichier déjà sur la machine AutoCAD). */
  const [useHostPath, setUseHostPath] = useState(false);
  /** DXF direct volumineux (> limite de lecture navigateur) : envoi au serveur local pour filtrage par calques. */
  const [pickedLargeDxfFile, setPickedLargeDxfFile] = useState<File | null>(null);
  const [dwgPath, setDwgPath] = useState('');
  const [steps, setSteps] = useState<DrawingImportStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [layerFilter, setLayerFilter] = useState<LayerFilterState | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  /** Séquence de tâche : abandonner l’attente invalide les résultats tardifs. */
  const jobRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    jobRef.current += 1;
    setPickedFileName(null);
    setPickedKind(null);
    setPickedFileSize(null);
    setPickedDwgFile(null);
    setUseHostPath(false);
    setPickedLargeDxfFile(null);
    setDwgPath('');
    setSteps([]);
    setBusy(false);
    setElapsedSec(0);
    setErrorMsg(null);
    setInfoMsg(null);
    setLayerFilter(null);
  }, [open]);

  // En mode chemin hôte (avancé), placer le curseur dans le champ du chemin.
  useEffect(() => {
    if (open && pickedKind === 'dwg' && useHostPath) pathInputRef.current?.focus();
  }, [open, pickedKind, useHostPath]);

  // Minuteur visible pendant la conversion : un gros DWG prend des minutes,
  // l'utilisateur doit voir que ça avance (et depuis combien de temps).
  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return undefined;
    }
    const t0 = Date.now();
    setElapsedSec(0);
    const id = window.setInterval(() => setElapsedSec(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [busy]);

  if (!open) return null;

  const fr = lang === 'fr';

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setSteps([]);
    setLayerFilter(null);
    setPickedDwgFile(null);
    setUseHostPath(false);
    setPickedLargeDxfFile(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ext = drawingExtension(file.name);
    if (ext === '.dxf') {
      if (file.size > DXF_DIRECT_READ_LIMIT_BYTES) {
        // DXF de grand projet : le lire en entier dans le navigateur serait
        // lent/périlleux. On l'envoie au serveur local qui l'inspecte en
        // streaming et ne renvoie que les calques choisis (sans Bridge).
        setPickedFileName(file.name);
        setPickedKind('dxf');
        setPickedFileSize(file.size);
        setPickedLargeDxfFile(file);
        setInfoMsg(
          fr
            ? `Étape 2 sur 2 : cliquez « Importer via le serveur » — « ${file.name} » (${formatMegabytes(file.size)}) sera inspecté côté serveur et seuls les calques choisis seront importés. Aucune conversion AutoCAD nécessaire.`
            : `Step 2 of 2: click "Import via server" — "${file.name}" (${formatMegabytes(file.size)}) will be inspected on the server and only the chosen layers imported. No AutoCAD conversion needed.`
        );
        return;
      }
      const content = await file.text();
      setPickedFileName(file.name);
      setPickedKind('dxf');
      setPickedFileSize(file.size);
      onReady({ fileName: file.name, content });
      return;
    }
    if (ext === '.dwg') {
      // Même geste que pour un DXF : le fichier choisi est envoyé tel quel à
      // l'hôte AutoCAD (copie temporaire déposée par server.ts), puis ouvert
      // en lecture seule via le Bridge. Aucun chemin à saisir. Le mode
      // « chemin hôte » reste disponible pour les plans dont les XREF
      // relatifs vivent dans le dossier d'origine.
      setPickedFileName(file.name);
      setPickedKind('dwg');
      setPickedFileSize(file.size);
      setPickedDwgFile(file);
      setUseHostPath(false);
      setInfoMsg(
        fr
          ? `Étape 2 sur 2 : cliquez « Importer via le Bridge » — « ${file.name} » sera envoyé à l’hôte AutoCAD, ouvert en lecture seule et converti en DXF. Aucun chemin à saisir. (Si ce plan utilise des XREF externes liés à son dossier, basculez sur le mode chemin hôte ci-dessous.)`
          : `Step 2 of 2: click "Import via Bridge" — "${file.name}" will be sent to the AutoCAD host, opened read-only and converted to DXF. No path to type. (If this drawing uses external references living in its folder, switch to the host-path mode below.)`
      );
      return;
    }
    setErrorMsg(
      fr
        ? 'Format non pris en charge : sélectionnez un fichier .dwg ou .dxf.'
        : 'Unsupported format: pick a .dwg or .dxf file.'
    );
  };

  const handleBridgeImport = async () => {
    setErrorMsg(null);
    setLayerFilter(null);
    const sendingFile = !useHostPath && pickedDwgFile !== null;
    if (!sendingFile) {
      const pathErr = validateWindowsDrawingPath(dwgPath, '.dwg');
      if (pathErr) {
        setErrorMsg(pathErr);
        return;
      }
    }
    const myJob = ++jobRef.current;
    setBusy(true);
    try {
      const onProgress = (s: DrawingImportStep[]) => {
        if (jobRef.current === myJob) setSteps(s);
      };
      const result = sendingFile
        ? await importDwgFileViaBridge({ file: pickedDwgFile as File, port: bridgePort, onProgress })
        : await importDrawingViaBridge({ dwgPath, port: bridgePort, onProgress });
      if (jobRef.current !== myJob) return; // attente abandonnée entre-temps
      setSteps(result.steps);
      if (result.code === 'NEEDS_LAYER_FILTER' && result.dxfPath && result.layers) {
        // DXF exporté trop volumineux : le serveur a inspecté les calques en
        // streaming ; l'utilisateur choisit ceux à importer réellement.
        setLayerFilter({
          dxfPath: result.dxfPath,
          sizeBytes: result.sizeBytes ?? 0,
          layers: result.layers,
          selected: new Set(result.layers.filter((l) => l.entities > 0).map((l) => l.name)),
        });
        setInfoMsg(
          fr
            ? 'Conversion terminée. Le DXF exporté est trop volumineux pour être lu en entier par le navigateur : choisissez les calques à importer ci-dessous.'
            : 'Conversion finished. The exported DXF is too large to be read whole by the browser: pick the layers to import below.'
        );
        return;
      }
      if (!result.ok || !result.content || !result.fileName) {
        setErrorMsg(result.error ?? (fr ? 'Import DWG impossible.' : 'DWG import failed.'));
        return;
      }
      onReady({ fileName: result.fileName, content: result.content });
    } catch (err) {
      if (jobRef.current === myJob) setErrorMsg((err as Error).message);
    } finally {
      if (jobRef.current === myJob) setBusy(false);
    }
  };

  const toggleLayer = (name: string, checked: boolean) => {
    setLayerFilter((prev) => {
      if (!prev) return prev;
      const selected = new Set(prev.selected);
      if (checked) selected.add(name);
      else selected.delete(name);
      return { ...prev, selected };
    });
  };

  const handleLargeDxfImport = async () => {
    if (!pickedLargeDxfFile) return;
    setErrorMsg(null);
    setLayerFilter(null);
    const myJob = ++jobRef.current;
    setBusy(true);
    try {
      const result = await importLargeDxfViaServer({
        file: pickedLargeDxfFile,
        onProgress: (s) => {
          if (jobRef.current === myJob) setSteps(s);
        },
      });
      if (jobRef.current !== myJob) return;
      setSteps(result.steps);
      if (result.code === 'NEEDS_LAYER_FILTER' && result.dxfPath && result.layers) {
        setLayerFilter({
          dxfPath: result.dxfPath,
          sizeBytes: result.sizeBytes ?? 0,
          layers: result.layers,
          selected: new Set(result.layers.filter((l) => l.entities > 0).map((l) => l.name)),
        });
        setInfoMsg(
          fr
            ? 'DXF inspecté côté serveur. Choisissez les calques à importer ci-dessous — seuls ceux-là seront lus par l’assistant.'
            : 'DXF inspected on the server. Pick the layers to import below — only those will be read by the wizard.'
        );
        return;
      }
      if (!result.ok || !result.content || !result.fileName) {
        setErrorMsg(result.error ?? (fr ? 'Import du DXF volumineux impossible.' : 'Large DXF import failed.'));
        return;
      }
      onReady({ fileName: result.fileName, content: result.content });
    } catch (err) {
      if (jobRef.current === myJob) setErrorMsg((err as Error).message);
    } finally {
      if (jobRef.current === myJob) setBusy(false);
    }
  };

  const handleFilteredImport = async () => {
    if (!layerFilter || layerFilter.selected.size === 0) return;
    setErrorMsg(null);
    const myJob = ++jobRef.current;
    setBusy(true);
    try {
      const filtered = await fetchFilteredExportedDxfContent(
        layerFilter.dxfPath,
        [...layerFilter.selected],
      );
      if (jobRef.current !== myJob) return;
      if (!filtered.ok || !filtered.content) {
        setErrorMsg(filtered.error ?? (fr ? 'Lecture du DXF filtré impossible.' : 'Filtered DXF read failed.'));
        return;
      }
      onReady({ fileName: filtered.fileName ?? drawingBaseName(layerFilter.dxfPath), content: filtered.content });
    } catch (err) {
      if (jobRef.current === myJob) setErrorMsg((err as Error).message);
    } finally {
      if (jobRef.current === myJob) setBusy(false);
    }
  };

  /** Arrête d’attendre (AutoCAD peut finir l’export en arrière-plan) sans bloquer l’UI. */
  const handleAbandonWait = () => {
    jobRef.current += 1;
    setBusy(false);
    setSteps([]);
    setInfoMsg(
      fr
        ? 'Attente abandonnée côté navigateur. AutoCAD peut terminer l’ouverture/export en arrière-plan — relancez simplement « Importer via le Bridge » quand AutoCAD est prêt (le DXF temporaire sera réexporté).'
        : 'Waiting abandoned on the browser side. AutoCAD may finish opening/exporting in the background — just click "Import via Bridge" again when AutoCAD is ready (the temporary DXF will be re-exported).'
    );
  };

  const pathValid = !validateWindowsDrawingPath(dwgPath, '.dwg');
  const livePathError = dwgPath.trim() ? validateWindowsDrawingPath(dwgPath, '.dwg') : null;
  const typedBase = dwgPath.trim() ? drawingBaseName(dwgPath.trim()) : '';
  const nameMismatch = Boolean(
    pickedFileName && typedBase && typedBase.toLowerCase() !== pickedFileName.toLowerCase(),
  );
  const sortedLayers = layerFilter
    ? [...layerFilter.layers].sort((a, b) => b.approxBytes - a.approxBytes)
    : [];
  const selectedBytes = layerFilter
    ? layerFilter.layers.reduce((sum, l) => (layerFilter.selected.has(l.name) ? sum + l.approxBytes : sum), 0)
    : 0;
  // Les DWG réels traînent des dizaines de calques vides (0 entité) : on ne
  // montre que ceux qui comptent, et on bloque les sélections que le
  // navigateur ne peut pas traiter sans planter (parse + mémoire).
  const nonEmptyLayers = sortedLayers.filter((l) => l.entities > 0);
  const emptyLayerCount = sortedLayers.length - nonEmptyLayers.length;
  const filteredTooLarge = selectedBytes > 40 * 1024 * 1024;

  const stepLabel = (id: DrawingImportStep['id']): string => {
    if (id === 'upload') return fr ? 'Envoi du DWG à l’hôte AutoCAD (copie temporaire)' : 'Sending the DWG to the AutoCAD host (temporary copy)';
    if (id === 'open') return fr ? 'Ouverture DWG (document/open, lecture seule)' : 'Open DWG (document/open, read-only)';
    if (id === 'export-dxf') return fr ? 'Export DXF (export-dxf / DxfOut)' : 'DXF export (export-dxf / DxfOut)';
    return fr ? 'Lecture du DXF exporté' : 'Reading the exported DXF';
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl max-h-[90vh] rounded-2xl border studio-border studio-surface shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b studio-border flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <FileUp className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">Import Drawing (DWG &amp; DXF)</h2>
              <p className="text-[11px] studio-ink-muted">
                {fr
                  ? 'DXF : import direct. DWG : conversion via le Bridge V01 (document/open + export-dxf/DxfOut).'
                  : 'DXF: direct import. DWG: conversion via the V01 Bridge (document/open + export-dxf/DxfOut).'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-500/10 studio-ink-muted cursor-pointer" aria-label={fr ? 'Fermer' : 'Close'}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
          {infoMsg && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-500/30 text-xs text-sky-700 dark:text-sky-300">
              {infoMsg}
            </div>
          )}

          <div className="flex items-center gap-2 text-[11px] font-mono studio-ink-muted">
            <PlugZap className="w-3.5 h-3.5 shrink-0" style={{ color: bridgeConnected ? '#10B981' : 'var(--ink-muted)' }} />
            <span>
              {simulationMode
                ? fr
                  ? 'Bridge : DEMO SIMULATION — conversion DWG réelle impossible dans ce mode.'
                  : 'Bridge: DEMO SIMULATION — real DWG conversion unavailable in this mode.'
                : bridgeConnected
                  ? fr ? 'Bridge AutoCAD connecté.' : 'AutoCAD Bridge connected.'
                  : fr
                    ? 'Bridge AutoCAD non connecté — un .dxf peut toujours être importé directement.'
                    : 'AutoCAD Bridge not connected — a .dxf can still be imported directly.'}
              {bridgePort ? ` :${bridgePort}` : ''}
            </span>
          </div>

          <label className="block border-2 border-dashed studio-border-strong rounded-xl p-5 text-center hover:border-sky-500/60 hover:bg-sky-500/5 transition-colors cursor-pointer">
            <input type="file" accept=".dwg,.dxf" onChange={handleFilePick} className="sr-only" />
            <FileUp className="w-6 h-6 mx-auto text-sky-500 mb-2" />
            <div className="text-xs font-semibold studio-ink">
              {pickedFileName
                ? `${pickedKind === 'dwg' ? (fr ? 'DWG sélectionné' : 'DWG picked') : (fr ? 'DXF chargé' : 'DXF loaded')} : ${pickedFileName}${pickedFileSize !== null ? ` (${formatMegabytes(pickedFileSize)})` : ''}`
                : fr ? 'Cliquez pour sélectionner un .dwg ou un .dxf' : 'Click to pick a .dwg or .dxf file'}
            </div>
            <div className="text-[10px] studio-ink-muted mt-1">
              {fr
                ? 'Un seul bouton pour les deux formats — le DWG source est ouvert en lecture seule et jamais modifié.'
                : 'One single button for both formats — the source DWG is opened read-only and never modified.'}
            </div>
          </label>

          {pickedKind === 'dwg' && (
            <div className="space-y-3">
              <ol className="space-y-1.5 text-[11px]">
                <li className="flex items-center gap-2 studio-ink-2">
                  <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                  <span>
                    {fr ? 'Étape 1 — fichier choisi' : 'Step 1 — file picked'} : <span className="font-mono">{pickedFileName}</span>
                    {pickedFileSize !== null ? ` (${formatMegabytes(pickedFileSize)})` : ''}
                  </span>
                </li>
                <li className="flex items-center gap-2 studio-ink-2">
                  {(useHostPath ? pathValid : false) ? (
                    <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                  ) : (
                    <span className="w-3.5 h-3.5 shrink-0 rounded-full border-2 border-sky-500" />
                  )}
                  <span>
                    {useHostPath
                      ? (fr ? 'Étape 2 — chemin Windows complet sur l’hôte AutoCAD ci-dessous' : 'Step 2 — full Windows path on the AutoCAD host below')
                      : (fr ? 'Étape 2 — cliquez « Importer via le Bridge » (envoi + conversion automatiques)' : 'Step 2 — click "Import via Bridge" (automatic send + conversion)')}
                  </span>
                </li>
              </ol>

              {!useHostPath && (
                <div className="space-y-1.5">
                  <p className="text-[11px] studio-ink-2 leading-relaxed">
                    {fr
                      ? 'Le fichier choisi est envoyé tel quel à l’hôte AutoCAD (copie temporaire déposée par le serveur, ouverte en lecture seule) — exactement comme pour un .dxf, aucun chemin à saisir. Le DWG d’origine n’est jamais modifié.'
                      : 'The picked file is sent as-is to the AutoCAD host (temporary copy dropped by the server, opened read-only) — exactly like a .dxf, no path to type. Your original DWG is never modified.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setUseHostPath(true)}
                    disabled={busy}
                    className="text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer disabled:opacity-40"
                  >
                    {fr
                      ? 'Le plan est déjà sur la machine AutoCAD avec des XREF liés ? Utiliser son chemin hôte à la place →'
                      : 'The drawing already lives on the AutoCAD machine with linked references? Use its host path instead →'}
                  </button>
                </div>
              )}
              {useHostPath && (
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1" htmlFor="kjl-dwg-path">
                  {fr ? 'Chemin Windows complet du DWG (hôte AutoCAD)' : 'Full Windows DWG path (AutoCAD host)'}
                </label>
                <input
                  id="kjl-dwg-path"
                  ref={pathInputRef}
                  value={dwgPath}
                  onChange={(e) => setDwgPath(e.target.value)}
                  placeholder={pickedFileName ? `C:\\Plans\\${pickedFileName}` : 'C:\\Plans\\Terminal_T1.dwg'}
                  className="studio-input w-full px-3 py-2 font-mono"
                  disabled={busy}
                />
                {livePathError && !pathValid && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">{livePathError}</p>
                )}
                {nameMismatch && pathValid && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1 flex items-start gap-1">
                    <AlertTriangle className="w-3 h-3 shrink-0 mt-px" />
                    <span>
                      {fr
                        ? `Le nom du chemin (« ${typedBase} ») diffère du fichier choisi (« ${pickedFileName} ») — vérifiez que c’est bien le DWG voulu.`
                        : `The path name ("${typedBase}") differs from the picked file ("${pickedFileName}") — check it is really the intended DWG.`}
                    </span>
                  </p>
                )}
                <p className="text-[10px] studio-ink-muted mt-1">
                  {fr
                    ? 'Astuce : dans l’Explorateur Windows, clic droit sur le fichier → « Copier le chemin d’accès », collez ici (Ctrl+V) puis retirez les guillemets. Le DXF converti sera écrit à côté du DWG sous le nom « <nom>.kjl-import.dxf », puis lu par l’assistant d’import (unités, calques, niveaux).'
                    : 'Tip: in Windows Explorer, right-click the file → "Copy as path", paste here (Ctrl+V) then remove the quotes. The converted DXF is written next to the DWG as "<name>.kjl-import.dxf", then read by the import wizard (units, layers, levels).'}
                </p>
                <button
                  type="button"
                  onClick={() => setUseHostPath(false)}
                  disabled={busy}
                  className="text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer disabled:opacity-40 mt-1"
                >
                  {fr ? '← Revenir à l’envoi du fichier choisi (aucun chemin à saisir)' : '← Back to sending the picked file (no path to type)'}
                </button>
              </div>
              )}

              {steps.length > 0 && (
                <ol className="space-y-1.5">
                  {steps.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 text-[11px] studio-ink-2">
                      {s.status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-sky-500" />
                      ) : s.status === 'done' ? (
                        <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                      ) : s.status === 'error' ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-500" />
                      ) : (
                        <span className="w-3.5 h-3.5 shrink-0 rounded-full border studio-border" />
                      )}
                      <span className={s.status === 'skipped' ? 'line-through studio-ink-muted' : ''}>
                        {stepLabel(s.id)}
                        {s.status === 'running' && elapsedSec > 0 ? <span className="font-mono text-sky-600 dark:text-sky-400"> ({elapsedSec} s)</span> : null}
                        {s.detail && s.status !== 'error' ? <span className="font-mono studio-ink-muted"> — {s.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              )}

              {busy && (
                <p className="text-[11px] text-sky-700 dark:text-sky-300 bg-sky-500/10 border border-sky-500/25 rounded-lg px-3 py-2">
                  {fr
                    ? `Conversion en cours depuis ${elapsedSec} s… Un gros DWG (40 Mo et plus) peut prendre plusieurs minutes dans AutoCAD : laissez AutoCAD travailler et ne fermez pas cet onglet.`
                    : `Converting for ${elapsedSec} s… A large DWG (40 MB+) can take several minutes inside AutoCAD: let AutoCAD work and do not close this tab.`}
                </p>
              )}


            </div>
          )}

          {pickedKind === 'dxf' && pickedLargeDxfFile && (
            <div className="space-y-3">
              <ol className="space-y-1.5 text-[11px]">
                <li className="flex items-center gap-2 studio-ink-2">
                  <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                  <span>
                    {fr ? 'Étape 1 — fichier choisi' : 'Step 1 — file picked'} : <span className="font-mono">{pickedFileName}</span>
                    {pickedFileSize !== null ? ` (${formatMegabytes(pickedFileSize)})` : ''}
                  </span>
                </li>
                <li className="flex items-center gap-2 studio-ink-2">
                  <span className="w-3.5 h-3.5 shrink-0 rounded-full border-2 border-sky-500" />
                  <span>
                    {fr ? 'Étape 2 — cliquez « Importer via le serveur » (inspection + filtrage par calques)' : 'Step 2 — click "Import via server" (inspect + layer filtering)'}
                  </span>
                </li>
              </ol>
              <p className="text-[10px] studio-ink-muted leading-relaxed">
                {fr
                  ? 'Ce DXF dépasse la limite de lecture directe du navigateur : il est envoyé au serveur local (copie temporaire), inspecté calque par calque en streaming, puis seuls les calques choisis sont lus par l’assistant — sans conversion Bridge, le DXF étant déjà du texte. L’original n’est pas modifié ; la copie serveur est purgée automatiquement après 7 jours.'
                  : 'This DXF exceeds the browser direct-read limit: it is sent to the local server (temporary copy), inspected layer by layer in streaming, then only the chosen layers are read by the wizard — no Bridge conversion, as DXF is already text. Your original is untouched; the server copy is auto-purged after 7 days.'}
              </p>
              {steps.length > 0 && (
                <ol className="space-y-1.5">
                  {steps.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 text-[11px] studio-ink-2">
                      {s.status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-sky-500" />
                      ) : s.status === 'done' ? (
                        <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                      ) : s.status === 'error' ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-500" />
                      ) : (
                        <span className="w-3.5 h-3.5 shrink-0 rounded-full border studio-border" />
                      )}
                      <span className={s.status === 'skipped' ? 'line-through studio-ink-muted' : ''}>
                        {stepLabel(s.id)}
                        {s.status === 'running' && elapsedSec > 0 ? <span className="font-mono text-sky-600 dark:text-sky-400"> ({elapsedSec} s)</span> : null}
                        {s.detail && s.status !== 'error' ? <span className="font-mono studio-ink-muted"> — {s.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {busy && (
                <p className="text-[11px] text-sky-700 dark:text-sky-300 bg-sky-500/10 border border-sky-500/25 rounded-lg px-3 py-2">
                  {fr
                    ? `Inspection du DXF côté serveur depuis ${elapsedSec} s…`
                    : `Inspecting the DXF on the server for ${elapsedSec} s…`}
                </p>
              )}
            </div>
          )}

              {layerFilter && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                    <span>
                      {fr
                        ? `DXF exporté trop volumineux pour le navigateur (${formatMegabytes(layerFilter.sizeBytes)}) : choisissez les calques à importer.`
                        : `Exported DXF too large for the browser (${formatMegabytes(layerFilter.sizeBytes)}): pick the layers to import.`}
                    </span>
                  </p>
                  <p className="text-[10px] studio-ink-muted">
                    {fr
                      ? 'Le serveur ne renverra que les entités de ces calques (en-têtes et table des calques inclus ; les blocs porte/INSERT de ces calques sont conservés comme repères). Les autres calques seront ignorés à l’import — purgez le DWG dans AutoCAD (PURGE/AUDIT) pour alléger les exports futurs.'
                      : 'The server will only return entities from these layers (headers and layer table included; door/INSERT blocks on these layers are kept as markers). Other layers are skipped at import — purge the DWG in AutoCAD (PURGE/AUDIT) to lighten future exports.'}
                  </p>
                  <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                    {nonEmptyLayers.map((l) => (
                      <label key={l.name} className="flex items-center gap-2 text-[11px] studio-ink-2 cursor-pointer hover:bg-slate-500/5 rounded px-1 py-0.5">
                        <input
                          type="checkbox"
                          checked={layerFilter.selected.has(l.name)}
                          onChange={(e) => toggleLayer(l.name, e.target.checked)}
                          disabled={busy}
                          className="accent-sky-600"
                        />
                        <span className="font-mono flex-1 truncate">{l.name}</span>
                        <span className="studio-ink-muted shrink-0">
                          {formatMegabytes(l.approxBytes)} · {l.entities.toLocaleString(fr ? 'fr-FR' : 'en-US')} {fr ? 'entités' : 'entities'}
                        </span>
                      </label>
                    ))}
                  </div>
                  {emptyLayerCount > 0 && (
                    <p className="text-[10px] studio-ink-muted">
                      {fr ? `+ ${emptyLayerCount} calque(s) sans entité masqué(s)` : `+ ${emptyLayerCount} empty layer(s) hidden`}
                    </p>
                  )}
                  {filteredTooLarge && (
                    <p className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                      {fr ? 'Sélection trop volumineuse pour le navigateur : décochez des calques (le rendu canvas protège l’affichage, pas l’analyse).' : 'Selection too large for the browser: uncheck some layers.'}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] studio-ink-muted">
                      {fr ? 'DXF filtré estimé' : 'Estimated filtered DXF'} : <span className="font-semibold studio-ink-2">{formatMegabytes(selectedBytes)}</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleFilteredImport}
                      disabled={busy || layerFilter.selected.size === 0 || filteredTooLarge}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-40 cursor-pointer"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
                      {fr ? 'Importer ces calques' : 'Import these layers'}
                    </button>
                  </div>
                </div>
              )}
        </div>

        <div className="px-5 py-3.5 border-t studio-border flex items-center justify-between gap-2 studio-surface-alt">
          <div className="text-[10px] studio-ink-muted max-w-[55%]">
            {pickedKind === 'dwg' && useHostPath && !busy && !layerFilter && !pathValid
              ? dwgPath.trim()
                ? livePathError
                : fr
                  ? 'Étape 2 : saisissez le chemin Windows complet du DWG pour activer l’import.'
                  : 'Step 2: enter the full Windows DWG path to enable import.'
              : ''}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {busy && (
              <button
                type="button"
                onClick={handleAbandonWait}
                className="px-3.5 py-1.5 rounded-lg border border-amber-500/50 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 cursor-pointer"
              >
                {fr ? 'Abandonner l’attente' : 'Abandon waiting'}
              </button>
            )}
            <button type="button" onClick={onClose} disabled={busy} className="px-3.5 py-1.5 rounded-lg border studio-border text-xs font-medium studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
              {fr ? 'Annuler' : 'Cancel'}
            </button>
            {pickedKind === 'dxf' && pickedLargeDxfFile && !layerFilter && (
              <button
                type="button"
                onClick={handleLargeDxfImport}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
                {busy ? (fr ? 'Import via le serveur…' : 'Importing via server…') : fr ? 'Importer via le serveur' : 'Import via server'}
              </button>
            )}
            {pickedKind === 'dwg' && !layerFilter && (
              <button
                type="button"
                onClick={handleBridgeImport}
                disabled={busy || (useHostPath && !pathValid)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
                {busy ? (fr ? 'Conversion via le Bridge…' : 'Converting via Bridge…') : fr ? 'Importer via le Bridge' : 'Import via Bridge'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
