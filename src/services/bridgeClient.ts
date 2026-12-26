/**
 * AutoCAD Real-Time Bridge Client (Same-Origin REST + Bi-Directional WebSocket)
 * Supports dynamic port discovery, 5-step Bridge Launch Sequence, RTT latency tracking,
 * background auto-scan toggle, and real-time two-way entity/layer/zoom synchronization.
 */

export interface LiveOpenDoc {
  name: string;
  path: string;
  isActive: boolean;
  saved?: boolean;
  entityCount?: number;
  units?: string;
}

export interface LiveCadSession {
  id: string;
  port: number;
  pid?: number;
  year: number;
  variant: string;
  series: string;
  runtime: string;
  target: string;
  safetyMode: 'READ_ONLY' | 'CONTROLLED_SYNC' | 'ADVANCED_SYNC';
  activeDoc: string | null;
  documents: LiveOpenDoc[];
  connectedAt: string;
  lastHeartbeat: string;
  isSimulated: boolean;
  url?: string;
}

export interface InstalledCadVersion {
  id: string;
  year: number;
  variant: string;
  series: string;
  exePath: string;
  tfm: string;
  installed: boolean;
  isLt: boolean;
  isSimulated: boolean;
  bundleDeployed: boolean;
}

export interface UnbridgedCadProcess {
  pid: number;
  name: string;
  year?: number;
  isLt: boolean;
  windowTitle: string;
}

export interface BridgeEventLog {
  id: string;
  timestamp: string;
  direction: 'app→acad' | 'acad→app' | 'system';
  type: string;
  summary: string;
  sessionId?: string;
}

export type SequenceStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'error';

export interface SequenceStep {
  id: string;
  label: string;
  status: SequenceStepStatus;
  detail?: string;
  durationMs?: number;
}

export interface BridgeLaunchSequence {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  steps: SequenceStep[];
}

export interface BridgeSnapshot {
  hostOs: string;
  hostname: string;
  isWindows: boolean;
  nativeScanSupported: boolean;
  serverPort: number;
  requestedPort?: number;
  wsPath: string;
  wsClients?: number;
  tokenHint: string;
  simulationMode: boolean;
  autoScanEnabled: boolean;
  autoScanIntervalSec: number;
  activeSessionId: string | null;
  activeDocument: string | null;
  selectedHandles: string[];
  sessions: LiveCadSession[];
  installedVersions: InstalledCadVersion[];
  unbridgedProcesses: UnbridgedCadProcess[];
  events: BridgeEventLog[];
  lastScanAt: string | null;
  sequence: BridgeLaunchSequence;
}

export interface BridgeHealthResponse {
  status?: string;
  autocadVersion?: string;
  dotnetRuntime?: string;
  activeDocument?: string | null;
  safetyMode?: 'READ_ONLY' | 'CONTROLLED_SYNC' | 'ADVANCED_SYNC';
  schemaVersion?: string;
  target?: string;
}

export function isAllowedLoopbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch {
    return false;
  }
}

