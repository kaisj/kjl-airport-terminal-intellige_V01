/**
 * KJL Airport Terminal & Plan Intelligence — Unified Full-Stack Server & AutoCAD Bridge Hub
 *
 * Implements the exact same AutoCAD Bridge protocol as KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM:
 * - Identity: appId = "kjl-airport-terminal-intel-bridge", bundle = "KjlAirportTerminalIntelBridge"
 * - Auth header: "X-KJL-Studio-Token" loaded via scripts/local-auth.mjs (adopts deployed bridge.config.json token)
 * - Port range: 127.0.0.1:5280..5295 (BRIDGE_PORT_SPAN = 16) with HMAC-SHA256 /health?nonce= challenge verification
 * - Same-origin loopback proxy: /api/bridge/proxy/* with strict route allowlist and HMAC identity check
 * - Exact C# REST routes: /health, /api/v1/ping, /api/v1/capabilities, /api/v1/document/switch, /api/v1/session/focus, etc.
 * - Dynamic app port resolution via `npm run dev` (`tsx server.ts`) + Bi-directional WebSocket `/ws/bridge`.
 */

import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import {
  ACAD_RELEASES,
  BRIDGE_PORT_SPAN,
  BRIDGE_PROOF_CONTEXT,
  BRIDGE_SCAN_PORTS,
  DEFAULT_APP_ID,
  DEFAULT_AUTH_HEADER,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_BUNDLE_NAME,
  DEFAULT_COMMAND_GROUP,
  DEFAULT_COMMAND_PREFIX,
  DEFAULT_PRODUCT_CODE,
  DEFAULT_UPGRADE_CODE,
} from './src/bridge/acadMatrix.ts';
import {
  collectFilteredDxf,
  HEAVY_NON_ZONE_ENTITY_TYPES,
  inspectDxfStream,
} from './src/engines/dxfStreamFilter.ts';
import { loadOrCreateLocalApiToken } from './scripts/local-auth.mjs';

const REQUESTED_PORT = Number(process.env.PORT) || 3000;
let ACTIVE_PORT = REQUESTED_PORT;
const HOST = process.env.HOST || '0.0.0.0';
const IS_WIN = process.platform === 'win32';
const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT = process.cwd();

const BASE_BRIDGE_PORT = Number(process.env.KJL_BRIDGE_PORT) || DEFAULT_BRIDGE_PORT;
const EXPECTED_APP_ID = process.env.KJL_APP_ID || DEFAULT_APP_ID;
const EXPECTED_SERVICE = process.env.KJL_BUNDLE_NAME || DEFAULT_BUNDLE_NAME;
const AUTH_HEADER = process.env.KJL_AUTH_HEADER || DEFAULT_AUTH_HEADER;

// Load shared strong local token (adopts deployed ApplicationPlugins\...\bridge.config.json when present).
// Never log or send the full token to the browser.
let BRIDGE_TOKEN = '';
try {
  BRIDGE_TOKEN = loadOrCreateLocalApiToken(ROOT);
} catch {
  BRIDGE_TOKEN = `kjl_${crypto.randomBytes(32).toString('base64url')}`;
}

const MAX_PROXY_RESPONSE_BYTES = 10 * 1024 * 1024;

// Import Drawing (DWG via Bridge) : server.ts tourne sur le même hôte Windows
// que le Bridge loopback. Après un export-dxf réussi (DxfOut), le chemin du
// DXF généré est enregistré ici (TTL court) ; seul un chemin enregistré peut
// ensuite être relu par POST /api/bridge/drawing-content — jamais un chemin
// arbitraire fourni par le navigateur.
// Lecture directe (JSON complet en une réponse) réservée aux DXF raisonnables.
// Au-delà (DWG volumineux → DXF de plusieurs centaines de Mo), le serveur
// inspecte le fichier en streaming et ne renvoie que les calques choisis
// par l'utilisateur (POST /api/bridge/drawing-content/filtered).
const DIRECT_DXF_READ_LIMIT_BYTES = 40 * 1024 * 1024;
const FILTERED_DXF_LIMIT_BYTES = 120 * 1024 * 1024;

// Envoi d'un DWG choisi dans le navigateur (même geste que pour un DXF) :
// le navigateur ne peut pas parser un DWG binaire, alors on dépose une copie
// temporaire sur l'hôte AutoCAD et le Bridge l'ouvre par son chemin local.
// Dossier volontairement HORS AppData (segment bloqué par BridgePathPolicy) :
// Documents\KJLStudio\imports\<horodatage-aléatoire>\<nom>.dwg
const DWG_UPLOAD_MAX_BYTES = 512 * 1024 * 1024;
const DWG_UPLOAD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function dwgUploadRoot(): string {
  const override = process.env.KJL_DWG_UPLOAD_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), 'Documents', 'KJLStudio', 'imports');
}

/** Nom de fichier de dessin sûr pour un dépôt local (base name, sans traversée). */
function sanitizeUploadFileName(raw: string, extensions: string[]): string | null {
  const base = path
    .basename(String(raw ?? ''))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\.\.+/g, '.')
    .trim()
    .replace(/^\.+/, '');
  const lower = base.toLowerCase();
  if (!extensions.some((ext) => lower.endsWith(ext))) return null;
  if (base.length <= 4 || base.length > 180) return null;
  return base;
}

/** Nettoyage opportuniste des copies DWG déposées de plus de 7 jours. */
async function cleanupOldDwgUploads(root: string): Promise<void> {
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    const cutoff = Date.now() - DWG_UPLOAD_RETENTION_MS;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      try {
        const stat = await fs.promises.stat(dir);
        if (stat.mtimeMs < cutoff) await fs.promises.rm(dir, { recursive: true, force: true });
      } catch {
        // Best-effort : un dossier en cours d'usage est simplement ignoré.
      }
    }
  } catch {
    // Racine absente (premier envoi) : rien à nettoyer.
  }
}
const EXPORTED_DXF_TTL_MS = 30 * 60 * 1000;
const MAX_EXPORTED_DXF_ENTRIES = 200;
const exportedDxfFiles = new Map<string, number>();

/** Lignes d'un fichier DXF en streaming — jamais chargé en entier en mémoire. */
async function* dxfFileLines(filePath: string): AsyncGenerator<string> {
  const rl = createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) yield line;
}

function exportedDxfKey(rawPath: string): string {
  const resolved = path.resolve(rawPath);
  return IS_WIN ? resolved.toLowerCase() : resolved;
}

function rememberExportedDxf(rawPath: string): void {
  const now = Date.now();
  for (const [key, expiresAt] of exportedDxfFiles) {
    if (expiresAt <= now) exportedDxfFiles.delete(key);
  }
  const key = exportedDxfKey(rawPath);
  if (exportedDxfFiles.has(key)) exportedDxfFiles.delete(key);
  while (exportedDxfFiles.size >= MAX_EXPORTED_DXF_ENTRIES) {
    const oldest = exportedDxfFiles.keys().next().value;
    if (oldest === undefined) break;
    exportedDxfFiles.delete(oldest);
  }
  exportedDxfFiles.set(key, now + EXPORTED_DXF_TTL_MS);
}

function isRememberedExportedDxf(rawPath: string): boolean {
  const key = exportedDxfKey(rawPath);
  const expiresAt = exportedDxfFiles.get(key);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    exportedDxfFiles.delete(key);
    return false;
  }
  return true;
}

// Exact allowlist mirrored from backend/bridge_deployer.py PROXY_ROUTES
const PROXY_ROUTES: Record<string, ReadonlySet<string>> = {
  GET: new Set([
    '/health',
    '/api/v1/ping',
    '/api/v1/capabilities',
    '/api/v1/document/active',
    '/api/v1/documents',
    '/api/v1/layers',
    '/api/v1/blocks',
  ]),
  POST: new Set([
    '/api/v1/selftest',
    '/api/v1/session/focus',
    '/api/v1/document/switch',
    '/api/v1/document/open',
    '/api/v1/document/export-pdf',
    '/api/v1/document/export-dxf',
    '/api/v1/layers',
    '/api/v1/layers/state',
    '/api/v1/layers/audit',
    '/api/v1/blocks/replace',
    '/api/v1/blocks/rename',
    '/api/v1/blocks/rename-selected',
    '/api/v1/blocks/grid-tagging',
    '/api/v1/selection/query',
    '/api/v1/selection/interactive',
    '/api/v1/selection/point',
    '/api/v1/selection/previous',
    '/api/v1/entities/create',
    '/api/v1/entities/modify',
    '/api/v1/syncops/scan',
    '/api/v1/syncops/apply',
    '/api/v1/syncops/rollback',
    '/api/v1/annotations/find-replace',
    '/api/v1/annotations/audit',
    '/api/v1/qa/audit',
    '/api/v1/command/execute',
    '/api/v1/transaction/execute',
    '/api/v1/batch/process',
    '/api/v1/pipeline/execute',
  ]),
};

