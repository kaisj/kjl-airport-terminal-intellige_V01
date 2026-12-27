import React, { useState } from 'react';
import {
  AlertTriangle, ArrowDown, ArrowUp, Building2, Check, Copy, ExternalLink,
  FileText, FileUp, FolderKanban, Layers, Play, PlugZap, Plus, Radio,
  RefreshCw, ShieldCheck, Sparkles, Terminal, Trash2,
} from 'lucide-react';
import {
  ACAD_RELEASES,
  BRIDGE_PORT_SPAN,
  DEFAULT_APP_ID,
  DEFAULT_AUTH_HEADER,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_BUNDLE_NAME,
  DEFAULT_COMMAND_GROUP,
  DEFAULT_COMMAND_PREFIX,
  DEFAULT_COMMANDS,
  DEFAULT_PRODUCT_CODE,
  DEFAULT_UPGRADE_CODE,
} from '../../bridge/acadMatrix';
import { BridgeSequenceCard } from '../BridgeSequenceCard';
import { BridgeTesterTab } from '../BridgeTesterTab';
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
  /** Bouton unique Import Drawing (DWG & DXF) — conversion DWG via le Bridge V01. */
  onImportDrawing: () => void;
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
  onFocusSession: (session: LiveCadSession) => void;
  onLaunchVersion: (version: InstalledCadVersion) => void;
  onSimulateCadToApp: () => void;
  lang: AppLanguage;
}

type StudioTab = 'hub' | 'tester' | 'deploy' | 'levels';

