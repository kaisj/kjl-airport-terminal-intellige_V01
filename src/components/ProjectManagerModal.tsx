import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Check, FileJson, FilePlus2, FolderOpen, PlugZap, Save, Sparkles, Trash2, X,
} from 'lucide-react';
import { exportProjectJson } from '../engines/exportEngine';
import {
  deleteProjectFromLibrary,
  listProjectLibrarySummaries,
  loadProjectFromLibrary,
  parseProjectFile,
  type ProjectLibrarySummary,
} from '../engines/projectFileManager';
import type { AirportProject, AppLanguage } from '../schema/types';

interface ProjectManagerModalProps {
  open: boolean;
  onClose: () => void;
  lang: AppLanguage;
  project: AirportProject;
  bridgeConnected: boolean;
  simulationMode: boolean;
  onToggleSimulation: (enabled: boolean) => void;
  /** Crée et ouvre un projet vierge (aucun Bridge requis). */
  onCreateNew: (name: string) => void;
  /** Ouvre un projet existant (bibliothèque locale ou fichier). */
  onOpenProject: (project: AirportProject, sourceLabel: string) => void;
  /** Enregistre la copie courante dans la bibliothèque locale. Lève en cas d'échec (quota…). */
  onSaveToLibrary: (name: string) => ProjectLibrarySummary;
  /** Ouvre le gestionnaire directement focalisé sur « Nouveau projet » (bouton du menu en-tête). */
  focusNewSection?: boolean;
}

type PendingAction =
  | { kind: 'new'; name: string }
  | { kind: 'open'; project: AirportProject; sourceLabel: string };

/**
 * Gestionnaire de projets fichiers — créer / enregistrer / ouvrir, hors-ligne.
 * - Autosave navigateur (existant) : le projet en cours est toujours restauré.
 * - Bibliothèque locale : copies nommées (localStorage), ouvrables/supprimables.
 * - Fichiers .json v2.0 : export/import durables (même format que l'assistant DXF/JSON).
 * - Bridge absent : le mode DEMO SIMULATION (clairement étiqueté) est proposable
 *   pour tester sans AutoCAD ; la gestion de projets, elle, ne dépend pas du Bridge.
 */
