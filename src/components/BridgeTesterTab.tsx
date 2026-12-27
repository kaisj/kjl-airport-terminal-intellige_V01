import React, { useMemo, useState } from 'react';
import {
  CheckCircle2, Copy, Loader2, Play, Send, ShieldCheck, XCircle,
} from 'lucide-react';
import {
  BRIDGE_ENDPOINTS,
  callBridgeProxy,
  runBridgeTestSuite,
  type BridgeEndpointSpec,
  type BridgeProxyResult,
  type BridgeSuiteProbe,
  type LiveCadSession,
} from '../services/bridgeClient';
import type { AppLanguage } from '../schema/types';

interface BridgeTesterTabProps {
  activeSession: LiveCadSession | null;
  basePort: number;
  simulationMode: boolean;
  lang: AppLanguage;
}

export function BridgeTesterTab({ activeSession, basePort, simulationMode, lang }: BridgeTesterTabProps) {
  const [selected, setSelected] = useState<BridgeEndpointSpec>(BRIDGE_ENDPOINTS[0]);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [bodyText, setBodyText] = useState('{}');
  const [sending, setSending] = useState(false);
  const [runningSuite, setRunningSuite] = useState(false);
  const [result, setResult] = useState<BridgeProxyResult | null>(null);
  const [suiteProbes, setSuiteProbes] = useState<BridgeSuiteProbe[]>([]);
  const [copied, setCopied] = useState(false);

  const targetPort = activeSession?.port ?? basePort;

  const categories = useMemo(
    () => ['ALL', ...Array.from(new Set(BRIDGE_ENDPOINTS.map((e) => e.category)))],
    []
  );

  const filteredEndpoints = useMemo(
    () => (categoryFilter === 'ALL' ? BRIDGE_ENDPOINTS : BRIDGE_ENDPOINTS.filter((e) => e.category === categoryFilter)),
    [categoryFilter]
  );

  const pickEndpoint = (ep: BridgeEndpointSpec) => {
    setSelected(ep);
    setBodyText(ep.sampleBody ?? '{}');
    setResult(null);
  };

  const handleSend = async () => {
    setSending(true);
    let parsedBody: unknown = undefined;
    if (selected.method === 'POST') {
      try {
        parsedBody = bodyText.trim() ? JSON.parse(bodyText) : {};
      } catch {
        setResult({
          ok: false,
          status: 400,
          elapsedMs: 0,
          simulated: false,
          url: `/api/bridge/proxy${selected.path}`,
          data: { ok: false, error: 'JSON invalide dans le corps de la requête.' },
        });
        setSending(false);
        return;
      }
    }
    const res = await callBridgeProxy(selected.method, selected.path, parsedBody, targetPort);
    setResult(res);
    setSending(false);
  };

  const handleRunSuite = async () => {
    setRunningSuite(true);
    setSuiteProbes([]);
    await runBridgeTestSuite(targetPort, (list) => setSuiteProbes(list));
    setRunningSuite(false);
  };

  const handleCopyJson = () => {
    if (!result) return;
    navigator.clipboard?.writeText(JSON.stringify(result.data, null, 2)).catch(() => { /* ignore */ });
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const passedCount = suiteProbes.filter((p) => p.ok).length;

  return (
    <div className="space-y-4">
      {/* Top Diagnostics Bar */}
      <div className="rounded-xl border studio-border studio-surface p-4 flex items-center justify-between flex-wrap gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="text-xs font-bold studio-ink flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            {lang === 'fr' ? 'Testeur API v1 via Proxy Same-Origin (/api/bridge/proxy/*)' : 'API v1 Tester via Same-Origin Proxy (/api/bridge/proxy/*)'}
          </div>
          <div className="text-[11px] font-mono studio-ink-muted">
            127.0.0.1:{targetPort} · {activeSession ? (activeSession.isSimulated ? 'DEMO SIMULATION' : (activeSession.proofVerified ? 'AutoCAD natif (HMAC OK)' : 'AutoCAD natif (HMAC non vérifié)')) : (simulationMode ? 'DEMO prêt' : 'Aucun plugin actif')}
          </div>
        </div>
        <button
          type="button"
          onClick={handleRunSuite}
          disabled={runningSuite}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: 'var(--accent)' }}
        >
          {runningSuite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          {lang === 'fr' ? 'Exécuter la suite (8 sondes)' : 'Run 8-probe suite'}
        </button>
      </div>

      {/* Live Suite Results */}
      {suiteProbes.length > 0 && (
        <div className="rounded-xl border studio-border studio-surface p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold studio-ink">
              {lang === 'fr' ? 'Résultats de la suite' : 'Suite results'}
            </span>
            <span className="text-[11px] font-mono studio-ink-muted tabular-nums">
              {passedCount}/{suiteProbes.length} OK
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2">
            {suiteProbes.map((p) => (
              <div
                key={p.id}
                className={`p-2.5 rounded-lg border text-[11px] space-y-1 ${
                  p.ok
                    ? (p.simulated ? 'border-amber-500/35 bg-amber-500/8' : 'border-emerald-500/35 bg-emerald-500/8')
                    : 'border-red-500/35 bg-red-500/8'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold studio-ink truncate">{p.label}</span>
                  {p.ok
                    ? <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${p.simulated ? 'text-amber-500' : 'text-emerald-500'}`} />
                    : <XCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />}
                </div>
                <div className="font-mono text-[10px] studio-ink-muted truncate">{p.method} {p.path}</div>
                <div className="flex items-center justify-between font-mono text-[10px] studio-ink-muted tabular-nums">
                  <span className="truncate">{p.detail}</span>
                  <span className="shrink-0 ml-1">{p.elapsedMs}ms</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Split Endpoint Catalog + Request/Response Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-xl border studio-border studio-surface p-3 space-y-2.5 max-h-[540px] flex flex-col">
          <div className="flex items-center gap-1 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2 py-1 rounded-md text-[10.5px] font-medium whitespace-nowrap cursor-pointer border ${
                  categoryFilter === cat
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] studio-ink font-semibold'
                    : 'studio-border studio-surface-alt studio-ink-muted hover:studio-ink'
                }`}
              >
                {cat === 'ALL' ? (lang === 'fr' ? 'Tous' : 'All') : cat}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto space-y-1 pr-1">
            {filteredEndpoints.map((ep) => {
              const isSelected = ep.id === selected.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => pickEndpoint(ep)}
                  className={`w-full text-left px-2.5 py-2 rounded-lg border cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-transparent hover:bg-slate-500/8'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold studio-ink truncate">{ep.label}</span>
                    <span
                      className={`text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded shrink-0 ${
                        ep.method === 'GET'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {ep.method}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono studio-ink-muted truncate mt-0.5">{ep.path}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border studio-border studio-surface p-4 space-y-3 flex flex-col">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${
                  selected.method === 'GET'
                    ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}>
                  {selected.method}
                </span>
                <span className="text-xs font-mono font-semibold studio-ink break-all">{selected.path}</span>
              </div>
              <p className="text-[11px] studio-ink-muted mt-1">{selected.desc}</p>
            </div>
            <button
              type="button"
              onClick={handleSend}
              disabled={sending}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-50 shrink-0"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              {lang === 'fr' ? 'Envoyer' : 'Send'}
            </button>
          </div>

          {selected.method === 'POST' && (
            <div className="space-y-1">
              <label className="text-[10.5px] font-semibold studio-ink-muted">
                {lang === 'fr' ? 'Corps JSON (simulation: true par défaut pour sécurité)' : 'JSON Body (simulation: true safety default)'}
              </label>
              <textarea
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                rows={7}
                spellCheck={false}
                className="w-full studio-input px-3 py-2 font-mono text-[11px] leading-relaxed resize-y"
              />
            </div>
          )}

          <div className="flex-1 flex flex-col space-y-1 min-h-[220px]">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold studio-ink-muted">
                {lang === 'fr' ? 'Réponse' : 'Response'}
                {result && (
                  <span className={`ml-2 font-mono tabular-nums ${result.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}>
                    {result.status === 0 ? (lang === 'fr' ? 'HORS LIGNE' : 'OFFLINE') : `HTTP ${result.status}`} · {result.elapsedMs}ms
                    {result.simulated ? ' · DEMO' : ''}
                  </span>
                )}
              </span>
              {result && (
                <button
                  type="button"
                  onClick={handleCopyJson}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border studio-border text-[10px] font-medium studio-ink-muted hover:studio-ink cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  {copied ? (lang === 'fr' ? 'Copié' : 'Copied') : (lang === 'fr' ? 'Copier' : 'Copy')}
                </button>
              )}
            </div>
            <pre className="flex-1 p-3 rounded-lg border studio-border studio-surface-alt font-mono text-[11px] studio-ink overflow-auto max-h-[300px] whitespace-pre-wrap break-words">
              {result
                ? JSON.stringify(result.data, null, 2)
                : (lang === 'fr' ? '// Cliquez sur « Envoyer » pour interroger le bridge via /api/bridge/proxy/*' : '// Click "Send" to query the bridge through /api/bridge/proxy/*')}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