export async function fetchBridgeInventory(): Promise<BridgeSnapshot | null> {
  try {
    const res = await fetch('/api/bridge/inventory', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return (await res.json()) as BridgeSnapshot;
  } catch {
    return null;
  }
}

export async function scanBridge(token?: string): Promise<BridgeSnapshot | null> {
  try {
    const res = await fetch('/api/bridge/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return (await res.json()) as BridgeSnapshot;
  } catch {
    return null;
  }
}

export async function runLaunchSequence(
  opts?: { token?: string; launchVersionId?: string }
): Promise<BridgeSnapshot | null> {
  try {
    const res = await fetch('/api/bridge/launch-sequence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts || {}),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return null;
    return (await res.json()) as BridgeSnapshot;
  } catch {
    return null;
  }
}

export async function setBridgeAutoScan(
  enabled: boolean,
  intervalSec = 12
): Promise<BridgeSnapshot | null> {
  try {
    const res = await fetch('/api/bridge/autoscan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled, intervalSec }),
    });
    if (!res.ok) return null;
    return (await res.json()) as BridgeSnapshot;
  } catch {
    return null;
  }
}

export async function setBridgeSimulationMode(enabled: boolean): Promise<BridgeSnapshot | null> {
  try {
    const res = await fetch('/api/bridge/simulation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) return null;
    return (await res.json()) as BridgeSnapshot;
  } catch {
    return null;
  }
}

export async function switchBridgeSession(
  sessionId: string,
  documentName?: string
): Promise<{ ok: boolean; snapshot?: BridgeSnapshot; error?: string }> {
  try {
    const res = await fetch('/api/bridge/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, documentName }),
    });
    const data = (await res.json()) as BridgeSnapshot & { ok?: boolean; error?: string };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, snapshot: data };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function launchAutoCadVersion(
  versionId: string,
  dwgPath?: string
): Promise<{ ok: boolean; snapshot?: BridgeSnapshot; error?: string }> {
  try {
    const res = await fetch('/api/bridge/launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ versionId, dwgPath }),
    });
    const data = (await res.json()) as BridgeSnapshot & { ok?: boolean; error?: string };
    if (!res.ok || data.ok === false) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, snapshot: data };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function probeAutoCadBridge(
  baseUrl: string,
  token: string
): Promise<{ connected: boolean; health?: BridgeHealthResponse; error?: string }> {
  if (!isAllowedLoopbackUrl(baseUrl)) {
    return {
      connected: false,
      error: 'Sécurité : seule une URL loopback locale (127.0.0.1 / localhost) est autorisée.',
    };
  }
  try {
    const res = await fetch('/api/bridge/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl, token }),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      return { connected: false, error: `HTTP ${res.status}` };
    }
    return (await res.json()) as { connected: boolean; health?: BridgeHealthResponse; error?: string };
  } catch (err) {
    return {
      connected: false,
      error: `Bridge non joignable (${(err as Error).message}).`,
    };
  }
}

export interface BridgeSocketHandlers {
  onSnapshot?: (snapshot: BridgeSnapshot) => void;
  onSequenceUpdate?: (sequence: BridgeLaunchSequence) => void;
  onEventLog?: (event: BridgeEventLog) => void;
  onSessionSwitched?: (payload: { sessionId: string; activeDocument: string | null }) => void;
  onSelectionSynced?: (payload: { handles: string[]; fromCad?: boolean }) => void;
  onZoomSynced?: (payload: { handles: string[]; fromCad?: boolean }) => void;
  onLatency?: (latencyMs: number) => void;
  onStatusChange?: (connected: boolean) => void;
}

export function connectBridgeWebSocket(handlers: BridgeSocketHandlers): {
  sendSelection: (handles: string[]) => void;
  sendZoom: (handles: string[]) => void;
  sendLayerToggle: (layerName: string, visible: boolean) => void;
  simulateCadEvent: (documentName?: string) => void;
  close: () => void;
} {
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;

  const stopPing = () => {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const open = () => {
    if (closed) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws/bridge`;
    try {
      ws = new WebSocket(url);
    } catch {
      handlers.onStatusChange?.(false);
      return;
    }

    ws.onopen = () => {
      handlers.onStatusChange?.(true);
      stopPing();
      // Measure real RTT latency every 8s
      const sendPing = () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', payload: { sentAt: Date.now() } }));
        }
      };
      sendPing();
      pingTimer = window.setInterval(sendPing, 8000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as { type: string; payload?: unknown };
        if (msg.type === 'pong' && msg.payload) {
          const sentAt = Number((msg.payload as { sentAt?: number }).sentAt);
          if (Number.isFinite(sentAt) && sentAt > 0) {
            handlers.onLatency?.(Math.max(1, Date.now() - sentAt));
          }
        } else if (msg.type === 'state:snapshot' && msg.payload) {
          handlers.onSnapshot?.(msg.payload as BridgeSnapshot);
        } else if (msg.type === 'sequence:update' && msg.payload) {
          handlers.onSequenceUpdate?.(msg.payload as BridgeLaunchSequence);
        } else if (msg.type === 'event:log' && msg.payload) {
          handlers.onEventLog?.(msg.payload as BridgeEventLog);
        } else if (msg.type === 'session:switched' && msg.payload) {
          handlers.onSessionSwitched?.(msg.payload as { sessionId: string; activeDocument: string | null });
        } else if (msg.type === 'selection:synced' && msg.payload) {
          handlers.onSelectionSynced?.(msg.payload as { handles: string[]; fromCad?: boolean });
        } else if (msg.type === 'zoom:synced' && msg.payload) {
          handlers.onZoomSynced?.(msg.payload as { handles: string[]; fromCad?: boolean });
        }
      } catch {
        // Ignore malformed messages
      }
    };

    ws.onclose = () => {
      stopPing();
      handlers.onStatusChange?.(false);
      if (!closed) {
        reconnectTimer = window.setTimeout(open, 2500);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  open();

  return {
    sendSelection: (handles: string[]) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'selection:push', payload: { handles } }));
      }
    },
    sendZoom: (handles: string[]) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'zoom:push', payload: { handles } }));
      }
    },
    sendLayerToggle: (layerName: string, visible: boolean) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'layer:push', payload: { layerName, visible } }));
      }
    },
    simulateCadEvent: (documentName?: string) => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'sim:acad-event', payload: { documentName } }));
      }
    },
    close: () => {
      closed = true;
      stopPing();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    },
  };
}