interface LiveOpenDoc {
  name: string;
  path: string;
  identity?: string;
  isReadOnly?: boolean;
  isActive: boolean;
  saved?: boolean;
  entityCount?: number;
  units?: string;
}

interface LiveCadSession {
  id: string;
  port: number;
  pid?: number;
  appId: string;
  service: string;
  version?: string;
  contractVersion?: string;
  year: number;
  variant: string;
  series: string;
  runtime: string;
  target: string;
  exePath?: string;
  windowTitle?: string;
  isForeground: boolean;
  lastActivityUtcMs: number;
  mainThreadId?: number;
  pendingQueue?: number;
  totalRequests?: number;
  uptimeSec?: number;
  authFailed: boolean;
  proofVerified: boolean;
  safetyMode: 'READ_ONLY' | 'CONTROLLED_SYNC' | 'ADVANCED_SYNC';
  activeDoc: string | null;
  documents: LiveOpenDoc[];
  connectedAt: string;
  lastHeartbeat: string;
  isSimulated: boolean;
  url?: string;
}

interface BridgeConflict {
  port: number;
  reason: string;
  appId?: string;
  service?: string;
  pid?: number;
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
  runningInstances?: number;
}

interface UnbridgedCadProcess {
  pid: number;
  name: string;
  year?: number;
  isLt: boolean;
  windowTitle: string;
  inferredDocument?: string | null;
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
  conflicts: BridgeConflict[];
  installedVersions: InstalledCadVersion[];
  unbridgedProcesses: UnbridgedCadProcess[];
  events: BridgeEventLog[];
  lastScanAt: string | null;
  sequence: BridgeLaunchSequence;
}

const DEFAULT_STEPS: SequenceStep[] = [
  { id: 'detect_os', label: 'Détection environnement, jeton X-KJL-Studio-Token & OS', status: 'pending' },
  { id: 'scan_installations', label: 'Scan des variantes AutoCAD (2015–2027)', status: 'pending' },
  { id: 'probe_loopback_ports', label: `Sonde HMAC /health sur ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}`, status: 'pending' },
  { id: 'launch_or_attach', label: 'Attachement ou lancement AutoCAD', status: 'pending' },
  { id: 'handshake_ready', label: 'Handshake WebSocket & Proxy /api/bridge/proxy/*', status: 'pending' },
];

const state: BridgeState = {
  simulationMode: false,
  autoScanEnabled: false,
  autoScanIntervalSec: 12,
  activeSessionId: null,
  activeDocument: null,
  selectedHandles: [],
  sessions: [],
  conflicts: [],
  installedVersions: [],
  unbridgedProcesses: [],
  events: [
    {
      id: `evt-${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'system',
      type: 'bridge:boot',
      summary: `Hub ${EXPECTED_SERVICE} initialisé (${process.platform}) — plage ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}.`,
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
  if (state.events.length > 120) state.events.length = 120;
  return evt;
}

function activeScanPorts(): number[] {
  if (BASE_BRIDGE_PORT === DEFAULT_BRIDGE_PORT) return [...BRIDGE_SCAN_PORTS];
  return Array.from({ length: BRIDGE_PORT_SPAN }, (_, idx) => BASE_BRIDGE_PORT + idx);
}

function isAllowedBridgePort(port: number): boolean {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  return port >= BASE_BRIDGE_PORT && port < Math.min(65536, BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN);
}

/** HMAC-SHA256 proof matching KjlAirportTerminalIntelBridge LoopbackHttpServer.ComputeHealthProof */
function computeHealthProof(token: string, nonce: string, appId: string, service: string): string {
  const msg = `${BRIDGE_PROOF_CONTEXT}|${nonce}|${appId || ''}|${service || ''}`;
  return crypto.createHmac('sha256', Buffer.from(token, 'utf8')).update(Buffer.from(msg, 'utf8')).digest('hex');
}

function verifyHealthProof(health: Record<string, unknown>, nonce: string, token: string): boolean {
  if (!token || token.length < 16) return false;
  const proof = health.proof;
  if (typeof proof !== 'string' || proof.length === 0) return false;
  const expected = computeHealthProof(
    token,
    nonce,
    String(health.appId ?? ''),
    String(health.service ?? '')
  );
  const a = Buffer.from(proof, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildBridgeOutboundHeaders(tokenOverride?: string): Record<string, string> {
  const tok = tokenOverride || BRIDGE_TOKEN;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (tok) headers[AUTH_HEADER] = tok;
  return headers;
}

function getDemoSessions(): LiveCadSession[] {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  return [
    {
      id: 'sim-acad-2027-5280',
      port: BASE_BRIDGE_PORT,
      pid: 18420,
      appId: EXPECTED_APP_ID,
      service: EXPECTED_SERVICE,
      version: '3.0.0',
      contractVersion: '1.3',
      year: 2027,
      variant: 'AutoCAD',
      series: 'R26.0',
      runtime: '.NET 10.0',
      target: 'R26.0 (2027 / net10.0-windows)',
      windowTitle: 'AutoCAD 2027 - [KJL_Terminal_T1_L0_Landside.dwg]',
      isForeground: true,
      lastActivityUtcMs: nowMs,
      mainThreadId: 1,
      pendingQueue: 0,
      totalRequests: 42,
      uptimeSec: 318.4,
      authFailed: false,
      proofVerified: false,
      safetyMode: 'READ_ONLY',
      activeDoc: 'KJL_Terminal_T1_L0_Landside.dwg',
      documents: [
        { name: 'KJL_Terminal_T1_L0_Landside.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L0_Landside.dwg', isActive: true, saved: true, entityCount: 14820, units: 'm' },
        { name: 'KJL_Terminal_T1_L1_Airside.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L1_Airside.dwg', isActive: false, saved: true, entityCount: 11240, units: 'm' },
      ],
      connectedAt: nowIso,
      lastHeartbeat: nowIso,
      isSimulated: true,
    },
    {
      id: 'sim-acad-2026-5281',
      port: BASE_BRIDGE_PORT + 1,
      pid: 22904,
      appId: EXPECTED_APP_ID,
      service: EXPECTED_SERVICE,
      version: '3.0.0',
      contractVersion: '1.3',
      year: 2026,
      variant: 'AutoCAD Architecture',
      series: 'R25.1',
      runtime: '.NET 8.0',
      target: 'R25.1 (2026 / net8.0-windows)',
      windowTitle: 'AutoCAD Architecture 2026 - [KJL_Terminal_T1_L-1_BHS.dwg]',
      isForeground: false,
      lastActivityUtcMs: nowMs - 14000,
      mainThreadId: 1,
      pendingQueue: 0,
      totalRequests: 19,
      uptimeSec: 184.2,
      authFailed: false,
      proofVerified: false,
      safetyMode: 'CONTROLLED_SYNC',
      activeDoc: 'KJL_Terminal_T1_L-1_BHS.dwg',
      documents: [
        { name: 'KJL_Terminal_T1_L-1_BHS.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_Terminal_T1_L-1_BHS.dwg', isActive: true, saved: false, entityCount: 9380, units: 'mm' },
        { name: 'KJL_BHS_Conveyors_Detail.dwg', path: 'C:\\Projects\\KJL_T1\\KJL_BHS_Conveyors_Detail.dwg', isActive: false, saved: true, entityCount: 6450, units: 'mm' },
      ],
      connectedAt: nowIso,
      lastHeartbeat: nowIso,
      isSimulated: true,
    },
  ];
}

function getDemoInstalledVersions(): InstalledCadVersion[] {
  return [
    { id: 'sim-inst-2027', year: 2027, variant: 'AutoCAD 2027', series: 'R26.0', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2027\\acad.exe', tfm: 'net10.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true, runningInstances: 1 },
    { id: 'sim-inst-2026', year: 2026, variant: 'AutoCAD Architecture 2026', series: 'R25.1', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2026\\acad.exe', tfm: 'net8.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true, runningInstances: 1 },
    { id: 'sim-inst-2025', year: 2025, variant: 'AutoCAD Civil 3D 2025', series: 'R25.0', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2025\\acad.exe', tfm: 'net8.0-windows', installed: true, isLt: false, isSimulated: true, bundleDeployed: true, runningInstances: 0 },
    { id: 'sim-inst-2024', year: 2024, variant: 'AutoCAD 2024', series: 'R24.3', exePath: 'C:\\Program Files\\Autodesk\\AutoCAD 2024\\acad.exe', tfm: 'net48', installed: true, isLt: false, isSimulated: true, bundleDeployed: false, runningInstances: 0 },
  ];
}

function buildSimulatedProxyResponse(subpath: string, method: string, body: unknown, port: number): { status: number; data: Record<string, unknown> } {
  const session = state.sessions.find((s) => s.port === port) || state.sessions[0];
  const now = new Date().toISOString();
  const norm = subpath.toLowerCase();
  if (norm === '/health') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        realAutoCadHost: false,
        appId: EXPECTED_APP_ID,
        service: EXPECTED_SERVICE,
        bundleName: EXPECTED_SERVICE,
        productCode: DEFAULT_PRODUCT_CODE,
        commandPrefix: DEFAULT_COMMAND_PREFIX,
        authHeader: AUTH_HEADER,
        version: '3.0.0',
        contractVersion: '1.3',
        target: session?.target ?? 'R26.0 (2027 / net10.0-windows)',
        host: '127.0.0.1',
        port: session?.port ?? port,
        pid: session?.pid ?? 18420,
        windowTitle: session?.windowTitle ?? 'AutoCAD 2027 [DEMO]',
        isForeground: Boolean(session?.isForeground),
        mainThreadId: 1,
        pendingQueue: 0,
        totalRequests: (session?.totalRequests ?? 10) + 1,
        requireToken: true,
        timestampUtc: now,
      },
    };
  }
  if (norm === '/api/v1/ping') {
    return { status: 200, data: { ok: true, simulated: true, pong: true, timestampUtc: now } };
  }
  if (norm === '/api/v1/capabilities') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        contractVersion: '1.3',
        service: EXPECTED_SERVICE,
        appId: EXPECTED_APP_ID,
        authHeader: AUTH_HEADER,
        commandPrefix: DEFAULT_COMMAND_PREFIX,
        portRange: `${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}`,
        atomicPipeline: true,
        endpoints: [...PROXY_ROUTES.GET, ...PROXY_ROUTES.POST].sort(),
      },
    };
  }
  if (norm === '/api/v1/selftest') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        note: 'Auto-test simulé (aucune instance AutoCAD réelle connectée).',
        checks: {
          mainThread: true,
          lockDocument: true,
          handleRoundtrip: true,
          transactionRollback: true,
        },
        elapsedMs: 12,
      },
    };
  }
  if (norm === '/api/v1/document/active') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        name: session?.activeDoc ?? 'KJL_Terminal_T1_L0_Landside.dwg',
        units: 'Meters',
        layout: 'Model',
        extents: { min: [0, 0], max: [260, 140] },
      },
    };
  }
  if (norm === '/api/v1/documents') {
    return {
      status: 200,
      data: { ok: true, simulated: true, documents: session?.documents ?? [] },
    };
  }
  if (norm === '/api/v1/layers') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        layers: [
          { handle: '10A', name: '0', on: true, locked: false, frozen: false, colorIndex: 7 },
          { handle: '10B', name: 'STRUCTURE', on: true, locked: false, frozen: false, colorIndex: 4 },
          { handle: '10C', name: 'KJL_ZONES', on: true, locked: false, frozen: false, colorIndex: 3 },
          { handle: '10D', name: 'KJL_BHS', on: true, locked: false, frozen: false, colorIndex: 5 },
          { handle: '10E', name: 'DEFPOINTS', on: true, locked: false, frozen: false, colorIndex: 7 },
        ],
      },
    };
  }
  if (norm === '/api/v1/blocks') {
    return {
      status: 200,
      data: {
        ok: true,
        simulated: true,
        blocks: [
          { name: 'CHK-COUNTER-01', count: 24, isDynamic: true, isXref: false },
          { name: 'SEC-LANE-XRAY', count: 8, isDynamic: false, isXref: false },
          { name: 'BHS-SORTER-A', count: 4, isDynamic: true, isXref: false },
          { name: 'GATE-JETBRIDGE', count: 6, isDynamic: false, isXref: false },
        ],
      },
    };
  }
  return {
    status: 200,
    data: {
      ok: true,
      simulated: true,
      method,
      path: subpath,
      echo: body ?? {},
      note: 'Réponse DEMO SIMULATION — connectez AutoCAD Windows + KjlAirportTerminalIntelBridge.bundle pour une exécution native.',
      timestampUtc: now,
    },
  };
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
  for (let offset = 0; offset <= 20; offset++) {
    const candidate = preferredPort + offset;
    if (await isPortAvailable(candidate, host)) return candidate;
  }
  return 0;
}

async function fetchBridgeHealth(port: number): Promise<{ health: Record<string, unknown> | null; nonce: string }> {
  const nonce = crypto.randomBytes(16).toString('hex');
  const url = `http://127.0.0.1:${port}/health?nonce=${nonce}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(450),
    });
    const ctype = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
    if (ctype !== 'application/json') return { health: null, nonce };
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_PROXY_RESPONSE_BYTES) return { health: null, nonce };
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { health: null, nonce };
    const hd = parsed as Record<string, unknown>;
    if (hd.simulated === true) return { health: null, nonce };
    return { health: hd, nonce };
  } catch {
    return { health: null, nonce };
  }
}

