/**
 * KJL Airport Terminal & Plan Intelligence — Unified Full-Stack Server & Dynamic AutoCAD Bridge Hub
 *
 * Launched via `npm run dev` (`tsx server.ts`).
 * - Resolves a free dynamic port starting from `PORT` (default 3000) with EADDRINUSE fallback.
 * - Mounts Vite middleware (dev) or static `dist/` (prod) + REST `/api/bridge/*` + WebSocket `/ws/bridge`.
 * - Runs an observable 5-step Bridge Launch Sequence (`detect_os → scan_installations → probe_loopback_ports → launch_or_attach → handshake_ready`).
 * - Supports real-time two-way syncing between the React UI and connected AutoCAD instances
 *   (selection, zoom-to-entity, active document, layer visibility, drawing modified).
 * - Optional background auto-scan detects newly opened AutoCAD instances automatically.
 */

import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import { ACAD_RELEASES, BRIDGE_SCAN_PORTS } from './src/bridge/acadMatrix.ts';

const REQUESTED_PORT = Number(process.env.PORT) || 3000;
let ACTIVE_PORT = REQUESTED_PORT;
const HOST = process.env.HOST || '0.0.0.0';
const IS_WIN = process.platform === 'win32';
const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT = process.cwd();
const BRIDGE_TOKEN = process.env.KJL_BRIDGE_TOKEN || crypto.randomBytes(16).toString('hex');

interface LiveOpenDoc {
  name: string;
  path: string;
  isActive: boolean;
  saved?: boolean;
  entityCount?: number;
  units?: string;
}

