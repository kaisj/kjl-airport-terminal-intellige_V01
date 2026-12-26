import React, { useState } from 'react';
import {
  ArrowDown, ArrowUp, Building2, Check, FileText, FileUp, FolderKanban,
  Play, PlugZap, Plus, Radio, RefreshCw, Sparkles, Terminal, Trash2,
} from 'lucide-react';
import { ACAD_RELEASES } from '../../bridge/acadMatrix';
import { BridgeSequenceCard } from '../BridgeSequenceCard';
import {
  probeAutoCadBridge,
  type BridgeHealthResponse,
  type BridgeSnapshot,
  type InstalledCadVersion,
  type LiveCadSession,
} from '../../services/bridgeClient';
import type { AirportProject, AppLanguage, Level } from '../../schema/types';

interface PlansManagerViewProps {
  project: AirportProject;
  activeLevelId: string;
  onSelectLevel: (id: string) => void;
  onAddLevel: (lv: Level) => void;
  onUpdateLevel: (id: string, patch: Partial<Level>) => void;
  onDeleteLevel: (id: string) => void;
  onOpenDxfWizard: () => void;
  bridgeConnected: boolean;
  onBridgeStatusChange: (connected: boolean) => void;
  bridgeSnapshot: BridgeSnapshot | null;
  wsConnected: boolean;
  latencyMs: number | null;
  scanning: boolean;
  launchingId: string | null;
  onScanBridge: () => void;
  onRunSequence: () => void;
  onToggleAutoScan: (enabled: boolean) => void;
  onToggleSimulation: (enabled: boolean) => void;
  onSwitchSession: (session: LiveCadSession, documentName?: string) => void;
  onLaunchVersion: (version: InstalledCadVersion) => void;
  onSimulateCadToApp: () => void;
  lang: AppLanguage;
}