async function probeSessionPort(
  port: number,
  tokenOverride?: string
): Promise<{ session: LiveCadSession | null; conflict: BridgeConflict | null }> {
  const { health, nonce } = await fetchBridgeHealth(port);
  if (!health) return { session: null, conflict: null };

  const gotAppId = String(health.appId ?? '');
  const gotService = String(health.service ?? health.bundleName ?? '');
  if (gotAppId !== EXPECTED_APP_ID || gotService !== EXPECTED_SERVICE) {
    return {
      session: null,
      conflict: {
        port,
        reason: `Port occupé par un autre service (${gotService || gotAppId || 'inconnu'}).`,
        appId: gotAppId || undefined,
        service: gotService || undefined,
        pid: typeof health.pid === 'number' ? health.pid : undefined,
      },
    };
  }

  const effectiveToken = tokenOverride || BRIDGE_TOKEN;
  const proofOk = verifyHealthProof(health, nonce, effectiveToken);
  if (!proofOk) {
    return {
      session: null,
      conflict: {
        port,
        reason: 'Preuve HMAC /health invalide (jeton local différent de bridge.config.json).',
        appId: gotAppId,
        service: gotService,
        pid: typeof health.pid === 'number' ? health.pid : undefined,
      },
    };
  }

  let documents: LiveOpenDoc[] = [];
  let activeDoc: string | null = null;
  let authFailed = false;
  try {
    const docRes = await fetch(`http://127.0.0.1:${port}/api/v1/documents`, {
      method: 'GET',
      headers: buildBridgeOutboundHeaders(effectiveToken),
      signal: AbortSignal.timeout(800),
    });
    if (docRes.status === 401 || docRes.status === 403) {
      authFailed = true;
    } else if (docRes.ok) {
      const docJson = (await docRes.json()) as { documents?: LiveOpenDoc[]; activeDocument?: string | null };
      if (Array.isArray(docJson.documents)) {
        documents = docJson.documents.map((d) => ({
          name: String(d.name || ''),
          path: String(d.path || ''),
          identity: d.identity,
          isReadOnly: Boolean(d.isReadOnly),
          isActive: Boolean(d.isActive),
        }));
      }
      activeDoc = docJson.activeDocument ?? documents.find((d) => d.isActive)?.name ?? documents[0]?.name ?? null;
    }
  } catch {
    // Non-fatal: health already proved session liveness
  }

  const nowIso = new Date().toISOString();
  const target = String(health.target || 'AutoCAD');
  const exePath = typeof health.exePath === 'string' ? health.exePath : undefined;
  const inferredYear =
    Number(target.match(/20\d{2}/)?.[0]) ||
    Number((exePath || '').match(/20\d{2}/)?.[0]) ||
    2026;
  const rel = ACAD_RELEASES.find((r) => r.year === inferredYear);

  return {
    conflict: null,
    session: {
      id: `live-acad-${inferredYear}-${port}`,
      port,
      pid: typeof health.pid === 'number' ? health.pid : undefined,
      appId: gotAppId,
      service: gotService,
      version: typeof health.version === 'string' ? health.version : undefined,
      contractVersion: typeof health.contractVersion === 'string' ? health.contractVersion : undefined,
      year: inferredYear,
      variant: rel ? `AutoCAD ${rel.year}` : 'AutoCAD',
      series: rel?.series ?? 'R25',
      runtime: rel?.runtimeLabel ?? '.NET',
      target,
      exePath,
      windowTitle: typeof health.windowTitle === 'string' ? health.windowTitle : undefined,
      isForeground: Boolean(health.isForeground),
      lastActivityUtcMs: typeof health.lastActivityUtcMs === 'number' ? health.lastActivityUtcMs : Date.now(),
      mainThreadId: typeof health.mainThreadId === 'number' ? health.mainThreadId : undefined,
      pendingQueue: typeof health.pendingQueue === 'number' ? health.pendingQueue : undefined,
      totalRequests: typeof health.totalRequests === 'number' ? health.totalRequests : undefined,
      uptimeSec: typeof health.uptimeSec === 'number' ? health.uptimeSec : undefined,
      authFailed,
      proofVerified: true,
      safetyMode: 'READ_ONLY',
      activeDoc,
      documents,
      connectedAt: nowIso,
      lastHeartbeat: nowIso,
      isSimulated: false,
      url: `http://127.0.0.1:${port}`,
    },
  };
}