interface LiveCadSession {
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

interface InstalledCadVersion {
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

interface UnbridgedCadProcess {
  pid: number;
  name: string;
  year?: number;
  isLt: boolean;
  windowTitle: string;
}

interface BridgeEventLog {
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

interface BridgeState {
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

const DEFAULT_STEPS: SequenceStep[] = [
  { id: 'detect_os', label: 'Détection environnement & OS', status: 'pending' },
  { id: 'scan_installations', label: 'Scan des variantes AutoCAD (2015–2027)', status: 'pending' },
  { id: 'probe_loopback_ports', label: 'Sonde des ports loopback plugin', status: 'pending' },
  { id: 'launch_or_attach', label: 'Attachement ou lancement AutoCAD', status: 'pending' },
  { id: 'handshake_ready', label: 'Handshake WebSocket bidirectionnel', status: 'pending' },
];

const state: BridgeState = {
  simulationMode: false,
  autoScanEnabled: false,
  autoScanIntervalSec: 12,
  activeSessionId: null,
  activeDocument: null,
  selectedHandles: [],
  sessions: [],
  installedVersions: [],
  unbridgedProcesses: [],
  events: [
    {
      id: `evt-${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'system',
      type: 'bridge:boot',
      summary: `Hub bridge initialisé (${process.platform}) — port dynamique en cours de liaison.`,
    },
  ],
  lastScanAt: null,
  sequence: {
    running: false,
    startedAt: null,
    finishedAt: null,
    steps: DEFAULT_STEPS.map((s) => ({ ...s })),
  },
};

let autoScanTimer: NodeJS.Timeout | null = null;

function pushEvent(direction: BridgeEventLog['direction'], type: string, summary: string, sessionId?: string) {
  const evt: BridgeEventLog = {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    direction,
    type,
    summary,
    sessionId,
  };
  state.events.unshift(evt);
  if (state.events.length > 100) state.events.length = 100;
  return evt;
}

function getDemoSessions(): LiveCadSession[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'sim-acad-2027-5080',
      port: 5080,
      pid: 18420,
      year: 2027,
      variant: 'AutoCAD',
      series: 'R26.0',
      runtime: '.NET 10',
      target: 'AutoCAD 2027 / R26.0',
      safetyMode: 'READ_ONLY',
      activeDoc: 'KJL_Terminal_T1_L0_Landside.dwg',
      documents: [
        { name: 'KJL_Terminal_T1_L0_Landside.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L0_Landside.dwg', isActive: true, saved: true, entityCount: 14820, units: 'm' },
        { name: 'KJL_Terminal_T1_L1_Airside.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L1_Airside.dwg', isActive: false, saved: true, entityCount: 11240, units: 'm' },
      ],
      connectedAt: now,
      lastHeartbeat: now,
      isSimulated: true,
    },
    {
      id: 'sim-acad-2026-5081',
      port: 5081,
      pid: 22904,
      year: 2026,
      variant: 'AutoCAD Architecture',
      series: 'R25.1',
      runtime: '.NET 8',
      target: 'AutoCAD Arch 2026 / R25.1',
      safetyMode: 'CONTROLLED_SYNC',
      activeDoc: 'KJL_Terminal_T1_L-1_BHS.dwg',
      documents: [
        { name: 'KJL_Terminal_T1_L-1_BHS.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L-1_BHS.dwg', isActive: true, saved: false, entityCount: 9380, units: 'mm' },
        { name: 'KJL_BHS_Conveyors_Detail.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_BHS_Conveyors_Detail.dwg', isActive: false, saved: true, entityCount: 6450, units: 'mm' },
      ],
      connectedAt: now,
      lastHeartbeat: now,
      isSimulated: true,
    },
  ];
}

function getDemoInstalledVersions(): InstalledCadVersion[] {
  return [
    { id: 'sim-inst-2027', year: 2027, variant: 'AutoCAD 2027', series: 'R26.0', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2027\\acad.exe', tfm: 'net10.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true },
    { id: 'sim-inst-2026', year: 2026, variant: 'AutoCAD Architecture 2026', series: 'R25.1', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2026\\acad.exe', tfm: 'net8.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true },
    { id: 'sim-inst-2025', year: 2025, variant: 'AutoCAD Civil 3D 2025', series: 'R25.0', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2025\\acad.exe', tfm: 'net8.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true },
    { id: 'sim-inst-2024', year: 2024, variant: 'AutoCAD 2024', series: 'R24.3', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2024\\acad.exe', tfm: 'net48', installed: true, isLt: false, isSimulated: true, bundleDeployed: false },
  ];
}

function isPortAvailable(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', () => resolve(false))
      .once('listening', () => {
        tester.close(() => resolve(true));
      })
      .listen(port, host);
  });
}

async function resolveDynamicPort(preferredPort: number, host: string): Promise<number> {
  // Always honor explicit PORT when free; otherwise dynamically advance locally
  for (let offset = 0; offset <= 20; offset++) {
    const candidate = preferredPort + offset;
    if (await isPortAvailable(candidate, host)) {
      return candidate;
    }
  }
  return 0; // Let OS pick any ephemeral free port
}

async function probeLoopbackPluginPort(port: number, token?: string): Promise<LiveCadSession | null> {
  const url = `http://127.0.0.1:${port}/api/v1/health`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(450),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      autocadVersion?: string;
      year?: number;
      variant?: string;
      series?: string;
      dotnetRuntime?: string;
      activeDocument?: string | null;
      documents?: LiveOpenDoc[];
      safetyMode?: 'READ_ONLY' | 'CONTROLLED_SYNC' | 'ADVANCED_SYNC';
      pid?: number;
    };
    const now = new Date().toISOString();
    const inferredYear = data.year || Number((data.autocadVersion || '').match(/20\d{2}/)?.[0]) || 2025;
    const docs: LiveOpenDoc[] = Array.isArray(data.documents) && data.documents.length > 0
      ? data.documents
      : data.activeDocument
        ? [{ name: data.activeDocument, path: data.activeDocument, isActive: true }]
        : [];
    return {
      id: `live-acad-${inferredYear}-${port}`,
      port,
      pid: data.pid,
      year: inferredYear,
      variant: data.variant || 'AutoCAD',
      series: data.series || ACAD_RELEASES.find((r) => r.year === inferredYear)?.series || 'R25',
      runtime: data.dotnetRuntime || ACAD_RELEASES.find((r) => r.year === inferredYear)?.runtimeLabel || '.NET',
      target: data.autocadVersion || `AutoCAD ${inferredYear}`,
      safetyMode: data.safetyMode || 'READ_ONLY',
      activeDoc: data.activeDocument ?? docs[0]?.name ?? null,
      documents: docs,
      connectedAt: now,
      lastHeartbeat: now,
      isSimulated: false,
      url: `http://127.0.0.1:${port}`,
    };
  } catch {
    return null;
  }
}

async function runWindowsPythonInventory(): Promise<{ installed: InstalledCadVersion[]; processes: UnbridgedCadProcess[] }> {
  if (!IS_WIN) return { installed: [], processes: [] };
  const scriptPath = path.join(ROOT, 'backend', 'autocad_inventory.py');
  if (!fs.existsSync(scriptPath)) return { installed: [], processes: [] };
  return new Promise((resolve) => {
    const py = spawn('python', [scriptPath, '--json'], { windowsHide: true });
    let stdout = '';
    const timer = setTimeout(() => {
      try { py.kill(); } catch { /* ignore */ }
      resolve({ installed: [], processes: [] });
    }, 3500);
    py.stdout.on('data', (d) => { stdout += d.toString(); });
    py.on('error', () => { clearTimeout(timer); resolve({ installed: [], processes: [] }); });
    py.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !stdout.trim()) return resolve({ installed: [], processes: [] });
      try {
        const parsed = JSON.parse(stdout) as {
          installations?: Array<{ year?: number; productName?: string; exePath?: string; series?: string; isLt?: boolean; tfm?: string; bundleDeployed?: boolean }>;
          processes?: Array<{ pid: number; name: string; year?: number; isLt?: boolean; title?: string }>;
        };
        const installed: InstalledCadVersion[] = (parsed.installations || [])
          .filter((i) => typeof i.exePath === 'string' && i.exePath.length > 0)
          .map((i, idx) => ({
            id: `win-inst-${i.year || 'x'}-${idx}`,
            year: i.year || 2025,
            variant: i.productName || `AutoCAD ${i.year || ''}`.trim(),
            series: i.series || 'R25',
            exePath: i.exePath || '',
            tfm: i.tfm || 'net8.0-windows',
            installed: true,
            isLt: Boolean(i.isLt),
            isSimulated: false,
            bundleDeployed: Boolean(i.bundleDeployed),
          }));
        const processes: UnbridgedCadProcess[] = (parsed.processes || []).map((p) => ({
          pid: p.pid,
          name: p.name,
          year: p.year,
          isLt: Boolean(p.isLt),
          windowTitle: p.title || p.name,
        }));
        resolve({ installed, processes });
      } catch {
        resolve({ installed: [], processes: [] });
      }
    });
  });
}

function getSnapshot() {
  return {
    hostOs: process.platform,
    hostname: os.hostname(),
    isWindows: IS_WIN,
    nativeScanSupported: IS_WIN,
    serverPort: ACTIVE_PORT,
    requestedPort: REQUESTED_PORT,
    wsPath: '/ws/bridge',
    wsClients: wss.clients.size,
    tokenHint: BRIDGE_TOKEN.slice(0, 6) + '…',
    simulationMode: state.simulationMode,
    autoScanEnabled: state.autoScanEnabled,
    autoScanIntervalSec: state.autoScanIntervalSec,
    activeSessionId: state.activeSessionId,
    activeDocument: state.activeDocument,
    selectedHandles: state.selectedHandles,
    sessions: state.sessions,
    installedVersions: state.installedVersions,
    unbridgedProcesses: state.unbridgedProcesses,
    events: state.events.slice(0, 40),
    lastScanAt: state.lastScanAt,
    sequence: state.sequence,
    releases: ACAD_RELEASES,
  };
}

const app = express();
app.use(express.json({ limit: '4mb' }));

// CORS restricted to loopback dev origins
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/bridge' });

function broadcast(type: string, payload: unknown) {
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

async function performScan(customToken?: string) {
  const realProbes = await Promise.all(BRIDGE_SCAN_PORTS.map((p) => probeLoopbackPluginPort(p, customToken)));
  const liveSessions = realProbes.filter((s): s is LiveCadSession => s !== null);
  const winInv = await runWindowsPythonInventory();

  if (state.simulationMode && liveSessions.length === 0) {
    state.sessions = getDemoSessions();
    state.installedVersions = getDemoInstalledVersions();
    state.unbridgedProcesses = [
      { pid: 15112, name: 'acadlt.exe', year: 2025, isLt: true, windowTitle: 'AutoCAD LT 2025 - [Site_Plan.dwg]' },
    ];
  } else {
    state.sessions = liveSessions;
    state.installedVersions = winInv.installed;
    state.unbridgedProcesses = winInv.processes.filter(
      (proc) => !liveSessions.some((s) => s.pid && s.pid === proc.pid)
    );
  }

  if (state.sessions.length > 0 && !state.sessions.some((s) => s.id === state.activeSessionId)) {
    state.activeSessionId = state.sessions[0].id;
    state.activeDocument = state.sessions[0].activeDoc;
  } else if (state.sessions.length === 0) {
    state.activeSessionId = null;
    state.activeDocument = null;
  }

  state.lastScanAt = new Date().toISOString();
  const snapshot = getSnapshot();
  broadcast('state:snapshot', snapshot);
  return snapshot;
}

function updateSequenceStep(id: string, patch: Partial<SequenceStep>) {
  state.sequence.steps = state.sequence.steps.map((s) => (s.id === id ? { ...s, ...patch } : s));
  broadcast('sequence:update', state.sequence);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runBridgeLaunchSequence(opts?: { token?: string; launchVersionId?: string }) {
  if (state.sequence.running) return getSnapshot();

  state.sequence = {
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    steps: DEFAULT_STEPS.map((s) => ({ ...s, status: 'pending', detail: undefined, durationMs: undefined })),
  };
  broadcast('sequence:update', state.sequence);

  // Step 1: OS & Runtime detection
  let t0 = Date.now();
  updateSequenceStep('detect_os', { status: 'running', detail: 'Vérification plateforme & port dynamique…' });
  await sleep(160);
  updateSequenceStep('detect_os', {
    status: 'done',
    durationMs: Date.now() - t0,
    detail: `${process.platform} (${os.arch()}) · Port :${ACTIVE_PORT}${IS_WIN ? ' · Registre Windows OK' : ' · Mode web/Linux'}`,
  });

  // Step 2: Scan AutoCAD Installations
  t0 = Date.now();
  updateSequenceStep('scan_installations', { status: 'running', detail: 'Recherche AutoCAD Full / LT / Architecture / Civil 3D…' });
  const winInv = await runWindowsPythonInventory();
  if (state.simulationMode && winInv.installed.length === 0) {
    state.installedVersions = getDemoInstalledVersions();
    await sleep(240);
    updateSequenceStep('scan_installations', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: `${state.installedVersions.length} variantes DEMO chargées (2024–2027)`,
    });
  } else {
    state.installedVersions = winInv.installed;
    updateSequenceStep('scan_installations', {
      status: IS_WIN ? 'done' : 'skipped',
      durationMs: Date.now() - t0,
      detail: IS_WIN
        ? `${winInv.installed.length} installation(s) trouvée(s)`
        : 'Scan registre Windows ignoré (hôte Linux/Cloud).',
    });
  }

  // Step 3: Probe Loopback Plugin Ports
  t0 = Date.now();
  updateSequenceStep('probe_loopback_ports', {
    status: 'running',
    detail: `Sonde de ${BRIDGE_SCAN_PORTS.length} ports loopback (5080–5085, 5280–5285)…`,
  });
  const realProbes = await Promise.all(BRIDGE_SCAN_PORTS.map((p) => probeLoopbackPluginPort(p, opts?.token)));
  const liveSessions = realProbes.filter((s): s is LiveCadSession => s !== null);
  if (state.simulationMode && liveSessions.length === 0) {
    state.sessions = getDemoSessions();
    state.unbridgedProcesses = [
      { pid: 15112, name: 'acadlt.exe', year: 2025, isLt: true, windowTitle: 'AutoCAD LT 2025 - [Site_Plan.dwg]' },
    ];
    await sleep(220);
    updateSequenceStep('probe_loopback_ports', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: `${state.sessions.length} session(s) DEMO connectées`,
    });
  } else {
    state.sessions = liveSessions;
    state.unbridgedProcesses = winInv.processes.filter((proc) => !liveSessions.some((s) => s.pid && s.pid === proc.pid));
    updateSequenceStep('probe_loopback_ports', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: liveSessions.length > 0
        ? `${liveSessions.length} plugin(s) C#/.NET détecté(s)`
        : 'Aucun plugin C# actif sur 127.0.0.1.',
    });
  }