export function ProjectManagerModal({
  open, onClose, lang, project, bridgeConnected, simulationMode, onToggleSimulation,
  onCreateNew, onOpenProject, onSaveToLibrary, focusNewSection = false,
}: ProjectManagerModalProps) {
  const [newName, setNewName] = useState('');
  const [saveName, setSaveName] = useState(project.name);
  const [library, setLibrary] = useState<ProjectLibrarySummary[]>([]);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const newNameInputRef = useRef<HTMLInputElement | null>(null);

  const fr = lang === 'fr';

  const refreshLibrary = () => setLibrary(listProjectLibrarySummaries());

  useEffect(() => {
    if (!open) return;
    setNewName('');
    setSaveName(project.name);
    setPending(null);
    setConfirmDeleteId(null);
    setErrorMsg(null);
    setInfoMsg(null);
    refreshLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Ouverture depuis le bouton « Nouveau projet… » du menu en-tête :
  // focus immédiat sur le champ de nom pour créer en deux frappes.
  useEffect(() => {
    if (!open || !focusNewSection) return;
    const timer = window.setTimeout(() => {
      newNameInputRef.current?.focus();
      newNameInputRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open, focusNewSection]);

  if (!open) return null;

  const needsConfirm = !project.isDemoData;
  const hasContent = project.zones.length > 0 || project.geometries.length > 0 || project.drawings.length > 0;

  const guardReplace = (action: PendingAction): boolean => {
    if (needsConfirm && hasContent) {
      setPending(action);
      setInfoMsg(null);
      return false;
    }
    return true;
  };

  const executePending = () => {
    if (!pending) return;
    if (pending.kind === 'new') onCreateNew(pending.name);
    else onOpenProject(pending.project, pending.sourceLabel);
    setPending(null);
    onClose();
  };

  const handleCreate = () => {
    setErrorMsg(null);
    const name = newName.trim();
    if (!name) {
      setErrorMsg(fr ? 'Donnez un nom au nouveau projet.' : 'Give the new project a name.');
      return;
    }
    const action: PendingAction = { kind: 'new', name };
    if (guardReplace(action)) {
      onCreateNew(name);
      onClose();
    }
  };

  const handleSave = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const summary = onSaveToLibrary(saveName.trim() || project.name);
      refreshLibrary();
      setInfoMsg(fr ? `« ${summary.name} » enregistré dans la bibliothèque locale (${summary.zoneCount} zones, ${summary.levelCount} niveaux).` : `"${summary.name}" saved to the local library (${summary.zoneCount} zones, ${summary.levelCount} levels).`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleExportFile = () => {
    exportProjectJson(project);
    setInfoMsg(fr ? `Fichier projet exporté (${project.code.toLowerCase()}-v2.json). Conservez-le pour l’archiver ou le partager.` : `Project file exported (${project.code.toLowerCase()}-v2.json). Keep it to archive or share this project.`);
  };

  const handleOpenFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    setInfoMsg(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const parsed = parseProjectFile(await file.text());
    if (!parsed.ok) {
      setErrorMsg(parsed.error);
      return;
    }
    const action: PendingAction = {
      kind: 'open',
      project: parsed.project,
      sourceLabel: fr ? `fichier ${file.name}` : `file ${file.name}`,
    };
    if (guardReplace(action)) {
      onOpenProject(parsed.project, action.sourceLabel);
      onClose();
    }
  };

  const handleOpenLibraryEntry = (summary: ProjectLibrarySummary) => {
    setErrorMsg(null);
    const loaded = loadProjectFromLibrary(summary.id);
    if (!loaded) {
      setErrorMsg(fr ? 'Entrée introuvable dans la bibliothèque locale (stockage peut-être vidé).' : 'Library entry not found (local storage may have been cleared).');
      refreshLibrary();
      return;
    }
    const action: PendingAction = {
      kind: 'open',
      project: loaded,
      sourceLabel: fr ? `bibliothèque locale (« ${summary.name} »)` : `local library ("${summary.name}")`,
    };
    if (guardReplace(action)) {
      onOpenProject(loaded, action.sourceLabel);
      onClose();
    }
  };

  const handleDelete = (summary: ProjectLibrarySummary) => {
    if (deleteProjectFromLibrary(summary.id)) {
      setConfirmDeleteId(null);
      refreshLibrary();
      setInfoMsg(fr ? `« ${summary.name} » supprimé de la bibliothèque locale.` : `"${summary.name}" removed from the local library.`);
    }
  };

  return (
    <div className="kjl-backdrop-in fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="kjl-modal-in kjl-glass-card kjl-glass w-full max-w-2xl max-h-[92vh] rounded-2xl border studio-border studio-surface shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b studio-border flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-sm font-bold studio-ink">
                {fr ? 'Gestionnaire de projets' : 'Project Manager'}
              </h2>
              <p className="text-[11px] studio-ink-muted">
                {fr ? 'Créer · Enregistrer (bibliothèque locale + fichier) · Ouvrir — fonctionne sans Bridge.' : 'Create · Save (local library + file) · Open — works without the Bridge.'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-500/10 studio-ink-muted cursor-pointer" aria-label={fr ? 'Fermer' : 'Close'}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Statut Bridge / mode DEMO */}
          <div className={`p-3 rounded-xl border flex items-center justify-between gap-3 flex-wrap ${simulationMode ? 'border-amber-500/40 bg-amber-500/8' : bridgeConnected ? 'border-emerald-500/30 bg-emerald-500/8' : 'border studio-border studio-surface-alt'}`}>
            <div className="flex items-center gap-2 text-[11px] studio-ink-2 min-w-0">
              <PlugZap className="w-3.5 h-3.5 shrink-0" style={{ color: bridgeConnected && !simulationMode ? '#10B981' : simulationMode ? '#F59E0B' : 'var(--ink-muted)' }} />
              <span>
                {simulationMode
                  ? fr ? 'Bridge absent — mode DEMO SIMULATION actif : testez projets, plans et imports sans AutoCAD (données simulées étiquetées).' : 'No Bridge — DEMO SIMULATION active: test projects, drawings and imports without AutoCAD (labeled simulated data).'
                  : bridgeConnected
                    ? fr ? 'Bridge AutoCAD réel connecté : vos DWG peuvent être importés et synchronisés.' : 'Real AutoCAD Bridge connected: DWGs can be imported and synced.'
                    : fr ? 'Bridge AutoCAD absent : tout fonctionne en local (projets, DXF, dessin). Activez la DEMO pour simuler le Bridge.' : 'No AutoCAD Bridge: everything works locally (projects, DXF, drawing). Enable DEMO to simulate the Bridge.'}
              </span>
            </div>
            {!bridgeConnected && (
              <button
                type="button"
                onClick={() => onToggleSimulation(!simulationMode)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer shrink-0 ${simulationMode ? 'bg-amber-600 text-white hover:bg-amber-700' : 'border studio-border studio-surface studio-ink hover:border-amber-500/50'}`}
              >
                <Sparkles className="w-3 h-3" />
                {simulationMode ? (fr ? 'Désactiver DEMO' : 'Disable DEMO') : (fr ? 'Activer DEMO' : 'Enable DEMO')}
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-400 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}
          {infoMsg && !pending && (
            <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
              <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {pending && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 space-y-2.5">
              <div className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                {fr ? `Remplacer le projet actuel « ${project.name} » ?` : `Replace the current project "${project.name}"?`}
              </div>
              <p className="text-[11px] text-amber-800/80 dark:text-amber-200/80">
                {fr
                  ? 'Le projet actuel reste auto-sauvegardé dans ce navigateur, mais ne sera plus ouvert dans l’éditeur. Exportez-le en fichier .json si vous voulez le retrouver plus tard.'
                  : 'The current project stays auto-saved in this browser but will no longer be open in the editor. Export it as a .json file if you want to reopen it later.'}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button type="button" onClick={executePending} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 cursor-pointer">
                  {fr ? 'Confirmer le remplacement' : 'Confirm replacement'}
                </button>
                <button type="button" onClick={handleExportFile} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border studio-border studio-surface text-[11px] font-medium studio-ink cursor-pointer">
                  <FileJson className="w-3 h-3" /> {fr ? 'Exporter d’abord (.json)' : 'Export first (.json)'}
                </button>
                <button type="button" onClick={() => setPending(null)} className="px-3 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink-2 cursor-pointer">
                  {fr ? 'Annuler' : 'Cancel'}
                </button>
              </div>
            </div>
          )}

          {/* Nouveau projet */}
          <section className="p-4 rounded-xl border studio-border studio-surface-alt space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
              <FilePlus2 className="w-3.5 h-3.5 text-sky-500" />
              {fr ? 'Nouveau projet' : 'New project'}
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={newNameInputRef}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleCreate(); }}
                placeholder={fr ? 'Nom du projet (ex. Terminal T2 — Programme 2027)' : 'Project name (e.g. Terminal T2 — 2027 programme)'}
                className="studio-input flex-1 px-3 py-2"
              />
              <button type="button" onClick={handleCreate} className="kjl-btn kjl-btn-primary kjl-btn-3d inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 cursor-pointer whitespace-nowrap">
                <FilePlus2 className="w-3.5 h-3.5" />
                {fr ? 'Créer' : 'Create'}
              </button>
            </div>
            <p className="text-[10.5px] studio-ink-muted">
              {fr
                ? 'Projet vierge valide : niveau L0 vide, catalogues métiers par défaut, scénario BASE. Idéal pour démarrer un projet réel et y importer vos plans.'
                : 'Valid blank project: empty L0 level, default business catalogs, BASE scenario. Ideal to start a real project and import your drawings into it.'}
            </p>
          </section>

          {/* Enregistrer */}
          <section className="p-4 rounded-xl border studio-border studio-surface-alt space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
              <Save className="w-3.5 h-3.5 text-sky-500" />
              {fr ? 'Enregistrer le projet actuel' : 'Save the current project'}
              <span className="font-mono text-[10px] studio-ink-muted font-normal truncate">— {project.name}{project.isDemoData ? ` · ${fr ? 'DÉMO' : 'DEMO'}` : ''}</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
                className="studio-input flex-1 min-w-40 px-3 py-2"
                aria-label={fr ? 'Nom de la copie enregistrée' : 'Saved copy name'}
              />
              <button type="button" onClick={handleSave} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border studio-border studio-surface text-xs font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer whitespace-nowrap">
                <Save className="w-3.5 h-3.5" />
                {fr ? 'Bibliothèque locale' : 'Local library'}
              </button>
              <button type="button" onClick={handleExportFile} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border studio-border studio-surface text-xs font-semibold studio-ink hover:border-[var(--accent)] cursor-pointer whitespace-nowrap">
                <FileJson className="w-3.5 h-3.5" />
                {fr ? 'Fichier .json' : '.json file'}
              </button>
            </div>
            <p className="text-[10.5px] studio-ink-muted">
              {fr
                ? 'L’autosauvegarde navigateur est toujours active (projet restauré au rechargement). La bibliothèque locale et le fichier .json sont des copies nommées et durables.'
                : 'Browser autosave is always on (project restored on reload). The local library and .json file are named, durable copies.'}
            </p>
          </section>

          {/* Ouvrir depuis la bibliothèque */}
          <section className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold studio-ink">
              <FolderOpen className="w-3.5 h-3.5 text-sky-500" />
              {fr ? `Bibliothèque locale (${library.length})` : `Local library (${library.length})`}
            </div>
            {library.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed studio-border text-[11px] studio-ink-muted text-center">
                {fr ? 'Aucun projet enregistré localement pour le moment.' : 'No locally saved projects yet.'}
              </div>
            ) : (
              <div className="rounded-xl border studio-border divide-y studio-border overflow-hidden">
                {library.map((entry) => (
                  <div key={entry.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 studio-surface">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold studio-ink truncate">
                        {entry.name}
                        {entry.isDemoData && <span className="ml-2 text-[9.5px] font-mono text-amber-600 dark:text-amber-400">{fr ? 'DÉMO' : 'DEMO'}</span>}
                      </div>
                      <div className="text-[10px] font-mono studio-ink-muted tabular-nums">
                        {new Date(entry.savedAt).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US')} · {entry.levelCount} niv. · {entry.zoneCount} zones
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {confirmDeleteId === entry.id ? (
                        <>
                          <button type="button" onClick={() => handleDelete(entry)} className="px-2 py-1 rounded bg-red-600 text-white text-[10.5px] font-semibold cursor-pointer">
                            {fr ? 'Confirmer la suppression' : 'Confirm delete'}
                          </button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} className="px-2 py-1 rounded border studio-border text-[10.5px] studio-ink-2 cursor-pointer">
                            {fr ? 'Non' : 'No'}
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" onClick={() => handleOpenLibraryEntry(entry)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-600 text-white text-[10.5px] font-semibold hover:bg-sky-700 cursor-pointer">
                            <FolderOpen className="w-3 h-3" />
                            {fr ? 'Ouvrir' : 'Open'}
                          </button>
                          <button type="button" onClick={() => setConfirmDeleteId(entry.id)} title={fr ? 'Supprimer de la bibliothèque locale' : 'Remove from local library'} className="p-1.5 rounded hover:bg-red-500/10 text-red-500 cursor-pointer">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <label className="block border-2 border-dashed studio-border-strong rounded-xl p-4 text-center hover:border-sky-500/60 hover:bg-sky-500/5 transition-colors cursor-pointer">
              <input type="file" accept=".json,application/json" onChange={handleOpenFile} className="sr-only" />
              <FileJson className="w-5 h-5 mx-auto text-sky-500 mb-1.5" />
              <div className="text-xs font-semibold studio-ink">
                {fr ? 'Ouvrir un fichier projet (.json v2.0)…' : 'Open a project file (.json v2.0)…'}
              </div>
              <div className="text-[10px] studio-ink-muted mt-0.5">
                {fr ? 'Fichiers exportés depuis cette application ou un autre poste.' : 'Files exported from this app or another workstation.'}
              </div>
            </label>
          </section>
        </div>

        <div className="px-5 py-3.5 border-t studio-border flex items-center justify-end studio-surface-alt">
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-lg border studio-border text-xs font-medium studio-ink-2 hover:bg-slate-500/10 cursor-pointer">
            {fr ? 'Fermer' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