async function runWindowsPythonInventory(): Promise<{ installed: InstalledCadVersion[]; processes: UnbridgedCadProcess[] }> {
  if (!IS_WIN) return { installed: [], processes: [] };
  const scriptPath = path.join(ROOT, 'backend', 'autocad_inventory.py');
  if (!fs.existsSync(scriptPath)) return { installed: [], processes: [] };
  return new Promise((resolve) => {
    const py = spawn('python', [scriptPath, '--json'], { windowsHide: true });
    let stdout = '';
    const MAX_STDOUT = 2 * 1024 * 1024;
    const timer = setTimeout(() => {
      try { py.kill(); } catch { /* ignore */ }
      resolve({ installed: [], processes: [] });
    }, 3500);
    py.stdout.on('data', (d) => {
      if (stdout.length < MAX_STDOUT) stdout += d.toString();
    });
    py.stderr.on('data', () => { /* drain stderr */ });
    py.on('error', () => { clearTimeout(timer); resolve({ installed: [], processes: [] }); });
    py.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !stdout.trim()) return resolve({ installed: [], processes: [] });
      try {
        const parsed = JSON.parse(stdout) as {
          installations?: Array<{ year?: number; productName?: string; name?: string; exePath?: string; series?: string; isLt?: boolean; tfm?: string; bundleDeployed?: boolean }>;
          processes?: Array<{ pid: number; name: string; year?: number; isLt?: boolean; title?: string }>;
        };
        const installed: InstalledCadVersion[] = (parsed.installations || [])
          .filter((i) => typeof i.exePath === 'string' && i.exePath.length > 0)
          .map((i, idx) => ({
            id: `win-inst-${i.year || 'x'}-${idx}`,
            year: i.year || 2026,
            variant: i.productName || i.name || `AutoCAD ${i.year || ''}`.trim(),
            series: i.series || 'R25',
            exePath: i.exePath || '',
            tfm: i.tfm || 'net8.0-windows',
            installed: true,
            isLt: Boolean(i.isLt),
            isSimulated: false,
            bundleDeployed: Boolean(i.bundleDeployed),
            runningInstances: 0,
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
    appId: EXPECTED_APP_ID,
    bundleName: EXPECTED_SERVICE,
    authHeader: AUTH_HEADER,
    commandGroup: DEFAULT_COMMAND_GROUP,
    commandPrefix: DEFAULT_COMMAND_PREFIX,
    productCode: DEFAULT_PRODUCT_CODE,
    upgradeCode: DEFAULT_UPGRADE_CODE,
    basePort: BASE_BRIDGE_PORT,
    portSpan: BRIDGE_PORT_SPAN,
    tokenHint: BRIDGE_TOKEN ? `${BRIDGE_TOKEN.slice(0, 6)}…` : 'non défini',
    simulationMode: state.simulationMode,
    autoScanEnabled: state.autoScanEnabled,
    autoScanIntervalSec: state.autoScanIntervalSec,
    activeSessionId: state.activeSessionId,
    activeDocument: state.activeDocument,
    selectedHandles: state.selectedHandles,
    sessions: state.sessions,
    conflicts: state.conflicts,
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

function isSameOriginOrLoopback(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser local client (e.g. C# plugin / curl)
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') return true;
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const hostHeader = String(req.headers.host || '').trim().toLowerCase();
    const originHost = parsed.host.toLowerCase();
    if (forwardedHost && originHost === forwardedHost) return true;
    if (hostHeader && originHost === hostHeader) return true;
    return false;
  } catch {
    return false;
  }
}

function timingSafeTokenMatch(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// CORS strictly limited to loopback origins with exact auth header
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', `Content-Type, ${AUTH_HEADER}, Authorization`);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  if (req.path.startsWith('/api/bridge/') && req.method !== 'GET' && !isSameOriginOrLoopback(req)) {
    return res.status(403).json({ ok: false, error: 'Origine non autorisée pour cette opération bridge.' });
  }
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws/bridge',
  maxPayload: 64 * 1024,
  verifyClient: (info, done) => {
    if (!isSameOriginOrLoopback(info.req)) {
      done(false, 403, 'Forbidden origin');
      return;
    }
    done(true);
  },
});

function broadcast(type: string, payload: unknown) {
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(message);
      } catch {
        // Ignore individual dropped client so remaining clients still receive updates
      }
    }
  }
}

async function performScan(customToken?: string) {
  const ports = activeScanPorts();
  const probeResults = await Promise.all(ports.map((p) => probeSessionPort(p, customToken)));
  const liveSessions = probeResults
    .map((r) => r.session)
    .filter((s): s is LiveCadSession => s !== null);
  const conflicts = probeResults
    .map((r) => r.conflict)
    .filter((c): c is BridgeConflict => c !== null);
  const winInv = await runWindowsPythonInventory();

  liveSessions.sort((a, b) => {
    if (a.isForeground !== b.isForeground) return a.isForeground ? -1 : 1;
    if (a.lastActivityUtcMs !== b.lastActivityUtcMs) return b.lastActivityUtcMs - a.lastActivityUtcMs;
    return a.port - b.port;
  });

  state.conflicts = conflicts;

  if (state.simulationMode && liveSessions.length === 0) {
    state.sessions = getDemoSessions();
    state.installedVersions = getDemoInstalledVersions();
    state.unbridgedProcesses = [
      { pid: 15112, name: 'acadlt.exe', year: 2025, isLt: true, windowTitle: 'AutoCAD LT 2025 - [Site_Plan.dwg]', inferredDocument: 'Site_Plan.dwg' },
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

  try {
    let t0 = Date.now();
    updateSequenceStep('detect_os', { status: 'running', detail: `Vérification plateforme & ${AUTH_HEADER}…` });
    await sleep(160);
    updateSequenceStep('detect_os', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: `${process.platform} (${os.arch()}) · App :${ACTIVE_PORT} · Jeton ${BRIDGE_TOKEN ? 'prêt' : 'absent'}`,
    });

    t0 = Date.now();
    updateSequenceStep('scan_installations', { status: 'running', detail: 'Recherche AutoCAD Full / LT / Architecture / Civil 3D…' });
    const winInv = await runWindowsPythonInventory();
    if (state.simulationMode && winInv.installed.length === 0) {
      state.installedVersions = getDemoInstalledVersions();
      await sleep(220);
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
          ? `${winInv.installed.length} installation(s) détectée(s)`
          : 'Scan registre Windows ignoré (hôte Linux/Cloud).',
      });
    }

    const ports = activeScanPorts();
    t0 = Date.now();
    updateSequenceStep('probe_loopback_ports', {
      status: 'running',
      detail: `Sonde HMAC /health?nonce= sur ${ports[0]}..${ports[ports.length - 1]} (${ports.length} ports)…`,
    });
    const probeResults = await Promise.all(ports.map((p) => probeSessionPort(p, opts?.token)));
    const liveSessions = probeResults.map((r) => r.session).filter((s): s is LiveCadSession => s !== null);
    state.conflicts = probeResults.map((r) => r.conflict).filter((c): c is BridgeConflict => c !== null);

    if (state.simulationMode && liveSessions.length === 0) {
      state.sessions = getDemoSessions();
      state.unbridgedProcesses = [
        { pid: 15112, name: 'acadlt.exe', year: 2025, isLt: true, windowTitle: 'AutoCAD LT 2025 - [Site_Plan.dwg]', inferredDocument: 'Site_Plan.dwg' },
      ];
      await sleep(200);
      updateSequenceStep('probe_loopback_ports', {
        status: 'done',
        durationMs: Date.now() - t0,
        detail: `${state.sessions.length} session(s) DEMO actives (${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + 1})`,
      });
    } else {
      state.sessions = liveSessions;
      state.unbridgedProcesses = winInv.processes.filter((proc) => !liveSessions.some((s) => s.pid && s.pid === proc.pid));
      updateSequenceStep('probe_loopback_ports', {
        status: state.conflicts.length > 0 && liveSessions.length === 0 ? 'error' : 'done',
        durationMs: Date.now() - t0,
        detail: liveSessions.length > 0
          ? `${liveSessions.length} session(s) ${EXPECTED_SERVICE} vérifiée(s) (HMAC OK)`
          : state.conflicts.length > 0
            ? `${state.conflicts.length} conflit(s) sur ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}`
            : `Aucun plugin ${EXPECTED_SERVICE} actif sur 127.0.0.1.`,
      });
    }

    t0 = Date.now();
    updateSequenceStep('launch_or_attach', { status: 'running', detail: 'Attachement à la session active…' });
    await sleep(160);
    if (opts?.launchVersionId) {
      const v = state.installedVersions.find((x) => x.id === opts.launchVersionId);
      if (v && v.isSimulated) {
        updateSequenceStep('launch_or_attach', { status: 'done', durationMs: Date.now() - t0, detail: `${v.variant} prêt (DEMO)` });
      } else if (v && IS_WIN && fs.existsSync(v.exePath)) {
        try {
          const child = spawn(v.exePath, [], { detached: true, stdio: 'ignore' });
          child.unref();
          updateSequenceStep('launch_or_attach', { status: 'done', durationMs: Date.now() - t0, detail: `Lancement réel PID ${child.pid ?? 'n/a'}` });
        } catch (err) {
          updateSequenceStep('launch_or_attach', { status: 'error', durationMs: Date.now() - t0, detail: `Échec lancement : ${(err as Error).message}` });
        }
      } else {
        updateSequenceStep('launch_or_attach', { status: 'skipped', durationMs: Date.now() - t0, detail: 'Exécutable local absent — utilisez DEMO ou DXF.' });
      }
    } else if (state.sessions.length > 0) {
      state.activeSessionId = state.sessions[0].id;
      state.activeDocument = state.sessions[0].activeDoc;
      updateSequenceStep('launch_or_attach', { status: 'done', durationMs: Date.now() - t0, detail: `Attaché à ${state.sessions[0].target}` });
    } else {
      updateSequenceStep('launch_or_attach', { status: 'skipped', durationMs: Date.now() - t0, detail: `En attente de ${DEFAULT_COMMAND_PREFIX}START dans AutoCAD.` });
    }

    t0 = Date.now();
    updateSequenceStep('handshake_ready', { status: 'running', detail: 'Activation /ws/bridge & /api/bridge/proxy/*…' });
    await sleep(140);
    updateSequenceStep('handshake_ready', {
      status: 'done',
      durationMs: Date.now() - t0,
      detail: `Proxy prêt · ${wss.clients.size} client(s) WS`,
    });
  } catch (err) {
    const runningStep = state.sequence.steps.find((s) => s.status === 'running');
    if (runningStep) {
      updateSequenceStep(runningStep.id, { status: 'error', detail: (err as Error).message || 'Erreur interne' });
    }
  } finally {
    state.sequence.running = false;
    state.sequence.finishedAt = new Date().toISOString();
    state.lastScanAt = state.sequence.finishedAt;
  }

  const evt = pushEvent(
    'system',
    'bridge:sequence',
    `Séquence ${EXPECTED_SERVICE} terminée (${state.sessions.length} session(s), ${state.conflicts.length} conflit(s)).`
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

// REST Endpoints (aligned with KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM)
app.get('/api/bridge/config', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    serverPort: ACTIVE_PORT,
    requestedPort: REQUESTED_PORT,
    wsPath: '/ws/bridge',
    hostOs: process.platform,
    isWindows: IS_WIN,
    appId: EXPECTED_APP_ID,
    bundleName: EXPECTED_SERVICE,
    authHeader: AUTH_HEADER,
    commandGroup: DEFAULT_COMMAND_GROUP,
    commandPrefix: DEFAULT_COMMAND_PREFIX,
    productCode: DEFAULT_PRODUCT_CODE,
    upgradeCode: DEFAULT_UPGRADE_CODE,
    basePort: BASE_BRIDGE_PORT,
    portSpan: BRIDGE_PORT_SPAN,
    scanPorts: activeScanPorts(),
    releases: ACAD_RELEASES,
  });
});