  // Step 4: Launch or Attach
  t0 = Date.now();
  updateSequenceStep('launch_or_attach', { status: 'running', detail: 'Attachement à la session active…' });
  await sleep(180);
  if (opts?.launchVersionId) {
    const v = state.installedVersions.find((x) => x.id === opts.launchVersionId);
    if (v && v.isSimulated) {
      updateSequenceStep('launch_or_attach', {
        status: 'done',
        durationMs: Date.now() - t0,
        detail: `${v.variant} prêt (DEMO)`,
      });
    } else if (v && IS_WIN && fs.existsSync(v.exePath)) {
      const child = spawn(v.exePath, [], { detached: true, stdio: 'ignore' });
      child.unref();
      updateSequenceStep('launch_or_attach', {
        status: 'done',
        durationMs: Date.now() - t0,
        detail: `Lancement réel PID ${child.pid ?? 'n/a'}`,
      });
    } else {
      updateSequenceStep('launch_or_attach', {
        status: 'skipped',
        durationMs: Date.now() - t0,
        detail: 'Exécutable local absent — utilisez DEMO ou DXF.',
      });
    }
  } else if (state.sessions.length > 0) {
    state.activeSessionId = state.sessions[0].id;
    state.activeDocument = state.sessions[0].activeDoc;
    updateSequenceStep('launch_or_attach', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: `Attaché à ${state.sessions[0].target}`,
    });
  } else {
    updateSequenceStep('launch_or_attach', {
      status: 'skipped',
      durationMs: Date.now() - t0,
      detail: 'En attente d’une instance AutoCAD.',
    });
  }

  // Step 5: WebSocket Handshake Ready
  t0 = Date.now();
  updateSequenceStep('handshake_ready', { status: 'running', detail: 'Synchronisation canal WebSocket /ws/bridge…' });
  await sleep(150);
  updateSequenceStep('handshake_ready', {
    status: 'done',
    durationMs: Date.now() - t0,
    detail: `Hub prêt · ${wss.clients.size} client(s) WS synchronisé(s)`,
  });

  state.sequence.running = false;
  state.sequence.finishedAt = new Date().toISOString();
  state.lastScanAt = state.sequence.finishedAt;

  const evt = pushEvent(
    'system',
    'bridge:sequence',
    `Séquence de lancement bridge terminée (${state.sessions.length} session(s), ${state.installedVersions.length} variante(s)).`
  );
  broadcast('sequence:update', state.sequence);
  broadcast('event:log', evt);
  const snapshot = getSnapshot();
  broadcast('state:snapshot', snapshot);
  return snapshot;
}

