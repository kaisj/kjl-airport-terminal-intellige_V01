import { useEffect, useRef, useState } from 'react';
import {
  Check, ChevronDown, FileText, Layers, Play, PlugZap, Radio, RefreshCw, Sparkles, Terminal,
} from 'lucide-react';
import type {
  BridgeSnapshot,
  InstalledCadVersion,
  LiveCadSession,
} from '../services/bridgeClient';
import type { AppLanguage } from '../schema/types';

interface CadSessionSwitcherProps {
  snapshot: BridgeSnapshot | null;
  wsConnected: boolean;
  scanning: boolean;
  switchingId: string | null;
  launchingId: string | null;
  onScan: () => void;
  onToggleSimulation: (enabled: boolean) => void;
  onSwitchSession: (session: LiveCadSession, documentName?: string) => void;
  onLaunchVersion: (version: InstalledCadVersion) => void;
  onOpenPlansManager: () => void;
  onSimulateCadToApp: () => void;
  lang: AppLanguage;
}

export function CadSessionSwitcher({
  snapshot,
  wsConnected,
  scanning,
  switchingId,
  launchingId,
  onScan,
  onToggleSimulation,
  onSwitchSession,
  onLaunchVersion,
  onOpenPlansManager,
  onSimulateCadToApp,
  lang,
}: CadSessionSwitcherProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const sessions = snapshot?.sessions ?? [];
  const activeSession = sessions.find((s) => s.id === snapshot?.activeSessionId) ?? null;
  const installed = snapshot?.installedVersions ?? [];
  const unbridged = snapshot?.unbridgedProcesses ?? [];
  const isLiveReal = activeSession !== null && !activeSession.isSimulated;
  const isSim = Boolean(snapshot?.simulationMode && activeSession?.isSimulated);

  const labelText = activeSession
    ? `${activeSession.variant} ${activeSession.year}`
    : wsConnected
      ? (lang === 'fr' ? 'Bridge prêt' : 'Bridge ready')
      : (lang === 'fr' ? 'CAD hors ligne' : 'CAD offline');

  return (
    <div ref={ref} className="relative" data-tour="cad-switcher">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          isLiveReal
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
            : isSim
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
              : 'kjl-glow-hover kjl-bevel-btn studio-border studio-surface-alt studio-ink hover:border-[var(--accent)]'
        }`}
        title={
          isLiveReal
            ? 'AutoCAD réel connecté via bridge WebSocket'
            : isSim
              ? 'Mode DEMO SIMULATION actif (sessions fictives)'
              : `Hub bridge local port ${snapshot?.serverPort ?? 'dynamique'}`
        }
      >
        <PlugZap className="w-3.5 h-3.5 shrink-0" />
        <span className="max-w-[140px] truncate">{labelText}</span>
        {isSim && <span className="text-[10px] font-mono opacity-80">DEMO</span>}
        <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
      </button>

      {open && (
        <div className="kjl-popover-in kjl-bevel absolute right-0 mt-2 w-[360px] max-w-[92vw] rounded-2xl border studio-border studio-surface shadow-2xl z-[70] overflow-hidden">
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b studio-border studio-surface-alt flex items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold studio-ink flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                {lang === 'fr' ? 'Bridge AutoCAD temps réel' : 'Real-Time AutoCAD Bridge'}
              </div>
              <div className="text-[10.5px] font-mono studio-ink-muted tabular-nums">
                Port :{snapshot?.serverPort ?? '—'} · WS {wsConnected ? 'connecté' : 'reconnexion'} · {snapshot?.hostOs ?? 'web'}
              </div>
            </div>
            <button
              type="button"
              onClick={onScan}
              disabled={scanning}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border studio-border studio-surface text-[11px] font-medium studio-ink hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${scanning ? 'animate-spin' : ''}`} />
              {lang === 'fr' ? 'Scanner' : 'Scan'}
            </button>
          </div>

          <div className="max-h-[380px] overflow-y-auto p-2.5 space-y-3">
            {/* Simulation Mode Switch (honest toggle for Linux / preview testing) */}
            {(!snapshot?.isWindows || sessions.every((s) => s.isSimulated)) && (
              <div className="p-2.5 rounded-lg border border-amber-500/25 bg-amber-500/8 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold studio-ink flex items-center gap-1">
                    <Sparkles className="w-3 h-3 text-amber-500 shrink-0" />
                    {lang === 'fr' ? 'Simulation multi-versions (DEMO)' : 'Multi-version simulation (DEMO)'}
                  </div>
                  <div className="text-[10px] studio-ink-muted leading-snug">
                    {lang === 'fr'
                      ? 'Teste le basculement temps réel sans AutoCAD Windows.'
                      : 'Test live switching without Windows AutoCAD.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onToggleSimulation(!snapshot?.simulationMode)}
                  className={`px-2.5 py-1 rounded-md text-[10.5px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    snapshot?.simulationMode
                      ? 'bg-amber-600 text-white hover:bg-amber-700'
                      : 'border studio-border studio-surface studio-ink hover:border-amber-500/50'
                  }`}
                >
                  {snapshot?.simulationMode ? (lang === 'fr' ? 'Désactiver' : 'Disable') : (lang === 'fr' ? 'Activer' : 'Enable')}
                </button>
              </div>
            )}

            {/* Active / Connected Bridged Sessions */}
            <div className="space-y-1.5">
              <div className="px-1 text-[10.5px] font-semibold studio-ink-muted">
                {lang === 'fr' ? `Sessions connectées (${sessions.length})` : `Connected sessions (${sessions.length})`}
              </div>
              {sessions.length === 0 ? (
                <div className="px-3 py-3 rounded-lg border border-dashed studio-border text-center text-[11px] studio-ink-muted">
                  {lang === 'fr'
                    ? 'Aucune instance AutoCAD bridgée détectée sur 127.0.0.1.'
                    : 'No bridged AutoCAD instance detected on 127.0.0.1.'}
                </div>
              ) : (
                sessions.map((s) => {
                  const isActive = s.id === snapshot?.activeSessionId;
                  return (
                    <div
                      key={s.id}
                      className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
                        isActive ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'studio-border studio-surface-alt'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSwitchSession(s)}
                        disabled={switchingId === s.id}
                        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold studio-ink flex items-center gap-1.5">
                            <span className="truncate">{s.target}</span>
                            {s.isSimulated && <span className="text-[9.5px] font-mono text-amber-600 dark:text-amber-400">DEMO</span>}
                          </div>
                          <div className="text-[10px] font-mono studio-ink-muted tabular-nums">
                            Port :{s.port} · {s.runtime} · {s.safetyMode}
                          </div>
                        </div>
                        {isActive ? (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                        ) : (
                          <span className="text-[10px] font-medium studio-ink-muted hover:studio-ink shrink-0">
                            {lang === 'fr' ? 'Activer' : 'Switch'}
                          </span>
                        )}
                      </button>

                      {s.documents.length > 0 && (
                        <div className="pl-2 border-l studio-border space-y-0.5">
                          {s.documents.map((doc) => {
                            const docActive = isActive && snapshot?.activeDocument === doc.name;
                            return (
                              <button
                                key={doc.name}
                                type="button"
                                onClick={() => onSwitchSession(s, doc.name)}
                                className={`w-full flex items-center justify-between gap-2 px-1.5 py-1 rounded text-[11px] text-left cursor-pointer transition-colors ${
                                  docActive
                                    ? 'bg-white/70 dark:bg-white/10 font-semibold studio-ink'
                                    : 'studio-ink-2 hover:bg-slate-500/10'
                                }`}
                              >
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                  <FileText className="w-3 h-3 shrink-0 opacity-70" />
                                  <span className="truncate font-mono text-[10.5px]">{doc.name}</span>
                                </span>
                                {doc.units && (
                                  <span className="text-[9.5px] font-mono studio-ink-muted shrink-0">{doc.units}</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Unbridged running AutoCAD processes */}
            {unbridged.length > 0 && (
              <div className="space-y-1">
                <div className="px-1 text-[10.5px] font-semibold studio-ink-muted">
                  {lang === 'fr' ? 'Processus non bridgés' : 'Unbridged processes'}
                </div>
                {unbridged.map((p) => (
                  <div key={p.pid} className="px-2.5 py-1.5 rounded-lg border studio-border studio-surface-alt flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium studio-ink truncate">{p.windowTitle}</div>
                      <div className="text-[10px] font-mono studio-ink-muted">PID {p.pid} · {p.isLt ? 'AutoCAD LT' : 'AutoCAD'}</div>
                    </div>
                    <Terminal className="w-3.5 h-3.5 studio-ink-muted shrink-0" />
                  </div>
                ))}
              </div>
            )}

            {/* Installed Variants — Launch AutoCAD */}
            {installed.length > 0 && (
              <div className="space-y-1.5">
                <div className="px-1 text-[10.5px] font-semibold studio-ink-muted">
                  {lang === 'fr' ? 'Variantes détectées (Lancer depuis l’UI)' : 'Detected variants (Launch from UI)'}
                </div>
                <div className="space-y-1">
                  {installed.map((v) => (
                    <div key={v.id} className="px-2.5 py-1.5 rounded-lg border studio-border flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-medium studio-ink truncate">{v.variant}</div>
                        <div className="text-[10px] font-mono studio-ink-muted">{v.series} · {v.tfm}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onLaunchVersion(v)}
                        disabled={launchingId === v.id}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-semibold text-white cursor-pointer disabled:opacity-50 shrink-0"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        <Play className="w-2.5 h-2.5 fill-current" />
                        {lang === 'fr' ? 'Lancer' : 'Launch'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Footer actions */}
          <div className="px-3 py-2 border-t studio-border studio-surface-alt flex items-center justify-between gap-2">
            {isSim ? (
              <button
                type="button"
                onClick={onSimulateCadToApp}
                className="text-[11px] font-medium studio-ink-2 hover:studio-ink cursor-pointer"
              >
                {lang === 'fr' ? 'Simuler événement CAD → App' : 'Simulate CAD → App event'}
              </button>
            ) : (
              <span className="text-[10.5px] studio-ink-muted">
                {lang === 'fr' ? 'Loopback sécurisé' : 'Secure loopback'}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                onOpenPlansManager();
                setOpen(false);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              <Layers className="w-3 h-3" />
              {lang === 'fr' ? 'Ouvrir Bridge Studio' : 'Open Bridge Studio'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