// Exact Flask-compatible discovery route
app.get('/api/bridge/sessions', async (_req: Request, res: Response) => {
  await performScan();
  res.json({
    ok: true,
    simulated: state.simulationMode && state.sessions.every((s) => s.isSimulated),
    windows: IS_WIN,
    basePort: BASE_BRIDGE_PORT,
    portSpan: BRIDGE_PORT_SPAN,
    appId: EXPECTED_APP_ID,
    service: EXPECTED_SERVICE,
    authHeader: AUTH_HEADER,
    sessions: state.sessions,
    conflicts: state.conflicts,
    unbridgedProcesses: state.unbridgedProcesses,
    installedVersions: state.installedVersions,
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
    `Scan ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1} : ${snapshot.sessions.length} session(s), ${snapshot.conflicts.length} conflit(s).`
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
      ? `Auto-détection en arrière-plan activée (${state.autoScanIntervalSec}s).`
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
      ? `Mode DEMO SIMULATION activé (sessions ${EXPECTED_SERVICE} fictives sur ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + 1}).`
      : 'Mode DEMO SIMULATION désactivé — retour au scan matériel réel uniquement.'
  );
  const snapshot = await performScan();
  broadcast('event:log', evt);
  res.json({ ok: true, ...snapshot });
});

app.post('/api/bridge/focus', async (req: Request, res: Response) => {
  const schema = z.object({ sessionId: z.string().min(1).max(160) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'sessionId requis.' });
  const session = state.sessions.find((s) => s.id === parsed.data.sessionId);
  if (!session) return res.status(404).json({ ok: false, error: 'Session AutoCAD introuvable.' });

  if (!session.isSimulated && isAllowedBridgePort(session.port)) {
    const { health, nonce } = await fetchBridgeHealth(session.port);
    if (!health || !verifyHealthProof(health, nonce, BRIDGE_TOKEN)) {
      return res.status(502).json({ ok: false, error: 'Identité du bridge non vérifiée (preuve HMAC invalide).' });
    }
    try {
      const up = await fetch(`http://127.0.0.1:${session.port}/api/v1/session/focus`, {
        method: 'POST',
        headers: buildBridgeOutboundHeaders(),
        body: '{}',
        signal: AbortSignal.timeout(4000),
      });
      if (!up.ok) {
        return res.status(502).json({ ok: false, error: `Refus focus fenêtre AutoCAD (HTTP ${up.status}).` });
      }
    } catch {
      return res.status(502).json({ ok: false, error: 'Impossible de mettre la fenêtre AutoCAD au premier plan.' });
    }
  }

  state.sessions = state.sessions.map((s) => ({ ...s, isForeground: s.id === session.id }));
  state.activeSessionId = session.id;
  state.activeDocument = session.activeDoc;

  const evt = pushEvent(
    'app→acad',
    'session:focus',
    `Focus fenêtre → ${session.target}${session.isSimulated ? ' [DEMO]' : ''}`,
    session.id
  );
  const snapshot = getSnapshot();
  broadcast('event:log', evt);
  broadcast('state:snapshot', snapshot);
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

  const requestedDoc = parsed.data.documentName?.trim() || undefined;
  const targetDoc = requestedDoc && session.documents.some((d) => d.name === requestedDoc)
    ? requestedDoc
    : session.activeDoc;

  // Exact C# plugin route: POST /api/v1/document/switch with { name, simulation: false }
  if (!session.isSimulated && isAllowedBridgePort(session.port)) {
    const { health, nonce } = await fetchBridgeHealth(session.port);
    if (!health || !verifyHealthProof(health, nonce, BRIDGE_TOKEN)) {
      return res.status(502).json({ ok: false, error: 'Identité du bridge non vérifiée (preuve HMAC invalide).' });
    }
    if (requestedDoc) {
      try {
        const up = await fetch(`http://127.0.0.1:${session.port}/api/v1/document/switch`, {
          method: 'POST',
          headers: buildBridgeOutboundHeaders(),
          body: JSON.stringify({ name: requestedDoc, simulation: false }),
          signal: AbortSignal.timeout(4000),
        });
        if (!up.ok) {
          return res.status(502).json({ ok: false, error: `Impossible de basculer le document (HTTP ${up.status}).` });
        }
      } catch {
        return res.status(502).json({ ok: false, error: 'Bridge AutoCAD injoignable lors du basculement de document.' });
      }
    }
  }

  state.activeSessionId = session.id;
  if (targetDoc) {
    session.documents = session.documents.map((d) => ({
      ...d,
      isActive: d.name === targetDoc,
    }));
    session.activeDoc = targetDoc;
  }
  state.activeDocument = session.activeDoc;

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
    const existing = state.sessions.find((s) => s.year === version.year);
    if (existing) {
      state.activeSessionId = existing.id;
      state.activeDocument = existing.activeDoc;
    } else {
      const usedPorts = new Set(state.sessions.map((s) => s.port));
      const nextPort = activeScanPorts().find((p) => !usedPorts.has(p)) ?? BASE_BRIDGE_PORT;
      const nowIso = new Date().toISOString();
      const simDoc = parsed.data.dwgPath ? path.basename(parsed.data.dwgPath) : `KJL_Terminal_T1_${version.year}.dwg`;
      const newSession: LiveCadSession = {
        id: `sim-acad-${version.year}-${nextPort}`,
        port: nextPort,
        pid: Math.floor(10000 + Math.random() * 20000),
        appId: EXPECTED_APP_ID,
        service: EXPECTED_SERVICE,
        version: '3.0.0',
        contractVersion: '1.3',
        year: version.year,
        variant: version.variant.replace(` ${version.year}`, ''),
        series: version.series,
        runtime: version.tfm.includes('10') ? '.NET 10.0' : version.tfm.includes('8') ? '.NET 8.0' : '.NET 4.8',
        target: `${version.series} (${version.year} / ${version.tfm})`,
        isForeground: true,
        lastActivityUtcMs: Date.now(),
        authFailed: false,
        proofVerified: false,
        safetyMode: 'READ_ONLY',
        activeDoc: simDoc,
        documents: [{ name: simDoc, path: `C:\\Projects\\KJL_T1\\${simDoc}`, isActive: true, saved: true, entityCount: 8420, units: 'm' }],
        connectedAt: nowIso,
        lastHeartbeat: nowIso,
        isSimulated: true,
      };
      state.sessions.push(newSession);
      state.activeSessionId = newSession.id;
      state.activeDocument = newSession.activeDoc;
    }
    const evt = pushEvent('app→acad', 'acad:launched', `Simulation : ${version.variant} lancé et connecté.`);
    const snapshot = getSnapshot();
    broadcast('event:log', evt);
    broadcast('state:snapshot', snapshot);
    return res.json({ ok: true, launched: true, ...snapshot });
  }

  if (!fs.existsSync(version.exePath)) {
    return res.status(404).json({ ok: false, error: `Exécutable introuvable : ${version.exePath}` });
  }
  const args: string[] = [];
  if (parsed.data.dwgPath) {
    const candidate = parsed.data.dwgPath.trim();
    const ext = path.extname(candidate).toLowerCase();
    if (!candidate.startsWith('-') && (ext === '.dwg' || ext === '.dxf') && fs.existsSync(candidate)) {
      args.push(path.resolve(candidate));
    }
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

// Relit le DXF fraîchement exporté par le Bridge (export-dxf / DxfOut) pour
// l'assistant d'import. Réservé aux chemins enregistrés lors d'un export
// réussi sur cet hôte (voir rememberExportedDxf) : aucun autre fichier du
// disque n'est accessible via cet endpoint.
app.post('/api/bridge/drawing-content', async (req: Request, res: Response) => {
  const schema = z.object({ path: z.string().min(1).max(500) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: 'Chemin DXF invalide.' });
  if (!isRememberedExportedDxf(parsed.data.path)) {
    return res.status(403).json({
      ok: false,
      error: 'DXF non autorisé : seul un fichier généré par un export-dxf (DxfOut) réussi sur cet hôte peut être relu. Convertissez d\'abord le DWG via le Bridge.',
    });
  }
  const resolved = path.resolve(parsed.data.path);
  if (!resolved.toLowerCase().endsWith('.dxf')) {
    return res.status(400).json({ ok: false, error: 'Extension .dxf attendue.' });
  }
  try {
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile()) {
      return res.status(404).json({ ok: false, error: 'DXF exporté introuvable.' });
    }
    if (stat.size <= DIRECT_DXF_READ_LIMIT_BYTES) {
      const content = await fs.promises.readFile(resolved, 'utf8');
      return res.json({ ok: true, fileName: path.basename(resolved), path: resolved, sizeBytes: stat.size, content });
    }
    // DXF volumineux : inspection en streaming (calques, entités et poids
    // approché par calque). Le navigateur choisira les calques à conserver
    // puis lira le DXF filtré via /drawing-content/filtered — le fichier
    // complet (plusieurs centaines de Mo) ne transite jamais par le navigateur.
    const inspection = await inspectDxfStream(dxfFileLines(resolved));
    return res.json({
      ok: true,
      tooLarge: true,
      fileName: path.basename(resolved),
      path: resolved,
      sizeBytes: stat.size,
      totalEntities: inspection.totalEntities,
      totalHeavyEntities: inspection.totalHeavyEntities ?? 0,
      layers: inspection.layers,
    });
  } catch {
    return res.status(404).json({ ok: false, error: 'DXF exporté introuvable.' });
  }
});

// Lecture filtrée d'un DXF exporté volumineux : seuls les calques choisis
// sont renvoyés (HEADER + TABLES + entités ENTITIES de ces calques).
app.post('/api/bridge/drawing-content/filtered', async (req: Request, res: Response) => {
  const schema = z.object({
    path: z.string().min(1).max(500),
    layers: z.array(z.string().min(1).max(255)).min(1).max(2000),
    stripHeavyEntities: z.boolean().optional(),
    preserveHatchPatterns: z.array(z.string().min(1).max(100)).max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: 'Requête de filtrage DXF invalide (chemin + liste de calques requise).' });
  }
  if (!isRememberedExportedDxf(parsed.data.path)) {
    return res.status(403).json({
      ok: false,
      error: 'DXF non autorisé : seul un fichier généré par un export-dxf (DxfOut) réussi sur cet hôte peut être relu. Convertissez d\'abord le DWG via le Bridge.',
    });
  }
  const resolved = path.resolve(parsed.data.path);
  if (!resolved.toLowerCase().endsWith('.dxf')) {
    return res.status(400).json({ ok: false, error: 'Extension .dxf attendue.' });
  }
  try {
    const stat = await fs.promises.stat(resolved);
    if (!stat.isFile()) {
      return res.status(404).json({ ok: false, error: 'DXF exporté introuvable.' });
    }
    const content = await collectFilteredDxf(
      dxfFileLines(resolved),
      new Set(parsed.data.layers),
      parsed.data.stripHeavyEntities
        ? {
            excludeEntityTypes: HEAVY_NON_ZONE_ENTITY_TYPES,
            preserveHatchLayerPatterns: parsed.data.preserveHatchPatterns,
          }
        : undefined,
    );
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > FILTERED_DXF_LIMIT_BYTES) {
      return res.status(413).json({
        ok: false,
        error: `DXF filtré trop volumineux (${Math.round(bytes / (1024 * 1024))} Mo > ${Math.round(FILTERED_DXF_LIMIT_BYTES / (1024 * 1024))} Mo) : activez l'allègement des entités lourdes, réduisez la sélection de calques, ou purgez le DWG dans AutoCAD (PURGE, AUDIT, détacher XREF/raster inutiles).`,
      });
    }
    return res.json({
      ok: true,
      fileName: path.basename(resolved),
      path: resolved,
      sizeBytes: bytes,
      keptLayers: parsed.data.layers.length,
      strippedHeavyEntities: Boolean(parsed.data.stripHeavyEntities),
      content,
    });
  } catch {
    return res.status(404).json({ ok: false, error: 'DXF exporté introuvable.' });
  }
});