export function PlansManagerView({
  project, activeLevelId, onSelectLevel, onAddLevel, onUpdateLevel, onDeleteLevel,
  onImportDrawing, bridgeConnected, onBridgeStatusChange,
  bridgeSnapshot, wsConnected, latencyMs, scanning, launchingId,
  onScanBridge, onRunSequence, onToggleAutoScan, onToggleSimulation,
  onSwitchSession, onFocusSession, onLaunchVersion, onSimulateCadToApp,
  lang,
}: PlansManagerViewProps) {
  const [tab, setTab] = useState<StudioTab>('hub');
  const [bridgeUrl, setBridgeUrl] = useState(`http://127.0.0.1:${DEFAULT_BRIDGE_PORT}`);
  const [bridgeToken, setBridgeToken] = useState('');
  const [bridgeMsg, setBridgeMsg] = useState<string | null>(null);
  const [bridgeInfo, setBridgeInfo] = useState<BridgeHealthResponse | null>(null);
  const [probing, setProbing] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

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
        ? `Connecté (HMAC OK) à ${res.health?.target ?? res.health?.autocadVersion ?? DEFAULT_BUNDLE_NAME}`
        : (res.error ?? 'Échec connexion')
    );
    setProbing(false);
  };

  const copyCommand = (id: string, cmd: string) => {
    navigator.clipboard?.writeText(cmd).catch(() => { /* ignore */ });
    setCopiedCmd(id);
    window.setTimeout(() => setCopiedCmd(null), 1500);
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
  const conflicts = bridgeSnapshot?.conflicts ?? [];
  const installed = bridgeSnapshot?.installedVersions ?? [];
  const events = bridgeSnapshot?.events ?? [];
  const activeSession = sessions.find((s) => s.id === bridgeSnapshot?.activeSessionId) ?? sessions[0] ?? null;
  const basePort = bridgeSnapshot?.basePort ?? DEFAULT_BRIDGE_PORT;
  const portSpan = bridgeSnapshot?.portSpan ?? BRIDGE_PORT_SPAN;
  const endPort = basePort + portSpan - 1;
  const authHeader = bridgeSnapshot?.authHeader ?? DEFAULT_AUTH_HEADER;

  const tabs: Array<{ id: StudioTab; label: string; icon: React.ReactNode }> = [
    { id: 'hub', label: lang === 'fr' ? 'Hub & Sessions' : 'Hub & Sessions', icon: <PlugZap className="w-3.5 h-3.5" /> },
    { id: 'tester', label: lang === 'fr' ? 'Testeur API v1' : 'API v1 Tester', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
    { id: 'deploy', label: lang === 'fr' ? 'Déploiement & Matrice' : 'Deploy & Matrix', icon: <Terminal className="w-3.5 h-3.5" /> },
    { id: 'levels', label: lang === 'fr' ? 'Niveaux & Plans' : 'Levels & Plans', icon: <Layers className="w-3.5 h-3.5" /> },
  ];

  const deployCommands = [
    {
      id: 'ps',
      label: lang === 'fr' ? 'Compilation + 10 Gates + Déploiement Windows' : 'Build + 10 Gates + Deploy (Windows)',
      cmd: `.\\scripts\\Build-Verify-Deploy-Bridge.ps1 -Targets "2024,2025,2026,2027" -Strategy Family -SdkMode Hybrid -Configuration Release -Scope User -Port ${basePort}`,
    },
    {
      id: 'node',
      label: lang === 'fr' ? 'Orchestrateur CLI multi-OS (deploy-plugin.mjs)' : 'Cross-OS CLI Orchestrator (deploy-plugin.mjs)',
      cmd: `node scripts/deploy-plugin.mjs --targets 2026 --port ${basePort}`,
    },
    {
      id: 'tests',
      label: lang === 'fr' ? 'Tests C# TCP/HTTP autonomes (.Tests)' : 'Standalone C# TCP/HTTP Tests',
      cmd: 'node scripts/deploy-plugin.mjs --tests-only',
    },
    {
      id: 'live',
      label: lang === 'fr' ? 'Vérification HTTP réelle (12 sondes Python)' : 'Live HTTP Verification (12 Python probes)',
      cmd: `python backend/bridge_verifier.py --port ${basePort}`,
    },
  ];

  return (
    <div className="kjl-view-enter flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-7xl mx-auto space-y-5">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-display text-xl font-bold studio-ink flex items-center gap-2">
              <FolderKanban className="w-5 h-5" style={{ color: 'var(--accent)' }} />
              {lang === 'fr' ? 'Bridge AutoCAD Studio, Plans & Multi-Niveaux' : 'AutoCAD Bridge Studio, Plans & Levels'}
            </h1>
            <p className="text-xs studio-ink-muted mt-1 font-mono">
              {DEFAULT_BUNDLE_NAME} · {basePort}..{endPort} · {authHeader} · App :{bridgeSnapshot?.serverPort ?? '3000'}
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
              {lang === 'fr' ? 'Scanner' : 'Scan'}
            </button>
            {/* Seul bouton d'import de dessin du gestionnaire de plans :
                .dxf en direct, .dwg converti via le Bridge V01
                (document/open + export-dxf/DxfOut) puis même assistant. */}
            <button
              type="button"
              onClick={onImportDrawing}
              title={lang === 'fr' ? 'Importer un dessin DWG ou DXF (DWG converti via le Bridge AutoCAD)' : 'Import a DWG or DXF drawing (DWG converted via the AutoCAD Bridge)'}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <FileUp className="w-4 h-4" />
              Import Drawing (DWG &amp; DXF)
            </button>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex items-center gap-1.5 border-b studio-border overflow-x-auto">
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'studio-ink border-[var(--accent)]'
                    : 'studio-ink-muted border-transparent hover:studio-ink'
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: Hub & Sessions */}
        {tab === 'hub' && (
          <div className="space-y-5">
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

            {conflicts.length > 0 && (
              <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 space-y-2">
                <div className="text-xs font-bold text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {lang === 'fr' ? `Conflits détectés sur la plage ${basePort}..${endPort}` : `Port conflicts detected on ${basePort}..${endPort}`}
                </div>
                {conflicts.map((c) => (
                  <div key={c.port} className="text-[11px] font-mono text-red-700 dark:text-red-200">
                    :{c.port} — {c.reason}
                  </div>
                ))}
              </div>
            )}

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
                    WS {wsConnected ? 'connecté' : 'hors ligne'} · {basePort}..{endPort} · HMAC
                  </span>
                </div>

                {(!bridgeSnapshot?.isWindows || sessions.every((s) => s.isSimulated)) && (
                  <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/8 flex items-center justify-between gap-3 flex-wrap">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold studio-ink flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        {lang === 'fr' ? 'Mode DEMO SIMULATION (Multi-AutoCAD)' : 'DEMO SIMULATION Mode (Multi-AutoCAD)'}
                      </div>
                      <p className="text-[11px] studio-ink-muted mt-0.5">
                        {lang === 'fr'
                          ? 'Environnement non-Windows détecté : activez ce mode clairement identifié pour tester le basculement multi-versions, le focus fenêtre et les 31 endpoints API v1.'
                          : 'Non-Windows host detected: enable this labeled mode to test switching, window focus, and the 31 API v1 endpoints.'}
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

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold studio-ink-muted">
                      {lang === 'fr' ? `Sessions actives (${sessions.length})` : `Active sessions (${sessions.length})`}
                    </div>
                    {sessions.length === 0 ? (
                      <div className="p-4 rounded-lg border border-dashed studio-border text-xs studio-ink-muted text-center">
                        {lang === 'fr' ? `Aucune session sur ${basePort}..${endPort}.` : `No active sessions on ${basePort}..${endPort}.`}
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
                                <div className="text-[10px] font-mono studio-ink-muted">
                                  :{s.port} · PID {s.pid ?? '—'} · {s.proofVerified ? 'HMAC OK' : 'SIM'}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  title={lang === 'fr' ? 'Mettre la fenêtre AutoCAD au premier plan' : 'Focus AutoCAD window'}
                                  onClick={() => onFocusSession(s)}
                                  className="p-1.5 rounded border studio-border studio-surface studio-ink hover:border-[var(--accent)] cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSwitchSession(s)}
                                  className={`px-2 py-1 rounded text-[10.5px] font-semibold cursor-pointer ${active ? 'studio-ink' : 'border studio-border studio-surface studio-ink'}`}
                                >
                                  {active ? <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} /> : (lang === 'fr' ? 'Activer' : 'Select')}
                                </button>
                              </div>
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

                {/* Direct Manual Probe */}
                <div className="pt-2 border-t studio-border space-y-2">
                  <div className="text-[11px] font-semibold studio-ink-muted">
                    {lang === 'fr' ? `Sonde manuelle C#/.NET (${basePort}..${endPort})` : `Manual C#/.NET Loopback Probe (${basePort}..${endPort})`}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <input value={bridgeUrl} onChange={(e) => setBridgeUrl(e.target.value)} className="studio-input px-3 py-2 font-mono" placeholder={`http://127.0.0.1:${basePort}`} />
                    <input value={bridgeToken} onChange={(e) => setBridgeToken(e.target.value)} type="password" className="studio-input px-3 py-2 font-mono" placeholder={`${authHeader} (optionnel)`} />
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
              <div className="rounded-xl border studio-border studio-surface p-5 flex flex-col gap-3 max-h-[500px]">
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
                  <span className="truncate">autocad-bridge/ · scripts/deploy-plugin.mjs</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Interactive API v1 Tester */}
        {tab === 'tester' && (
          <BridgeTesterTab
            activeSession={activeSession}
            basePort={basePort}
            simulationMode={Boolean(bridgeSnapshot?.simulationMode)}
            lang={lang}
          />
        )}

        {/* TAB 3: Deployment Identity & 2015–2027 Matrix */}
        {tab === 'deploy' && (
          <div className="space-y-5">
            <div className="rounded-xl border studio-border studio-surface p-5 space-y-4">
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Identité unique du plugin (anti-conflit)' : 'Unique Plugin Identity (Anti-Conflict)'}
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {[
                  { k: 'Bundle / Service', v: bridgeSnapshot?.bundleName ?? DEFAULT_BUNDLE_NAME },
                  { k: 'App ID', v: bridgeSnapshot?.appId ?? DEFAULT_APP_ID },
                  { k: 'Auth Header', v: authHeader },
                  { k: 'Jeton local (masqué)', v: bridgeSnapshot?.tokenHint ?? '—' },
                  { k: 'Plage de ports', v: `127.0.0.1:${basePort}..${endPort} (span ${portSpan})` },
                  { k: 'Groupe / Préfixe', v: `${DEFAULT_COMMAND_GROUP} / ${DEFAULT_COMMAND_PREFIX}` },
                  { k: 'ProductCode', v: DEFAULT_PRODUCT_CODE },
                  { k: 'UpgradeCode', v: DEFAULT_UPGRADE_CODE },
                ].map((item) => (
                  <div key={item.k} className="p-3 rounded-lg studio-surface-alt border studio-border">
                    <div className="text-[10px] studio-ink-muted font-medium">{item.k}</div>
                    <div className="font-mono font-semibold studio-ink text-[11px] mt-1 break-all">{item.v}</div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 text-[10.5px] font-mono studio-ink-muted">
                <span>Commandes AutoCAD :</span>
                {DEFAULT_COMMANDS.map((cmd) => (
                  <span key={cmd} className="px-2 py-0.5 rounded studio-surface-alt border studio-border studio-ink">{cmd}</span>
                ))}
              </div>
            </div>

            <div className="rounded-xl border studio-border studio-surface p-5 space-y-3">
              <h2 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? 'Commandes de compilation, vérification & déploiement' : 'Build, Verify & Deploy Commands'}
              </h2>
              <div className="space-y-2.5">
                {deployCommands.map((d) => (
                  <div key={d.id} className="p-3 rounded-lg studio-surface-alt border studio-border space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold studio-ink">{d.label}</span>
                      <button
                        type="button"
                        onClick={() => copyCommand(d.id, d.cmd)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border studio-border studio-surface text-[10.5px] font-medium studio-ink hover:border-[var(--accent)] cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        {copiedCmd === d.id ? (lang === 'fr' ? 'Copié' : 'Copied') : (lang === 'fr' ? 'Copier' : 'Copy')}
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] studio-ink-muted overflow-x-auto whitespace-pre-wrap break-all">{d.cmd}</pre>
                  </div>
                ))}
              </div>
            </div>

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
                      <th className="text-left py-2 px-2 font-semibold">Famille / TFM</th>
                      <th className="text-left py-2 px-2 font-semibold">NuGet</th>
                      <th className="text-left py-2 px-2 font-semibold">Format DWG</th>
                      <th className="text-left py-2 px-2 font-semibold">Notes techniques</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y studio-border">
                    {ACAD_RELEASES.map((r) => (
                      <tr key={r.year} className="hover:bg-slate-500/5">
                        <td className="py-2 px-2 font-mono font-semibold studio-ink whitespace-nowrap">
                          AutoCAD {r.year}
                          {r.breakLabel && (
                            <span className="ml-2 text-[9.5px] font-mono text-amber-600 dark:text-amber-400">{r.breakLabel}</span>
                          )}
                        </td>
                        <td className="py-2 px-2 font-mono studio-ink-2 whitespace-nowrap">{r.series}</td>
                        <td className="py-2 px-2 font-mono studio-ink-2 whitespace-nowrap">{r.familyFolder} ({r.tfm})</td>
                        <td className="py-2 px-2 font-mono studio-ink-muted whitespace-nowrap">{r.nugetVersion}</td>
                        <td className="py-2 px-2 font-mono studio-ink-muted whitespace-nowrap">{r.dwgFormat}</td>
                        <td className="py-2 px-2 studio-ink-muted">{r.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: Levels & Registered Drawings */}
        {tab === 'levels' && (
          <div className="space-y-5">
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
        )}
      </div>
    </div>
  );
}
