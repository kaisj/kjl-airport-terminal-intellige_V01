import {
  CheckCircle2, Circle, Loader2, Play, Radio, RefreshCw, SkipForward, XCircle,
} from 'lucide-react';
import type { BridgeLaunchSequence, SequenceStepStatus } from '../services/bridgeClient';
import type { AppLanguage } from '../schema/types';
import { HelpTip } from './HelpTip';

interface BridgeSequenceCardProps {
  sequence?: BridgeLaunchSequence | null;
  wsConnected: boolean;
  latencyMs: number | null;
  autoScanEnabled: boolean;
  autoScanIntervalSec: number;
  serverPort?: number;
  onRunSequence: () => void;
  onToggleAutoScan: (enabled: boolean) => void;
  lang: AppLanguage;
}

function StepIcon({ status }: { status: SequenceStepStatus }) {
  switch (status) {
    case 'running':
      return <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: 'var(--accent)' }} />;
    case 'done':
      return <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />;
    case 'skipped':
      return <SkipForward className="w-4 h-4 text-amber-500 shrink-0" />;
    case 'error':
      return <XCircle className="w-4 h-4 text-red-500 shrink-0" />;
    default:
      return <Circle className="w-4 h-4 studio-ink-muted shrink-0" />;
  }
}

export function BridgeSequenceCard({
  sequence,
  wsConnected,
  latencyMs,
  autoScanEnabled,
  autoScanIntervalSec,
  serverPort,
  onRunSequence,
  onToggleAutoScan,
  lang,
}: BridgeSequenceCardProps) {
  const steps = sequence?.steps ?? [];
  const running = Boolean(sequence?.running);

  return (
    <div className="rounded-xl border studio-border studio-surface p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
            <Radio className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            {lang === 'fr' ? 'Séquence de lancement du Bridge AutoCAD' : 'AutoCAD Bridge Launch Sequence'}
            <HelpTip
              title={lang === 'fr' ? 'Pipeline de démarrage' : 'Startup pipeline'}
              body={
                lang === 'fr'
                  ? 'Orchestre automatiquement la détection OS, l’inventaire AutoCAD 2015–2027, la sonde des ports loopback (5080–5285), l’attachement de session et le handshake WebSocket.'
                  : 'Orchestrates OS checks, AutoCAD 2015–2027 registry inventory, loopback port scanning (5080–5285), session attach, and WebSocket handshake.'
              }
            />
          </h3>
          <p className="text-[11px] font-mono studio-ink-muted mt-0.5 tabular-nums">
            Port :{serverPort ?? '—'} · WS {wsConnected ? 'connecté' : 'hors ligne'}
            {latencyMs !== null && wsConnected ? ` · RTT ${latencyMs} ms` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onToggleAutoScan(!autoScanEnabled)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
              autoScanEnabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'studio-border studio-surface-alt studio-ink-2 hover:studio-ink'
            }`}
          >
            <RefreshCw className={`w-3 h-3 ${autoScanEnabled ? 'animate-spin' : ''}`} style={{ animationDuration: '4s' }} />
            {lang === 'fr'
              ? `Auto-scan ${autoScanEnabled ? `(${autoScanIntervalSec}s)` : 'OFF'}`
              : `Auto-scan ${autoScanEnabled ? `(${autoScanIntervalSec}s)` : 'OFF'}`}
          </button>

          <button
            type="button"
            onClick={onRunSequence}
            disabled={running}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            style={{ backgroundColor: 'var(--accent)' }}
          >
            <Play className="w-3 h-3 fill-current" />
            {running
              ? (lang === 'fr' ? 'Exécution…' : 'Running…')
              : (lang === 'fr' ? 'Lancer la séquence' : 'Run sequence')}
          </button>
        </div>
      </div>

      <ol className="space-y-2">
        {steps.map((step, i) => (
          <li
            key={step.id}
            className={`px-3 py-2.5 rounded-lg border flex items-center justify-between gap-3 transition-colors ${
              step.status === 'running'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'studio-border studio-surface-alt'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <StepIcon status={step.status} />
              <div className="min-w-0">
                <div className="text-xs font-semibold studio-ink truncate">
                  {i + 1}. {step.label}
                </div>
                {step.detail && (
                  <div className="text-[11px] studio-ink-muted truncate">{step.detail}</div>
                )}
              </div>
            </div>
            <div className="text-[10.5px] font-mono studio-ink-muted tabular-nums shrink-0 whitespace-nowrap">
              {step.durationMs !== undefined ? `${step.durationMs} ms` : step.status === 'running' ? '…' : step.status}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