// Réception d'un dessin (.dwg ou .dxf) choisi dans le navigateur : dépôt
// d'une copie temporaire sur l'hôte.
// - .dwg : renvoyé ensuite au flux Bridge habituel (document/open en lecture
//   seule sur cette copie — l'original n'est jamais touché). Même geste que
//   pour un DXF : aucun chemin n'est à saisir. Garder le mode « chemin hôte »
//   pour les plans dont les XREF relatifs vivent dans le dossier d'origine.
// - .dxf volumineux : enregistré comme DXF relisible (même registre que les
//   exports Bridge) afin que l'inspection/filtrage par calques en streaming
//   s'applique aussi aux DXF directs des grands projets, sans Bridge.
app.post('/api/bridge/drawing-upload', async (req: Request, res: Response) => {
  const rawName = String(req.query.filename ?? req.headers['x-kjl-filename'] ?? '');
  const safeName = sanitizeUploadFileName(rawName, ['.dwg', '.dxf']);
  if (!safeName) {
    return res.status(400).json({ ok: false, error: 'Nom de fichier invalide (extension .dwg ou .dxf requise).' });
  }
  const declaredLen = Number(req.headers['content-length'] ?? '');
  if (Number.isFinite(declaredLen) && declaredLen > DWG_UPLOAD_MAX_BYTES) {
    return res.status(413).json({
      ok: false,
      error: `Fichier trop volumineux (limite ${Math.round(DWG_UPLOAD_MAX_BYTES / (1024 * 1024))} Mo).`,
    });
  }

  let dir = '';
  let settled = false;
  const cleanupDir = async () => {
    if (!dir) return;
    const toRemove = dir;
    dir = '';
    try {
      await fs.promises.rm(toRemove, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  };
  const fail = async (status: number, error: string, ws?: fs.WriteStream) => {
    if (settled) return;
    settled = true;
    ws?.destroy();
    await cleanupDir();
    if (!res.headersSent) res.status(status).json({ ok: false, error });
  };

  try {
    const root = path.resolve(dwgUploadRoot());
    await cleanupOldDwgUploads(root);
    const stamp = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    dir = path.resolve(root, stamp);
    const target = path.resolve(dir, safeName);
    const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (!dir.startsWith(rootPrefix) || !target.startsWith(dir + path.sep)) {
      dir = '';
      return res.status(400).json({ ok: false, error: 'Destination de dépôt invalide.' });
    }
    await fs.promises.mkdir(dir, { recursive: true });
    const ws = fs.createWriteStream(target, { flags: 'wx' });
    let totalBytes = 0;

    ws.on('error', (err) => {
      console.error('[drawing-upload] write error:', err.message);
      void fail(500, 'Dépôt du dessin impossible sur l’hôte.', ws);
    });
    req.on('aborted', () => {
      void fail(400, 'Transfert interrompu avant la fin.', ws);
    });
    req.on('error', (err) => {
      console.error('[drawing-upload] stream error:', err.message);
      void fail(400, 'Lecture du flux de dépôt impossible.', ws);
    });
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > DWG_UPLOAD_MAX_BYTES) {
        req.pause();
        void fail(
          413,
          `Fichier trop volumineux (limite ${Math.round(DWG_UPLOAD_MAX_BYTES / (1024 * 1024))} Mo).`,
          ws,
        );
        return;
      }
      if (!ws.write(chunk)) {
        req.pause();
        ws.once('drain', () => {
          if (!settled) req.resume();
        });
      }
    });
    req.on('end', () => {
      if (settled) return;
      if (totalBytes === 0) {
        void fail(400, 'Corps de fichier vide : aucun fichier reçu.', ws);
        return;
      }
      ws.end();
    });
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      const extension = safeName.toLowerCase().endsWith('.dxf') ? '.dxf' : '.dwg';
      if (extension === '.dxf') {
        // DXF déposé éligible à l'inspection/filtrage par calques
        // (/drawing-content + /drawing-content/filtered), comme un export Bridge.
        rememberExportedDxf(target);
      }
      res.json({ ok: true, dwgPath: target, fileName: safeName, sizeBytes: totalBytes, extension });
    });
  } catch (err) {
    console.error('[drawing-upload] setup error:', (err as Error).message);
    await cleanupDir();
    if (!res.headersSent) {
      return res.status(500).json({ ok: false, error: 'Dépôt du dessin impossible sur l’hôte.' });
    }
  }
});