export function PlansManagerView({
  project, activeLevelId, onSelectLevel, onAddLevel, onUpdateLevel, onDeleteLevel,
  onOpenDxfWizard, bridgeConnected, onBridgeStatusChange,
  bridgeSnapshot, wsConnected, latencyMs, scanning, launchingId,
  onScanBridge, onRunSequence, onToggleAutoScan, onToggleSimulation, onSwitchSession, onLaunchVersion, onSimulateCadToApp,
  lang,
}: PlansManagerViewProps) {
  const [bridgeUrl, setBridgeUrl] = useState('http://127.0.0.1:5080');
  const [bridgeToken, setBridgeToken] = useState('');
  const [bridgeMsg, setBridgeMsg] = useState<string | null>(null);
  const [bridgeInfo, setBridgeInfo] = useState<BridgeHealthResponse | null>(null);
  const [probing, setProbing] = useState(false);

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newElev, setNewElev] = useState('12');

  const handleProbe = async () => {
    setProbing(true);
    setBridgeMsg(null);
    const res = await probeAutoCadBridge(bridgeUrl, bridgeToken);
    onBridgeStatusChange(res.connected);
    setBridgeInfo(res.health ?? null);
    setBridgeMsg(
      res.connected
        ? `Connecté à AutoCAD (${res.health?.autocadVersion ?? res.health?.target ?? 'Bridge actif'})`
        : (res.error ?? 'Échec connexion')
    );
    setProbing(false);
  };

  const sortedLevels = [...project.levels].sort((a, b) => a.order - b.order);

  const handleCreateLevel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCode.trim() || !newName.trim()) return;
    const maxOrder = sortedLevels.reduce((m, l) => Math.max(m, l.order), 0);
    const palette = ['#6366F1', '#EC4899', '#14B8A6', '#F59E0B', '#0EA5E9'];
    onAddLevel({
      id: `lvl-${Date.now().toString(36)}`,
      code: newCode.trim().toUpperCase(),
      name: newName.trim(),
      elevationMeters: Number(newElev) || 0,
      order: maxOrder + 1,
      drawingIds: [],
      originOffset: { x: 0, y: 0 },
      colorHex: palette[sortedLevels.length % palette.length],
      visible: true,
    });
    setNewCode('');
    setNewName('');
  };

  const sessions = bridgeSnapshot?.sessions ?? [];
  const installed = bridgeSnapshot?.installedVersions ?? [];
  const events = bridgeSnapshot?.events ?? [];

  return (
    <div className="kjl-view-enter flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-7xl mx-auto space-y-5">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-display text-xl font-bold studio-ink flex items-center gap-2">
              <FolderKanban className="w-5 h-5" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Bridge AutoCAD Studio, Plans & Multi-Niveaux' : 'AutoCAD Bridge Studio, Plans & Levels'}
            </h1>
            <p className="text-xs studio-ink-muted mt-1">
              {lang === 'fr'
                ? `Serveur unifié lancé avec npm run dev sur le port dynamique :${bridgeSnapshot?.serverPort ?? '3000'} (REST + WebSocket /ws/bridge).`
                : `Unified server launched with npm run dev on dynamic port :${bridgeSnapshot?.serverPort ?? '3000'} (REST + WebSocket /ws/bridge).`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onScanBridge}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border studio-border studio-surface text-xs font-medium studio-ink hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              {lang === 'fr' ? 'Scanner les variantes' : 'Scan variants'}
            </button>
            <button
              type="button"
              onClick={onOpenDxfWizard}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <FileUp className="w-4 h-4" />
              {lang === 'fr' ? 'Assistant DXF / JSON' : 'DXF / JSON Wizard'}
            </button>
          </div>
        </div>

        <BridgeSequenceCard
          sequence={bridgeSnapshot?.sequence}
          wsConnected={wsConnected}
          latencyMs={latencyMs}
          autoScanEnabled={Boolean(bridgeSnapshot?.autoScanEnabled)}
          autoScanIntervalSec={bridgeSnapshot?.autoScanIntervalSec ?? 12}
          serverPort={bridgeSnapshot?.serverPort}
          onRunSequence={onRunSequence}
          onToggleAutoScan={onToggleAutoScan}
          lang={lang}
        />

        {/* Dynamic Hub + Live Multi-Version Control */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
          <div className="xl:col-span-2 rounded-xl border studio-border studio-surface p-5 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <PlugZap className="w-4 h-4" style={{ color: bridgeConnected || wsConnected ? '#10B981' : 'var(--ink-muted)' }} />
                <h2 className="font-display text-sm font-bold studio-ink">
                  {lang === 'fr' ? 'Hub Bridge temps réel & Basculement multi-versions' : 'Real-Time Bridge Hub & Multi-Version Switcher'}
                </h2>
              </div>
              <span className="text-[11px] font-mono studio-ink-muted tabular-nums">
                WS {wsConnected ? 'connecté' : 'hors ligne'} · OS: {bridgeSnapshot?.hostOs ?? 'web'} · Port :{bridgeSnapshot?.serverPort ?? '3000'}
              </span>
            </div>

            {/* Demo Simulation Switch when not on Windows */}
            {(!bridgeSnapshot?.isWindows || sessions.every((s) => s.isSimulated)) && (
              <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/8 flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="text-xs font-semibold studio-ink flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    {lang === 'fr' ? 'Mode DEMO SIMULATION (Multi-AutoCAD)' : 'DEMO SIMULATION Mode (Multi-AutoCAD)'}
                  </div>
                  <p className="text-[11px] studio-ink-muted mt-0.5">
                    {lang === 'fr'
                      ? 'Environnement non-Windows détecté : activez ce mode clairement identifié pour tester le lancement, le basculement temps réel entre AutoCAD 2024–2027 et la synchronisation bidirectionnelle.'
                      : 'Non-Windows host detected: enable this clearly labeled mode to test launching and bi-directional switching between AutoCAD 2024–2027.'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {bridgeSnapshot?.simulationMode && (
                    <button
                      type="button"
                      onClick={onSimulateCadToApp}
                      className="px-2.5 py-1.5 rounded-lg border studio-border studio-surface text-[11px] font-medium studio-ink hover:border-amber-500/50 cursor-pointer"
                    >
                      {lang === 'fr' ? 'Simuler CAD → App' : 'Simulate CAD → App'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleSimulation(!bridgeSnapshot?.simulationMode)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      bridgeSnapshot?.simulationMode
                        ? 'bg-amber-600 text-white hover:bg-amber-700'
                        : 'border studio-border studio-surface studio-ink hover:border-amber-500/50'
                    }`}
                  >
                    {bridgeSnapshot?.simulationMode ? (lang === 'fr' ? 'Désactiver DEMO' : 'Disable DEMO') : (lang === 'fr' ? 'Activer DEMO' : 'Enable DEMO')}
                  </button>
                </div>
              </div>
            )}

            {/* Sessions & Installed Variants */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-2">
                <div className="text-[11px] font-semibold studio-ink-muted">
                  {lang === 'fr' ? `Sessions actives (${sessions.length})` : `Active sessions (${sessions.length})`}
                </div>
                {sessions.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed studio-border text-xs studio-ink-muted text-center">
                    {lang === 'fr' ? 'Aucune session connectée.' : 'No active sessions.'}
                  </div>
                ) : (
                  sessions.map((s) => {
                    const active = s.id === bridgeSnapshot?.activeSessionId;
                    return (
                      <div key={s.id} className={`p-3 rounded-lg border space-y-2 ${active ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'studio-border studio-surface-alt'}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold studio-ink truncate">
                              {s.target} {s.isSimulated && <span className="text-[10px] font-mono text-amber-600 dark:text-amber-400">DEMO</span>}
                            </div>
                            <div className="text-[10px] font-mono studio-ink-muted">:{s.port} · {s.runtime} · {s.safetyMode}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onSwitchSession(s)}
                            className={`px-2 py-1 rounded text-[10.5px] font-semibold cursor-pointer ${active ? 'studio-ink' : 'border studio-border studio-surface studio-ink'}`}
                          >
                            {active ? <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} /> : (lang === 'fr' ? 'Activer' : 'Focus')}
                          </button>
                        </div>
                        <div className="space-y-1">
                          {s.documents.map((d) => (
                            <button
                              key={d.name}
                              type="button"
                              onClick={() => onSwitchSession(s, d.name)}
                              className={`w-full flex items-center justify-between px-2 py-1 rounded text-[10.5px] font-mono cursor-pointer ${
                                active && bridgeSnapshot?.activeDocument === d.name
                                  ? 'bg-white/75 dark:bg-white/10 studio-ink font-semibold'
                                  : 'studio-ink-2 hover:bg-slate-500/10'
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5 truncate">
                                <FileText className="w-3 h-3 opacity-70 shrink-0" />
                                <span className="truncate">{d.name}</span>
                              </span>
                              {d.entityCount && <span className="opacity-70 shrink-0">{d.entityCount} ent.</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold studio-ink-muted">
                  {lang === 'fr' ? `Variantes installées (${installed.length})` : `Installed variants (${installed.length})`}
                </div>
                {installed.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed studio-border text-xs studio-ink-muted text-center">
                    {lang === 'fr' ? 'Scan matériel natif disponible sous Windows.' : 'Native registry scan runs on Windows hosts.'}
                  </div>
                ) : (
                  installed.map((v) => (
                    <div key={v.id} className="p-3 rounded-lg border studio-border studio-surface-alt flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold studio-ink truncate">{v.variant}</div>
                        <div className="text-[10px] font-mono studio-ink-muted">
                          {v.series} · {v.tfm} · {v.bundleDeployed ? 'Bundle OK' : 'Non déployé'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onLaunchVersion(v)}
                        disabled={launchingId === v.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50 shrink-0"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        <Play className="w-3 h-3 fill-current" />
                        {lang === 'fr' ? 'Lancer' : 'Launch'}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Direct Custom Loopback Probe */}
            <div className="pt-2 border-t studio-border space-y-2">
              <div className="text-[11px] font-semibold studio-ink-muted">
                {lang === 'fr' ? 'Sonde manuelle C#/.NET (Loopback local)' : 'Manual C#/.NET Loopback Probe'}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <input value={bridgeUrl} onChange={(e) => setBridgeUrl(e.target.value)} className="studio-input px-3 py-2 font-mono" placeholder="http://127.0.0.1:5080" />
                <input value={bridgeToken} onChange={(e) => setBridgeToken(e.target.value)} type="password" className="studio-input px-3 py-2 font-mono" placeholder="Bearer Token (STARTDASHBOARD)" />
                <button type="button" onClick={handleProbe} disabled={probing} className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-sky-600 text-white text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer">
                  {probing ? 'Test en cours...' : (lang === 'fr' ? 'Sonder ce port' : 'Probe port')}
                </button>
              </div>
              {bridgeMsg && (
                <div className={`p-2.5 rounded-lg border text-xs ${bridgeConnected ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'}`}>
                  {bridgeMsg}
                  {bridgeInfo?.activeDocument && <span className="ml-2 font-mono">DWG: {bridgeInfo.activeDocument}</span>}
                </div>
              )}
            </div>
          </div>

          {/* Live Bi-Directional Event Log */}
          <div className="rounded-xl border studio-border studio-surface p-5 flex flex-col gap-3 max-h-[460px]">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-1.5">
                <Radio className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                {lang === 'fr' ? 'Journal WebSocket temps réel' : 'Live WebSocket Log'}
              </h2>
              <span className="text-[10.5px] font-mono studio-ink-muted tabular-nums">{events.length}</span>
            </div>
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {events.length === 0 ? (
                <div className="text-xs studio-ink-muted py-8 text-center">
                  {lang === 'fr' ? 'En attente d’événements...' : 'Waiting for events...'}
                </div>
              ) : (
                events.map((ev) => (
                  <div key={ev.id} className="p-2 rounded-lg studio-surface-alt border studio-border text-[10.5px]">
                    <div className="flex items-center justify-between font-mono text-[10px] studio-ink-muted">
                      <span>{ev.direction}</span>
                      <span className="tabular-nums">{new Date(ev.timestamp).toLocaleTimeString('fr-FR')}</span>
                    </div>
                    <div className="studio-ink mt-0.5 leading-snug">{ev.summary}</div>
                  </div>
                ))
              )}
            </div>
            <div className="p-2.5 rounded-lg studio-surface-alt border studio-border text-[10.5px] font-mono studio-ink-muted flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">autocad-bridge/ · scripts/deploy-bridge.bat</span>
            </div>
          </div>
        </div>

        {/* AutoCAD Release Compatibility Matrix */}
        <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
          <h2 className="font-display text-sm font-bold studio-ink">
            {lang === 'fr' ? 'Matrice de compatibilité AutoCAD C#/.NET (2015–2027)' : 'AutoCAD C#/.NET Compatibility Matrix (2015–2027)'}
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b studio-border text-[10.5px] studio-ink-muted">
                <tr>
                  <th className="text-left py-2 px-2 font-semibold">Version</th>
                  <th className="text-left py-2 px-2 font-semibold">Série</th>
                  <th className="text-left py-2 px-2 font-semibold">Cible TFM</th>
                  <th className="text-left py-2 px-2 font-semibold">Format DWG</th>
                  <th className="text-left py-2 px-2 font-semibold">Notes techniques</th>
                </tr>
              </thead>
              <tbody className="divide-y studio-border">
                {ACAD_RELEASES.map((r) => (
                  <tr key={r.year} className="hover:bg-slate-500/5">
                    <td className="py-2 px-2 font-mono font-semibold studio-ink whitespace-nowrap">AutoCAD {r.year}</td>
                    <td className="py-2 px-2 font-mono studio-ink-2 whitespace-nowrap">{r.series}</td>
                    <td className="py-2 px-2 font-mono studio-ink-2 whitespace-nowrap">{r.tfm}</td>
                    <td className="py-2 px-2 font-mono studio-ink-muted whitespace-nowrap">{r.dwgFormat}</td>
                    <td className="py-2 px-2 studio-ink-muted">{r.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Flexible Multi-Level Manager */}
        <div className="rounded-xl border studio-border studio-surface p-5 space-y-4">
          <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
            <Building2 className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            {lang === 'fr' ? 'Gestion flexible des Niveaux / Étages' : 'Flexible Multi-Floor Manager'}
          </h2>
          <div className="divide-y studio-border border studio-border rounded-lg overflow-hidden">
            {sortedLevels.map((lv, idx) => (
              <div key={lv.id} className={`px-4 py-3 flex items-center justify-between gap-3 flex-wrap ${lv.id === activeLevelId ? 'bg-[var(--accent-soft)]' : 'studio-surface'}`}>
                <div className="flex items-center gap-3 min-w-0">
                  <input type="color" value={lv.colorHex} onChange={(e) => onUpdateLevel(lv.id, { colorHex: e.target.value })} className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent" />
                  <input value={lv.code} onChange={(e) => onUpdateLevel(lv.id, { code: e.target.value })} className="studio-input w-20 px-2 py-1 font-mono font-bold" />
                  <input value={lv.name} onChange={(e) => onUpdateLevel(lv.id, { name: e.target.value })} className="studio-input w-56 px-2.5 py-1" />
                  <label className="text-[11px] studio-ink-muted inline-flex items-center gap-1 font-mono">
                    Z=
                    <input type="number" step="0.5" value={lv.elevationMeters} onChange={(e) => onUpdateLevel(lv.id, { elevationMeters: Number(e.target.value) })} className="studio-input w-16 px-1.5 py-1 font-mono" />
                    m
                  </label>
                </div>
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={() => onSelectLevel(lv.id)} className="px-2.5 py-1 rounded-md border studio-border text-[10.5px] font-medium studio-ink hover:border-[var(--accent)] cursor-pointer">
                    {lang === 'fr' ? 'Afficher' : 'View'}
                  </button>
                  <button type="button" disabled={idx === 0} onClick={() => { const prev = sortedLevels[idx - 1]; onUpdateLevel(lv.id, { order: prev.order }); onUpdateLevel(prev.id, { order: lv.order }); }} className="p-1 rounded hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer">
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" disabled={idx === sortedLevels.length - 1} onClick={() => { const next = sortedLevels[idx + 1]; onUpdateLevel(lv.id, { order: next.order }); onUpdateLevel(next.id, { order: lv.order }); }} className="p-1 rounded hover:bg-slate-500/10 disabled:opacity-30 cursor-pointer">
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" disabled={sortedLevels.length <= 1} onClick={() => onDeleteLevel(lv.id)} className="p-1 rounded hover:bg-red-500/10 text-red-500 disabled:opacity-30 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <form onSubmit={handleCreateLevel} className="grid grid-cols-1 md:grid-cols-4 gap-2 pt-1">
            <input value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Code (ex. L2)" className="studio-input px-3 py-1.5 font-mono" />
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nom (ex. Mezzanine / Bureaux)" className="studio-input px-3 py-1.5" />
            <input value={newElev} onChange={(e) => setNewElev(e.target.value)} type="number" step="0.5" placeholder="Altitude (m)" className="studio-input px-3 py-1.5 font-mono" />
            <button type="submit" className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer" style={{ backgroundColor: 'var(--accent)' }}>
              <Plus className="w-3.5 h-3.5" /> {lang === 'fr' ? 'Ajouter un niveau' : 'Add level'}
            </button>
          </form>
        </div>

        {/* Registered Drawings */}
        <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
          <h2 className="font-display text-sm font-bold studio-ink">{lang === 'fr' ? 'Références de plans enregistrées' : 'Registered Drawings'}</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b studio-border text-[10.5px] studio-ink-muted">
                <tr>
                  <th className="text-left py-2 px-2 font-semibold">Fichier</th>
                  <th className="text-left py-2 px-2 font-semibold">Source</th>
                  <th className="text-left py-2 px-2 font-semibold">Unités</th>
                  <th className="text-left py-2 px-2 font-semibold">Système</th>
                  <th className="text-right py-2 px-2 font-semibold">Révision</th>
                </tr>
              </thead>
              <tbody className="divide-y studio-border">
                {project.drawings.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 px-2 font-mono font-semibold studio-ink">{d.fileName}</td>
                    <td className="py-2 px-2 font-mono studio-ink-2 text-[11px]">{d.sourceType}</td>
                    <td className="py-2 px-2 font-mono studio-ink-2">{d.units} (×{d.unitToMetersFactor})</td>
                    <td className="py-2 px-2 font-mono studio-ink-muted">{d.coordinateFrame.targetSystem}</td>
                    <td className="py-2 px-2 text-right font-mono studio-ink-2 tabular-nums">Rev {d.revision}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