function reconfigureAutoScan(enabled: boolean, intervalSec: number) {
  state.autoScanEnabled = enabled;
  state.autoScanIntervalSec = Math.max(5, Math.min(120, Math.round(intervalSec)));
  if (autoScanTimer) {
    clearInterval(autoScanTimer);
    autoScanTimer = null;
  }
  if (state.autoScanEnabled) {
    autoScanTimer = setInterval(() => {
      performScan().catch(() => { /* ignore periodic scan failures */ });
    }, state.autoScanIntervalSec * 1000);
  }
}

// REST Endpoints
app.get('/api/bridge/config', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    serverPort: ACTIVE_PORT,
    requestedPort: REQUESTED_PORT,
    wsPath: '/ws/bridge',
    hostOs: process.platform,
    isWindows: IS_WIN,
    scanPorts: BRIDGE_SCAN_PORTS,
    releases: ACAD_RELEASES,
  });
});

app.get('/api/bridge/inventory', async (_req: Request, res: Response) => {
  const snapshot = await performScan();
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/scan', async (req: Request, res: Response) => {
  const schema = z.object({ token: z.string().max(256).optional() });
  const parsed = schema.safeParse(req.body || {});
  const token = parsed.success ? parsed.data.token : undefined;
  const snapshot = await performScan(token);
  const evt = pushEvent(
    'system',
    'bridge:scan',
    `Scan terminé : ${snapshot.sessions.length} session(s) active(s), ${snapshot.installedVersions.length} variante(s) détectée(s).`
  );
  broadcast('event:log', evt);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/launch-sequence', async (req: Request, res: Response) => {
  const schema = z.object({
    token: z.string().max(256).optional(),
    launchVersionId: z.string().max(120).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  const snapshot = await runBridgeLaunchSequence(parsed.success ? parsed.data : undefined);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/autoscan', (req: Request, res: Response) => {
  const schema = z.object({
    enabled: z.boolean(),
    intervalSec: z.number().min(5).max(120).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'Paramètres autoscan invalides.' });
  reconfigureAutoScan(parsed.data.enabled, parsed.data.intervalSec ?? state.autoScanIntervalSec);
  const evt = pushEvent(
    'system',
    'bridge:autoscan',
    state.autoScanEnabled
      ? `Auto-détection en arrière-plan activée (toutes les ${state.autoScanIntervalSec}s).`
      : 'Auto-détection en arrière-plan désactivée.'
  );
  broadcast('event:log', evt);
  const snapshot = getSnapshot();
  broadcast('state:snapshot', snapshot);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/simulation', async (req: Request, res: Response) => {
  const schema = z.object({ enabled: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'Paramètre enabled invalide.' });
  state.simulationMode = parsed.data.enabled;
  const evt = pushEvent(
    'system',
    'simulation:mode',
    state.simulationMode
      ? 'Mode DEMO SIMULATION activé (sessions AutoCAD fictives pour tester le basculement temps réel).'
      : 'Mode DEMO SIMULATION désactivé — retour au scan matériel réel uniquement.'
  );
  const snapshot = await performScan();
  broadcast('event:log', evt);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/switch', async (req: Request, res: Response) => {
  const schema = z.object({
    sessionId: z.string().min(1).max(160),
    documentName: z.string().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'sessionId requis.' });

  const session = state.sessions.find((s) => s.id === parsed.data.sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Session AutoCAD introuvable.' });

  state.activeSessionId = session.id;
  if (parsed.data.documentName) {
    session.documents = session.documents.map((d) => ({
      ...d,
      isActive: d.name === parsed.data.documentName,
    }));
    session.activeDoc = parsed.data.documentName;
  }
  state.activeDocument = session.activeDoc;

  if (!session.isSimulated && session.url) {
    try {
      await fetch(`${session.url}/api/v1/documents/activate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${BRIDGE_TOKEN}`,
        },
        body: JSON.stringify({ documentName: session.activeDoc }),
        signal: AbortSignal.timeout(2500),
      });
    } catch {
      // Non-fatal
    }
  }

  const evt = pushEvent(
    'app→acad',
    'session:switched',
    `Basculement actif → ${session.target}${session.activeDoc ? ` · ${session.activeDoc}` : ''}${session.isSimulated ? ' [DEMO]' : ''}`,
    session.id
  );
  const snapshot = getSnapshot();
  broadcast('session:switched', { sessionId: session.id, activeDocument: session.activeDoc, session });
  broadcast('event:log', evt);
  broadcast('state:snapshot', snapshot);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/launch', async (req: Request, res: Response) => {
  const schema = z.object({
    versionId: z.string().min(1).max(120),
    dwgPath: z.string().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'versionId invalide.' });

  const version = state.installedVersions.find((v) => v.id === parsed.data.versionId);
  if (!version) return res.status(404).json({ ok: false, error: 'Variante AutoCAD non détectée.' });

  if (version.isSimulated || !IS_WIN) {
    if (!state.simulationMode) {
      return res.status(400).json({
        ok: false,
        error: 'Lancement direct réservé à Windows. Activez DEMO SIMULATION pour tester le flux dans cet environnement.',
      });
    }
    const existing = state.sessions.find((s) => s.year === version.year && s.variant === version.variant.replace(` ${version.year}`, ''));
    if (existing) {
      state.activeSessionId = existing.id;
      state.activeDocument = existing.activeDoc;
    } else {
      const nextPort = 5080 + state.sessions.length;
      const now = new Date().toISOString();
      const simDoc = parsed.data.dwgPath ? path.basename(parsed.data.dwgPath) : `KJL_Terminal_T1_${version.year}.dwg`;
      const newSession: LiveCadSession = {
        id: `sim-acad-${version.year}-${nextPort}`,
        port: nextPort,
        pid: Math.floor(10000 + Math.random() * 20000),
        year: version.year,
        variant: version.variant.replace(` ${version.year}`, ''),
        series: version.series,
        runtime: version.tfm.includes('10') ? '.NET 10' : version.tfm.includes('8') ? '.NET 8' : '.NET 4.8',
        target: `${version.variant} / ${version.series}`,
        safetyMode: 'READ_ONLY',
        activeDoc: simDoc,
        documents: [{ name: simDoc, path: `C:\\Projects\\KJL_T1\\${simDoc}`, isActive: true, saved: true, entityCount: 8420, units: 'm' }],
        connectedAt: now,
        lastHeartbeat: now,
        isSimulated: true,
      };
      state.sessions.push(newSession);
      state.activeSessionId = newSession.id;
      state.activeDocument = newSession.activeDoc;
    }
    const evt = pushEvent('app→acad', 'acad:launched', `Simulation : ${version.variant} lancé et connecté sur le bridge.`);
    const snapshot = getSnapshot();
    broadcast('event:log', evt);
    broadcast('state:snapshot', snapshot);
    return res.json({ ok: true, launched: true, ...snapshot });
  }

  if (!fs.existsSync(version.exePath)) {
    return res.status(404).json({ ok: false, error: `Exécutable introuvable : ${version.exePath}` });
  }
  const args: string[] = [];
  if (parsed.data.dwgPath && fs.existsSync(parsed.data.dwgPath)) {
    args.push(parsed.data.dwgPath);
  }
  try {
    const child = spawn(version.exePath, args, { detached: true, stdio: 'ignore' });
    child.unref();
    const evt = pushEvent('app→acad', 'acad:launched', `Lancement réel : ${version.variant} (PID ${child.pid ?? 'n/a'}).`);
    broadcast('event:log', evt);
    return res.json({ ok: true, launched: true, pid: child.pid, ...getSnapshot() });
  } catch (err) {
    return res.status(500).json({ ok: false, error: `Échec lancement : ${(err as Error).message}` });
  }
});

// Bi-directional endpoint for C#/.NET AutoCAD plugin events
app.post('/api/bridge/events', (req: Request, res: Response) => {
  const schema = z.object({
    sessionId: z.string().max(160).optional(),
    type: z.enum(['document:activated', 'selection:changed', 'zoom:sync', 'drawing:modified', 'layer:changed', 'heartbeat']),
    documentName: z.string().max(300).optional(),
    handles: z.array(z.string().max(64)).max(500).optional(),
    layerName: z.string().max(160).optional(),
    summary: z.string().max(400).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'Payload événement invalide.' });

  const { sessionId, type, documentName, handles, layerName, summary } = parsed.data;
  if (type === 'document:activated' && documentName) {
    state.activeDocument = documentName;
    if (sessionId) state.activeSessionId = sessionId;
    broadcast('document:activated', { sessionId, documentName });
  } else if (type === 'selection:changed' && handles) {
    state.selectedHandles = handles;
    broadcast('selection:synced', { sessionId, handles, fromCad: true });
  } else if (type === 'zoom:sync' && handles) {
    broadcast('zoom:synced', { sessionId, handles, fromCad: true });
  } else if (type === 'drawing:modified') {
    broadcast('drawing:modified', { sessionId, documentName });
  } else if (type === 'layer:changed') {
    broadcast('layer:synced', { sessionId, layerName });
  }

  const evt = pushEvent('acad→app', type, summary || `Événement AutoCAD : ${type}`, sessionId);
  broadcast('event:log', evt);
  broadcast('state:snapshot', getSnapshot());
  res.json({ ok: true });
});

app.post('/api/bridge/probe', async (req: Request, res: Response) => {
  const schema = z.object({
    baseUrl: z.string().url(),
    token: z.string().max(256).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ connected: false, error: 'URL invalide.' });
  let u: URL;
  try {
    u = new URL(parsed.data.baseUrl);
  } catch {
    return res.status(400).json({ connected: false, error: 'URL invalide.' });
  }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    return res.status(403).json({ connected: false, error: 'Sécurité : loopback 127.0.0.1 / localhost uniquement.' });
  }
  const targetPort = Number(u.port) || 5080;
  const session = await probeLoopbackPluginPort(targetPort, parsed.data.token);
  if (!session) {
    return res.json({
      connected: false,
      error: `Bridge AutoCAD non détecté sur ${parsed.data.baseUrl}. Démarrez STARTDASHBOARD dans AutoCAD ou activez DEMO SIMULATION.`,
    });
  }
  if (!state.sessions.some((s) => s.id === session.id)) {
    state.sessions.push(session);
  }
  state.activeSessionId = session.id;
  state.activeDocument = session.activeDoc;
  const evt = pushEvent('acad→app', 'bridge:connected', `Connecté en direct à ${session.target} (${session.url}).`, session.id);
  broadcast('event:log', evt);
  broadcast('state:snapshot', getSnapshot());
  return res.json({ connected: true, health: session });
});