// Exact same-origin loopback proxy mirrored from backend/bridge_deployer.py:/proxy/<subpath>
app.all(/^\/api\/bridge\/proxy\/(.+)$/, async (req: Request, res: Response) => {
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Méthode non autorisée.' });
  }
  const rawSub = req.params[0] || '';
  if (rawSub.includes('..') || rawSub.includes('\\') || /%2f|%5c/i.test(rawSub)) {
    return res.status(400).json({ ok: false, error: 'Chemin proxy invalide.' });
  }
  const subpath = (`/${rawSub.replace(/^\/+/, '')}`).replace(/\/+$/, '') || '/';
  const allowed = PROXY_ROUTES[method];
  if (!allowed || !allowed.has(subpath)) {
    return res.status(404).json({ ok: false, error: `Route bridge non autorisée : ${subpath}`, code: 'PROXY_ROUTE_FORBIDDEN' });
  }

  const queryPortRaw = typeof req.query.port === 'string' && req.query.port.trim() !== '' ? req.query.port.trim() : undefined;
  const rawPort = Number(queryPortRaw ?? state.sessions.find((s) => s.id === state.activeSessionId)?.port ?? BASE_BRIDGE_PORT);
  if (!isAllowedBridgePort(rawPort)) {
    return res.status(403).json({
      ok: false,
      error: `Proxy limité à la plage bridge configurée (${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}).`,
    });
  }

  // Honest DEMO SIMULATION response only when simulationMode is explicitly ON and no real host is bound
  const matchingSim = state.sessions.find((s) => s.port === rawPort && s.isSimulated);
  if (state.simulationMode && matchingSim) {
    const sim = buildSimulatedProxyResponse(subpath, method, req.body, rawPort);
    const evt = pushEvent('app→acad', 'proxy:sim', `${method} ${subpath} (:${rawPort}) [DEMO]`, matchingSim.id);
    broadcast('event:log', evt);
    return res.status(sim.status).json(sim.data);
  }

  // Verify real bridge identity via HMAC-SHA256 /health?nonce= BEFORE sending X-KJL-Studio-Token
  const { health, nonce } = await fetchBridgeHealth(rawPort);
  if (!health) {
    return res.status(200).json({
      ok: false,
      offline: true,
      simulated: false,
      error: `Bridge ${EXPECTED_SERVICE} injoignable sur 127.0.0.1:${rawPort} (/health). Lancez AutoCAD + ${DEFAULT_COMMAND_PREFIX}START ou activez DEMO SIMULATION.`,
    });
  }
  const gotAppId = String(health.appId ?? '');
  const gotService = String(health.service ?? health.bundleName ?? '');
  if (gotAppId !== EXPECTED_APP_ID || gotService !== EXPECTED_SERVICE || !verifyHealthProof(health, nonce, BRIDGE_TOKEN)) {
    return res.status(502).json({
      ok: false,
      error: 'Identité du bridge non vérifiée (appId/service/preuve HMAC invalides).',
    });
  }

  // Preserve safe query params excluding routing control params
  const qs = new URLSearchParams();
  let paramCount = 0;
  for (const [k, v] of Object.entries(req.query)) {
    if (k === 'port' || k === 'expectedAppId' || k === 'expectedService') continue;
    if (typeof v === 'string' && v.length <= 200 && paramCount < 16) {
      qs.append(k, v);
      paramCount++;
    }
  }
  const targetUrl = `http://127.0.0.1:${rawPort}${subpath}${qs.toString() ? `?${qs.toString()}` : ''}`;

  const normPath = subpath.toLowerCase();
  // Budget de temps par route : l'ouverture d'un gros DWG (40 Mo+) et le
  // DxfOut qui produit un DXF de plusieurs centaines de Mo prennent des
  // minutes — des délais courts mentaient (« Bridge injoignable ») alors
  // qu'AutoCAD travaillait encore. Le dépassement est signalé honnêtement
  // (timeout: true) par le catch ci-dessous.
  const timeoutMs =
    normPath === '/api/v1/selection/interactive' || normPath === '/api/v1/selection/point'
      ? 300000
      : normPath === '/api/v1/document/export-dxf'
        ? 900000
        : normPath === '/api/v1/blocks/rename-selected'
          ? 120000
          : normPath === '/api/v1/document/open'
            ? 300000
            : 15000;

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers: buildBridgeOutboundHeaders(),
      body: method === 'POST' ? JSON.stringify(req.body ?? {}) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await upstream.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_PROXY_RESPONSE_BYTES) {
      return res.status(502).json({ ok: false, error: 'Réponse bridge trop volumineuse.' });
    }
    const ctype = (upstream.headers.get('content-type') || '').toLowerCase();
    if (!ctype.includes('application/json')) {
      return res.status(502).json({ ok: false, error: 'Réponse non-JSON reçue du bridge AutoCAD.' });
    }
    // Import Drawing : mémorise le DXF produit par DxfOut pour permettre sa
    // relecture par /api/bridge/drawing-content (cet hôte uniquement).
    if (method === 'POST' && normPath === '/api/v1/document/export-dxf') {
      try {
        const exported = JSON.parse(text) as { exported?: unknown; path?: unknown };
        if (exported.exported === true && typeof exported.path === 'string') {
          rememberExportedDxf(exported.path);
        }
      } catch {
        // Réponse non parsable : simplement pas d'enregistrement.
      }
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(upstream.status).send(text);
  } catch (err) {
    const errName = (err as Error).name;
    if (errName === 'TimeoutError' || errName === 'AbortError') {
      // Délai dépassé ≠ Bridge mort : sur un gros DWG, AutoCAD est souvent
      // simplement encore en train d'ouvrir/convertir. On le dit franchement.
      return res.status(200).json({
        ok: false,
        timeout: true,
        error: `Le Bridge n'a pas répondu dans les délais côté serveur (${Math.round(timeoutMs / 1000)} s sur ${subpath}). AutoCAD est peut-être encore en train de traiter le fichier : vérifiez qu'AutoCAD répond toujours, puis réessayez l'import.`,
      });
    }
    return res.status(200).json({
      ok: false,
      offline: true,
      error: `Bridge AutoCAD injoignable sur 127.0.0.1:${rawPort}${subpath} (${(err as Error).message}).`,
    });
  }
});

