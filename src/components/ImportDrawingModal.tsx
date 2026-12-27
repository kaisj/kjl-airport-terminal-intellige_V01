import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, FileUp, Loader2, PlugZap, X } from 'lucide-react';
import {
  drawingExtension,
  importDrawingViaBridge,
  validateWindowsDrawingPath,
  type DrawingImportStep,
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

/**
 * Point d'entrée unique « Import Drawing (DWG & DXF) » du gestionnaire de plans.
 * - .dxf : lecture locale immédiate vers l'assistant d'import existant.
 * - .dwg : conversion via le Bridge V01 — document/open (lecture seule) puis
 *   export-dxf (DxfOut) — avant le même assistant. Le navigateur ne transmet
 *   pas de chemin hôte : l'utilisateur saisit le chemin DWG Windows complet.
 */
export function ImportDrawingModal({
  open, onClose, lang, bridgePort, simulationMode, bridgeConnected, onReady,
}: ImportDrawingModalProps) {
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [pickedKind, setPickedKind] = useState<'dxf' | 'dwg' | null>(null);
  const [dwgPath, setDwgPath] = useState('');
  const [steps, setSteps] = useState<DrawingImportStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPickedFileName(null);
    setPickedKind(null);
    setDwgPath('');
    setSteps([]);
    setBusy(false);
    setErrorMsg(null);
    setInfoMsg(null);
  }, [open]);

  if (!open) return null;

  const fr = lang === 'fr';

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setSteps([]);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const ext = drawingExtension(file.name);
    if (ext === '.dxf') {
      const content = await file.text();
      setPickedFileName(file.name);
      setPickedKind('dxf');
      onReady({ fileName: file.name, content });
      return;
    }
    if (ext === '.dwg') {
      // Le contenu binaire du DWG n'est pas lu dans le navigateur : AutoCAD
      // (via le Bridge) ouvre le fichier sur l'hôte Windows. On ne devine
      // aucun dossier : l'utilisateur saisit le chemin complet du DWG.
      setPickedFileName(file.name);
      setPickedKind('dwg');
      setInfoMsg(
        fr
          ? `« ${file.name} » sera ouvert dans AutoCAD via le Bridge (document/open, lecture seule), puis exporté en DXF (DxfOut). Saisissez ci-dessous le chemin Windows complet de ce DWG sur l'ordinateur qui exécute AutoCAD.`
          : `"${file.name}" will be opened in AutoCAD via the Bridge (document/open, read-only), then exported to DXF (DxfOut). Enter the full Windows path of this DWG below, on the computer running AutoCAD.`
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
    const pathErr = validateWindowsDrawingPath(dwgPath, '.dwg');
    if (pathErr) {
      setErrorMsg(pathErr);
      return;
    }
    setBusy(true);
    try {
      const result = await importDrawingViaBridge({
        dwgPath,
        port: bridgePort,
        onProgress: setSteps,
      });
      setSteps(result.steps);
      if (!result.ok || !result.content || !result.fileName) {
        setErrorMsg(result.error ?? (fr ? 'Import DWG impossible.' : 'DWG import failed.'));
        return;
      }
      onReady({ fileName: result.fileName, content: result.content });
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pathValid = !validateWindowsDrawingPath(dwgPath, '.dwg');
  const stepLabel = (id: DrawingImportStep['id']): string => {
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
                ? `${pickedKind === 'dwg' ? (fr ? 'DWG sélectionné' : 'DWG picked') : (fr ? 'DXF chargé' : 'DXF loaded')} : ${pickedFileName}`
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
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-1" htmlFor="kjl-dwg-path">
                  {fr ? 'Chemin Windows complet du DWG (hôte AutoCAD)' : 'Full Windows DWG path (AutoCAD host)'}
                </label>
                <input
                  id="kjl-dwg-path"
                  value={dwgPath}
                  onChange={(e) => setDwgPath(e.target.value)}
                  placeholder="C:\Plans\Terminal_T1.dwg"
                  className="studio-input w-full px-3 py-2 font-mono"
                  disabled={busy}
                />
                <p className="text-[10px] studio-ink-muted mt-1">
                  {fr
                    ? 'Le DXF converti sera écrit à côté du DWG sous le nom « <nom>.kjl-import.dxf », puis lu par l’assistant d’import (unités, calques, niveaux).'
                    : 'The converted DXF is written next to the DWG as "<name>.kjl-import.dxf", then read by the import wizard (units, layers, levels).'}
                </p>
              </div>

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
                        {s.detail && s.status !== 'error' ? <span className="font-mono studio-ink-muted"> — {s.detail}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t studio-border flex items-center justify-end gap-2 studio-surface-alt">
          <button type="button" onClick={onClose} disabled={busy} className="px-3.5 py-1.5 rounded-lg border studio-border text-xs font-medium studio-ink-2 hover:bg-slate-500/10 cursor-pointer disabled:opacity-40">
            {fr ? 'Annuler' : 'Cancel'}
          </button>
          {pickedKind === 'dwg' && (
            <button
              type="button"
              onClick={handleBridgeImport}
              disabled={busy || !pathValid}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 disabled:opacity-40 cursor-pointer"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PlugZap className="w-3.5 h-3.5" />}
              {busy ? (fr ? 'Conversion via le Bridge…' : 'Converting via Bridge…') : fr ? 'Importer via le Bridge' : 'Import via Bridge'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