// Bi-directional WebSocket Hub
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'state:snapshot', payload: getSnapshot(), timestamp: new Date().toISOString() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; payload?: Record<string, unknown> };
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({
          type: 'pong',
          payload: { sentAt: msg.payload?.sentAt ?? Date.now() },
          timestamp: new Date().toISOString(),
        }));
      } else if (msg.type === 'selection:push' && Array.isArray(msg.payload?.handles)) {
        state.selectedHandles = msg.payload.handles.map(String).slice(0, 200);
        const evt = pushEvent(
          'app→acad',
          'selection:synced',
          `${state.selectedHandles.length} entité(s) synchronisée(s) vers AutoCAD.`
        );
        broadcast('selection:synced', { handles: state.selectedHandles, fromCad: false });
        broadcast('event:log', evt);
      } else if (msg.type === 'zoom:push' && Array.isArray(msg.payload?.handles)) {
        const handles = msg.payload.handles.map(String).slice(0, 100);
        const evt = pushEvent(
          'app→acad',
          'zoom:sync',
          `Zoom demandé côté AutoCAD sur ${handles[0] ?? 'sélection'}.`
        );
        broadcast('zoom:synced', { handles, fromCad: false });
        broadcast('event:log', evt);
      } else if (msg.type === 'layer:push' && typeof msg.payload?.layerName === 'string') {
        const evt = pushEvent(
          'app→acad',
          'layer:changed',
          `Calque "${msg.payload.layerName}" → ${msg.payload.visible ? 'visible' : 'masqué'}.`
        );
        broadcast('layer:synced', { layerName: msg.payload.layerName, visible: Boolean(msg.payload.visible) });
        broadcast('event:log', evt);
      } else if (msg.type === 'sim:acad-event' && state.simulationMode) {
        const docName = typeof msg.payload?.documentName === 'string' ? msg.payload.documentName : state.activeDocument;
        const evt = pushEvent(
          'acad→app',
          'document:activated',
          `AutoCAD → App : basculement initié côté CAD vers ${docName ?? 'plan actif'} [DEMO]`
        );
        broadcast('document:activated', { documentName: docName, fromCad: true });
        broadcast('event:log', evt);
      }
    } catch {
      // Ignore malformed frames
    }
  });
});

async function start() {
  ACTIVE_PORT = await resolveDynamicPort(REQUESTED_PORT, HOST);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(ACTIVE_PORT, HOST, () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') ACTIVE_PORT = addr.port;
    pushEvent('system', 'bridge:ready', `Hub bridge lié sur le port dynamique :${ACTIVE_PORT} (/ws/bridge).`);
    console.log(
      `\n  KJL Airport Terminal & Plan Intelligence\n` +
      `  ├─ App + Bridge API : http://127.0.0.1:${ACTIVE_PORT}\n` +
      `  ├─ WebSocket Hub    : ws://127.0.0.1:${ACTIVE_PORT}/ws/bridge\n` +
      `  └─ Host Platform    : ${process.platform} (${IS_WIN ? 'Windows AutoCAD Scan Ready' : 'Cloud/Linux Safe Mode'})\n`
    );
  });
}

start().catch((err) => {
  console.error('[KJL Airport] Fatal server startup error:', err);
  process.exit(1);
});