// Bi-directional endpoint for C#/.NET AutoCAD plugin events
app.post('/api/bridge/events', (req: Request, res: Response) => {
  const providedToken = String(req.headers[AUTH_HEADER.toLowerCase()] || '').trim();
  const remoteIp = String(req.socket.remoteAddress || '');
  const isLoopbackIp = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
  if (!isLoopbackIp || !timingSafeTokenMatch(providedToken, BRIDGE_TOKEN)) {
    return res.status(401).json({ ok: false, error: `Jeton ${AUTH_HEADER} invalide.` });
  }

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
  if (sessionId) {
    const sess = state.sessions.find((s) => s.id === sessionId);
    if (sess) {
      sess.lastHeartbeat = new Date().toISOString();
      sess.lastActivityUtcMs = Date.now();
    }
  }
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
    baseUrl: z.string().url().max(300),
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
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return res.status(400).json({ connected: false, error: 'Protocole http:// ou https:// requis.' });
  }
  if (u.username || u.password) {
    return res.status(400).json({ connected: false, error: 'Identifiants dans l’URL non autorisés.' });
  }
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
    return res.status(403).json({ connected: false, error: 'Sécurité : loopback 127.0.0.1 / localhost uniquement.' });
  }
  const targetPort = Number(u.port) || BASE_BRIDGE_PORT;
  if (!isAllowedBridgePort(targetPort)) {
    return res.status(403).json({
      connected: false,
      error: `Port hors plage ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}.`,
    });
  }
  const { session, conflict } = await probeSessionPort(targetPort, parsed.data.token);
  if (!session) {
    return res.json({
      connected: false,
      error: conflict
        ? conflict.reason
        : `Bridge ${EXPECTED_SERVICE} non détecté sur ${parsed.data.baseUrl}. Démarrez ${DEFAULT_COMMAND_PREFIX}START dans AutoCAD ou activez DEMO SIMULATION.`,
    });
  }
  const existingIdx = state.sessions.findIndex((s) => s.id === session.id || s.port === session.port);
  if (existingIdx >= 0) state.sessions[existingIdx] = session;
  else state.sessions.push(session);
  state.activeSessionId = session.id;
  state.activeDocument = session.activeDoc;
  const evt = pushEvent('acad→app', 'bridge:connected', `Connecté (HMAC OK) à ${session.target} (${session.url}).`, session.id);
  broadcast('event:log', evt);
  broadcast('state:snapshot', getSnapshot());
  return res.json({ connected: true, health: session });
});

const wsMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping'), payload: z.object({ sentAt: z.number().finite().optional() }).optional() }),
  z.object({ type: z.literal('selection:push'), payload: z.object({ handles: z.array(z.string().max(64)).max(200) }) }),
  z.object({ type: z.literal('zoom:push'), payload: z.object({ handles: z.array(z.string().max(64)).max(100) }) }),
  z.object({ type: z.literal('layer:push'), payload: z.object({ layerName: z.string().min(1).max(160), visible: z.boolean() }) }),
  z.object({ type: z.literal('sim:acad-event'), payload: z.object({ documentName: z.string().max(300).optional() }).optional() }),
]);

// Bi-directional WebSocket Hub
wss.on('connection', (ws) => {
  try {
    ws.send(JSON.stringify({ type: 'state:snapshot', payload: getSnapshot(), timestamp: new Date().toISOString() }));
  } catch {
    return;
  }

  ws.on('message', (raw) => {
    try {
      const json = JSON.parse(raw.toString());
      const parsed = wsMessageSchema.safeParse(json);
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({
          type: 'pong',
          payload: { sentAt: msg.payload?.sentAt ?? Date.now() },
          timestamp: new Date().toISOString(),
        }));
      } else if (msg.type === 'selection:push') {
        state.selectedHandles = msg.payload.handles;
        const evt = pushEvent('app→acad', 'selection:synced', `${state.selectedHandles.length} entité(s) synchronisée(s) vers AutoCAD.`);
        broadcast('selection:synced', { handles: state.selectedHandles, fromCad: false });
        broadcast('event:log', evt);
      } else if (msg.type === 'zoom:push') {
        const handles = msg.payload.handles;
        const evt = pushEvent('app→acad', 'zoom:sync', `Zoom demandé côté AutoCAD sur ${handles[0] ?? 'sélection'}.`);
        broadcast('zoom:synced', { handles, fromCad: false });
        broadcast('event:log', evt);
      } else if (msg.type === 'layer:push') {
        const evt = pushEvent('app→acad', 'layer:changed', `Calque "${msg.payload.layerName}" → ${msg.payload.visible ? 'visible' : 'masqué'}.`);
        broadcast('layer:synced', { layerName: msg.payload.layerName, visible: msg.payload.visible });
        broadcast('event:log', evt);
      } else if (msg.type === 'sim:acad-event' && state.simulationMode) {
        const docName = msg.payload?.documentName ?? state.activeDocument;
        const evt = pushEvent('acad→app', 'document:activated', `AutoCAD → App : basculement initié côté CAD vers ${docName ?? 'plan actif'} [DEMO]`);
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
  if (ACTIVE_PORT !== REQUESTED_PORT) {
    console.warn(
      `[KJL Airport] Le port ${REQUESTED_PORT} est déjà utilisé — cette instance écoute sur :${ACTIVE_PORT}. ` +
      'Un autre serveur tourne probablement déjà (fenêtre « npm run dev » laissée ouverte) : fermez-le pour éviter de servir un code périmé par erreur.',
    );
  }

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    // Port HMR résolu librement, avec le même décalage que le port HTTP :
    // sinon une deuxième instance échoue sur le port HMR par défaut de Vite
    // (24678) avec « WebSocket server error: Port 24678 is already in use ».
    const hmrEnabled = process.env.DISABLE_HMR !== 'true';
    const hmrPort = hmrEnabled
      ? await resolveDynamicPort(24678 + (ACTIVE_PORT - REQUESTED_PORT), HOST)
      : 0;
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrEnabled && hmrPort > 0 ? { port: hmrPort } : false,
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
    pushEvent('system', 'bridge:ready', `Hub ${EXPECTED_SERVICE} lié sur :${ACTIVE_PORT} (plage bridge ${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1}).`);
    console.log(
      `\n  KJL Airport Terminal & Plan Intelligence\n` +
      `  ├─ App + Bridge API : http://127.0.0.1:${ACTIVE_PORT}\n` +
      `  ├─ WebSocket Hub    : ws://127.0.0.1:${ACTIVE_PORT}/ws/bridge\n` +
      `  ├─ Loopback Proxy   : /api/bridge/proxy/* (${BASE_BRIDGE_PORT}..${BASE_BRIDGE_PORT + BRIDGE_PORT_SPAN - 1})\n` +
      `  ├─ Auth Header      : ${AUTH_HEADER} (${BRIDGE_TOKEN.slice(0, 6)}…)\n` +
      `  └─ Host Platform    : ${process.platform} (${IS_WIN ? 'Windows AutoCAD Scan Ready' : 'Cloud/Linux Safe Mode'})\n`
    );
  });
}

start().catch((err) => {
  console.error('[KJL Airport] Fatal server startup error:', err);
  process.exit(1);
});
