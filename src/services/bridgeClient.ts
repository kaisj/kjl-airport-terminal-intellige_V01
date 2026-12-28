/**
 * AutoCAD Real-Time Bridge Client (Same-Origin REST Proxy + Bi-Directional WebSocket)
 * Exact protocol parity with KJL_CADWORKFOLOW2_-ULTIMATE-2027_V4_GM (KjlAirportTerminalIntelBridge).
 * - Identity: kjl-airport-terminal-intel-bridge / KjlAirportTerminalIntelBridge
 * - Auth header injected server-side by /api/bridge/proxy/* (X-KJL-Studio-Token)
 * - Port range: 127.0.0.1:5280..5295 (span 16) with HMAC-SHA256 /health?nonce= challenge
 */

export interface LiveOpenDoc {
  name: string;
  path: string;
  identity?: string;
  isReadOnly?: boolean;
  isActive: boolean;
  saved?: boolean;
  entityCount?: number;
  units?: string;
}

export interface LiveCadSession {
  id: string;
  port: number;
  pid?: number;
  appId?: string;
  service?: string;
  version?: string;
  contractVersion?: string;
  year: number;
  variant: string;
  series: string;
  runtime: string;
  target: string;
  exePath?: string;
  windowTitle?: string;
  isForeground?: boolean;
  lastActivityUtcMs?: number;
  mainThreadId?: number;
  pendingQueue?: number;
  totalRequests?: number;
  uptimeSec?: number;
  authFailed?: boolean;
  proofVerified?: boolean;
  safetyMode: 'READ_ONLY' | 'CONTROLLED_SYNC' | 'ADVANCED_SYNC';
  activeDoc: string | null;
  documents: LiveOpenDoc[];
  connectedAt: string;
  lastHeartbeat: string;
  isSimulated: boolean;
  url?: string;
}

export interface BridgeConflict {
  port: number;
  reason: string;
  appId?: string;
  service?: string;
  pid?: number;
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
  runningInstances?: number;
}

export interface UnbridgedCadProcess {
  pid: number;
  name: string;
  year?: number;
  isLt: boolean;
  windowTitle: string;
  inferredDocument?: string | null;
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
  appId?: string;
  bundleName?: string;
  authHeader?: string;
  commandGroup?: string;
  commandPrefix?: string;
  productCode?: string;
  upgradeCode?: string;
  basePort?: number;
  portSpan?: number;
  tokenHint: string;
  simulationMode: boolean;
  autoScanEnabled: boolean;
  autoScanIntervalSec: number;
  activeSessionId: string | null;
  activeDocument: string | null;
  selectedHandles: string[];
  sessions: LiveCadSession[];
  conflicts?: BridgeConflict[];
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
  version?: string;
  pid?: number;
  proofVerified?: boolean;
}

export interface BridgeEndpointSpec {
  id: string;
  method: 'GET' | 'POST';
  path: string;
  category: 'Diagnostic' | 'Documents' | 'Calques' | 'Blocs' | 'Sélection' | 'Entités & QA' | 'Exécution';
  label: string;
  desc: string;
  sampleBody?: string;
}

export const BRIDGE_ENDPOINTS: BridgeEndpointSpec[] = [
  { id: 'health', method: 'GET', path: '/health', category: 'Diagnostic', label: 'Health Check', desc: 'État réel du serveur loopback (PID, version, TFM, simulated=false, preuve HMAC).' },
  { id: 'ping', method: 'GET', path: '/api/v1/ping?nonce=kjl_probe_1', category: 'Diagnostic', label: 'Ping Nonce', desc: 'Écho de nonce dynamique (preuve serveur vivant, anti-cache / anti-mock).' },
  { id: 'caps', method: 'GET', path: '/api/v1/capabilities', category: 'Diagnostic', label: 'Capabilities v1.3', desc: 'Contrat v1.3, endpoints exposés, support briques & pipeline atomique.' },
  { id: 'selftest', method: 'POST', path: '/api/v1/selftest', category: 'Diagnostic', label: 'Self-Test natif', desc: 'Thread principal + LockDocument + Handle roundtrip + rollback tr.Abort().', sampleBody: '{}' },
  { id: 'sessionFocus', method: 'POST', path: '/api/v1/session/focus', category: 'Diagnostic', label: 'Activer fenêtre AutoCAD', desc: 'Met au premier plan la session AutoCAD ciblée.', sampleBody: '{}' },
  { id: 'doc', method: 'GET', path: '/api/v1/document/active', category: 'Documents', label: 'Document actif', desc: 'Nom, chemin, unités, layout et limites EXTMIN/EXTMAX.' },
  { id: 'docList', method: 'GET', path: '/api/v1/documents', category: 'Documents', label: 'Documents ouverts', desc: 'Liste les DWG ouverts dans la session AutoCAD.' },
  { id: 'docSwitch', method: 'POST', path: '/api/v1/document/switch', category: 'Documents', label: 'Basculer document', desc: 'Active un autre document ouvert (protégé par simulation).', sampleBody: JSON.stringify({ name: 'KJL_Terminal_T1_L1_Airside.dwg', simulation: true }, null, 2) },
  { id: 'docOpen', method: 'POST', path: '/api/v1/document/open', category: 'Documents', label: 'Ouvrir un DWG', desc: 'Ouvre un DWG existant dans AutoCAD (lecture seule par défaut).', sampleBody: JSON.stringify({ path: 'C:\\Plans\\KJL_Terminal_T1.dwg', readOnly: true, simulation: true }, null, 2) },
  { id: 'exportPdf', method: 'POST', path: '/api/v1/document/export-pdf', category: 'Documents', label: 'Exporter en PDF', desc: 'Exporte le layout courant en PDF via PlotEngine.', sampleBody: JSON.stringify({ outputPath: 'C:\\Exports\\KJL_Terminal_T1.pdf', simulation: true }, null, 2) },
  { id: 'exportDxf', method: 'POST', path: '/api/v1/document/export-dxf', category: 'Documents', label: 'Exporter en DXF', desc: 'Exporte la base courante en DXF via Database.DxfOut.', sampleBody: JSON.stringify({ outputPath: 'C:\\Exports\\KJL_Terminal_T1.dxf', simulation: true }, null, 2) },
  { id: 'layers', method: 'GET', path: '/api/v1/layers', category: 'Calques', label: 'Lister les calques', desc: 'Table des calques (Handle hex, nom, état On/Lock/Freeze/Plot).' },
  { id: 'layerState', method: 'POST', path: '/api/v1/layers/state', category: 'Calques', label: 'État d’un calque', desc: 'Modifie On/Off, Lock, Freeze, couleur ACI ou CLAYER.', sampleBody: JSON.stringify({ name: 'STRUCTURE', on: true, locked: false, setCurrent: true, simulation: true }, null, 2) },
  { id: 'layerAudit', method: 'POST', path: '/api/v1/layers/audit', category: 'Calques', label: 'Audit standards calques', desc: 'Contrôle DEFPOINTS, calque 0, couleurs forcées et calques inutilisés.', sampleBody: '{}' },
  { id: 'blocks', method: 'GET', path: '/api/v1/blocks', category: 'Blocs', label: 'Lister les blocs', desc: 'Définitions de blocs, occurrences dynamiques, XREF et inutilisés.' },
  { id: 'blockReplace', method: 'POST', path: '/api/v1/blocks/replace', category: 'Blocs', label: 'Remplacer un bloc', desc: 'Remplace BlockTableRecord sur une liste de handles.', sampleBody: JSON.stringify({ handles: [], newBlock: 'CHK-COUNTER-01', confirmDestructive: false, simulation: true }, null, 2) },
  { id: 'blockRename', method: 'POST', path: '/api/v1/blocks/rename', category: 'Blocs', label: 'Renommer des blocs', desc: 'Renommage atomique de définitions BlockTableRecord.', sampleBody: JSON.stringify({ renames: [{ oldName: 'OLD_BLOC', newName: 'STD_BLOC' }], simulation: true }, null, 2) },
  { id: 'blockRenameSelected', method: 'POST', path: '/api/v1/blocks/rename-selected', category: 'Blocs', label: 'Renommer blocs sélectionnés', desc: 'Met à jour l’attribut MARK des blocs sélectionnés.', sampleBody: JSON.stringify({ items: [{ handle: '5B1', name: 'CHK-01', dx: 0, dy: 0, scale: 1, rotation: 0 }], attributeTag: 'MARK', createMissingAttribute: true, skipLocked: true, simulation: true }, null, 2) },
  { id: 'blockGridTagging', method: 'POST', path: '/api/v1/blocks/grid-tagging', category: 'Blocs', label: 'Étiqueter les axes', desc: 'Insère/met à jour les blocs d’étiquette d’axes en une transaction.', sampleBody: JSON.stringify({ blockName: 'KJL_TAG_AXE', attributeTag: 'AXE_LABEL', simulation: true, items: [{ action: 'INSERT', axisHandle: '2A07', axisLabel: '1', endpoint: 'bottom', layer: 'AXES', x: 150, y: 22, z: 0, rotation: 90, scale: 1 }] }, null, 2) },
  { id: 'select', method: 'POST', path: '/api/v1/selection/query', category: 'Sélection', label: 'Sélection filtrée', desc: 'Sélection multi-critères (space, skipLocked, excludeLayers, deduplicate, sortBy).', sampleBody: JSON.stringify({ logic: 'AND', space: 'Model', layer: 'STRUCTURE', skipLocked: true, skipFrozen: true, excludeLayers: 'DEFPOINTS', deduplicate: true, tolerance: 0.01, limit: 100 }, null, 2) },
  { id: 'selInteractive', method: 'POST', path: '/api/v1/selection/interactive', category: 'Sélection', label: 'Sélection interactive', desc: 'Invite l’utilisateur dans l’éditeur AutoCAD (GetSelection, délai 300s).', sampleBody: JSON.stringify({ message: 'Sélectionnez les entités dans AutoCAD :' }, null, 2) },
  { id: 'selPoint', method: 'POST', path: '/api/v1/selection/point', category: 'Sélection', label: 'Point interactif', desc: 'Invite à cliquer un point dans AutoCAD (GetPoint, délai 300s).', sampleBody: JSON.stringify({ message: 'Cliquez le point d’insertion dans AutoCAD :' }, null, 2) },
  { id: 'selPrevious', method: 'POST', path: '/api/v1/selection/previous', category: 'Sélection', label: 'Sélection précédente', desc: 'Lit le jeu de sélection PPrevious (SelectPrevious).', sampleBody: '{}' },
  { id: 'create', method: 'POST', path: '/api/v1/entities/create', category: 'Entités & QA', label: 'Créer une entité', desc: 'LINE, CIRCLE, LWPOLYLINE, TEXT, MTEXT, INSERT, TABLE.', sampleBody: JSON.stringify({ kind: 'CIRCLE', layer: 'KJL_ZONES', autoCreateLayer: true, x: 120, y: 60, radius: 8, colorIndex: 3, simulation: true }, null, 2) },
  { id: 'modify', method: 'POST', path: '/api/v1/entities/modify', category: 'Entités & QA', label: 'Modifier des entités', desc: 'MOVE, COPY, ROTATE, SCALE, MIRROR, CHANGE_LAYER, ERASE.', sampleBody: JSON.stringify({ op: 'COPY', handles: ['2A1F'], dx: 12, dy: 0, copies: 2, keepSource: true, skipLocked: true, simulation: true }, null, 2) },
  { id: 'annoFindReplace', method: 'POST', path: '/api/v1/annotations/find-replace', category: 'Entités & QA', label: 'Rechercher/Remplacer texte', desc: 'TEXT, MTEXT et attributs de blocs.', sampleBody: JSON.stringify({ handles: [], find: 'CHK-', replace: 'CHECKIN-', simulation: true }, null, 2) },
  { id: 'annoAudit', method: 'POST', path: '/api/v1/annotations/audit', category: 'Entités & QA', label: 'Audit annotations', desc: 'Vérifie textes vides et hauteurs hors bornes.', sampleBody: JSON.stringify({ minTextHeight: 15, maxTextHeight: 500 }, null, 2) },
  { id: 'audit', method: 'POST', path: '/api/v1/qa/audit', category: 'Entités & QA', label: 'Audit QA/QC', desc: 'DEFPOINTS, calque 0, longueur nulle, doublons OVERKILL.', sampleBody: JSON.stringify({ checkDefpoints: true, checkLayer0: true, checkZeroLength: true, checkDuplicates: true, tolerance: 0.01, autoFix: false, simulation: true }, null, 2) },
  { id: 'cmd', method: 'POST', path: '/api/v1/command/execute', category: 'Exécution', label: 'Exécuter commande', desc: 'SendStringToExecute vers AutoCAD (protégé par simulation).', sampleBody: JSON.stringify({ command: 'KJLASTUDIO_STATUS', simulation: true }, null, 2) },
  { id: 'txExecute', method: 'POST', path: '/api/v1/transaction/execute', category: 'Exécution', label: 'Transaction atomique', desc: 'Applique calque/couleur sous LockDocument + Transaction.', sampleBody: JSON.stringify({ handles: [], layer: 'STRUCTURE', simulation: true }, null, 2) },
  { id: 'pipeline', method: 'POST', path: '/api/v1/pipeline/execute', category: 'Exécution', label: 'Pipeline atomique', desc: 'Exécute une chaîne de briques sous un unique LockDocument.', sampleBody: JSON.stringify({ name: 'KJL-Terminal-QA', simulation: true, atomic: true, stopOnError: true, rollbackOnError: true, steps: [{ id: 's1', op: 'select', label: 'Sélection ModelSpace', params: { space: 'Model', limit: 200 } }, { id: 's2', op: 'skip_locked', label: 'Ignorer verrouillés', params: { skipFrozen: true } }, { id: 's3', op: 'overkill', label: 'Dédupliquer', params: { tolerance: 0.01 } }] }, null, 2) },
  { id: 'batchProcess', method: 'POST', path: '/api/v1/batch/process', category: 'Exécution', label: 'Traitement batch DWG', desc: 'Analyse plusieurs fichiers DWG via SideDatabase.', sampleBody: JSON.stringify({ folder: 'C:\\Projects\\KJL_T1', limit: 25, simulation: true }, null, 2) },
];

export interface BridgeProxyResult {
  ok: boolean;
  status: number;
  elapsedMs: number;
  simulated: boolean;
  url: string;
  data: unknown;
}

export interface BridgeSuiteProbe {
  id: string;
  label: string;
  method: 'GET' | 'POST';
  path: string;
  ok: boolean;
  status: number;
  elapsedMs: number;
  simulated: boolean;
  detail: string;
}

export function isAllowedLoopbackUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  } catch {
    return false;
  }
}

export async function callBridgeProxy(
  method: 'GET' | 'POST',
  endpointPath: string,
  body?: unknown,
  port?: number,
  timeoutMs = 16000
): Promise<BridgeProxyResult> {
  const clean = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const [pathname, qs] = clean.split('?', 2);
  if (pathname.includes('..') || pathname.includes('\\') || /%2f|%5c/i.test(pathname)) {
    return {
      ok: false,
      status: 400,
      elapsedMs: 0,
      simulated: false,
      url: '',
      data: { ok: false, error: 'Chemin endpoint bridge invalide.' },
    };
  }
  const params = new URLSearchParams(qs || '');
  if (port && Number.isInteger(port)) params.set('port', String(port));
  const query = params.toString();
  const url = `/api/bridge/proxy${pathname}${query ? `?${query}` : ''}`;

  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const elapsedMs = Math.round(performance.now() - t0);
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = { ok: false, error: 'Réponse non-JSON reçue du proxy.' };
    }
    const simulated = Boolean(data && typeof data === 'object' && (data as { simulated?: boolean }).simulated === true);
    const dataObj = data && typeof data === 'object' ? (data as { ok?: boolean; offline?: boolean }) : null;
    const ok = res.ok && dataObj?.ok !== false;
    const status = dataObj?.offline === true ? 0 : res.status;
    return { ok, status, elapsedMs, simulated, url, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      elapsedMs: Math.round(performance.now() - t0),
      simulated: false,
      url,
      data: { ok: false, error: (err as Error).message },
    };
  }
}

export async function runBridgeTestSuite(
  port?: number,
  onProgress?: (probes: BridgeSuiteProbe[]) => void
): Promise<BridgeSuiteProbe[]> {
  const nonce = `kjl_${Date.now().toString(36)}`;
  const specs: Array<{ id: string; label: string; method: 'GET' | 'POST'; path: string }> = [
    { id: 'health', label: 'Identité /health', method: 'GET', path: '/health' },
    { id: 'ping', label: 'Écho /api/v1/ping (nonce)', method: 'GET', path: `/api/v1/ping?nonce=${nonce}` },
    { id: 'caps', label: 'Capabilities v1.3', method: 'GET', path: '/api/v1/capabilities' },
    { id: 'selftest', label: 'Auto-test natif (LockDocument)', method: 'POST', path: '/api/v1/selftest' },
    { id: 'doc', label: 'Document actif', method: 'GET', path: '/api/v1/document/active' },
    { id: 'docs', label: 'Liste documents ouverts', method: 'GET', path: '/api/v1/documents' },
    { id: 'layers', label: 'Table des calques', method: 'GET', path: '/api/v1/layers' },
    { id: 'blocks', label: 'Catalogue des blocs', method: 'GET', path: '/api/v1/blocks' },
  ];

  const results: BridgeSuiteProbe[] = [];
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const r = await callBridgeProxy(s.method, s.path, s.method === 'POST' ? {} : undefined, port, 8000);
    const errMsg = r.data && typeof r.data === 'object' ? String((r.data as { error?: string }).error || '') : '';
    results.push({
      id: s.id,
      label: s.label,
      method: s.method,
      path: s.path,
      ok: r.ok,
      status: r.status,
      elapsedMs: r.elapsedMs,
      simulated: r.simulated,
      detail: r.ok
        ? (r.simulated ? 'DEMO SIMULATION' : 'OK (natif vérifié)')
        : (errMsg || (r.status === 0 ? 'Bridge hors ligne' : `HTTP ${r.status}`)),
    });
    onProgress?.([...results]);

    // Stop immediately if /health failed to avoid spamming doomed requests to an offline bridge.
    if (i === 0 && !r.ok) {
      for (let j = 1; j < specs.length; j++) {
        const rest = specs[j];
        results.push({
          id: rest.id,
          label: rest.label,
          method: rest.method,
          path: rest.path,
          ok: false,
          status: 0,
          elapsedMs: 0,
          simulated: false,
          detail: 'Ignoré (bridge hors ligne)',
        });
      }
      onProgress?.([...results]);
      break;
    }
  }
  return results;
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

export async function focusBridgeSession(
  sessionId: string
): Promise<{ ok: boolean; snapshot?: BridgeSnapshot; error?: string }> {
  try {
    const res = await fetch('/api/bridge/focus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    const data = (await res.json()) as BridgeSnapshot & { ok?: boolean; error?: string };
    if (!res.ok || data.ok === false) return { ok: false, error: data.error || `HTTP ${res.status}` };
    return { ok: true, snapshot: data };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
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
  let connectTimer: number | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let reconnectDelayMs = 2500;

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
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
      ws = socket;
    } catch {
      handlers.onStatusChange?.(false);
      return;
    }

    socket.onopen = () => {
      if (closed) {
        socket.close();
        return;
      }
      reconnectDelayMs = 2500;
      handlers.onStatusChange?.(true);
      stopPing();
      const sendPing = () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', payload: { sentAt: Date.now() } }));
        }
      };
      sendPing();
      pingTimer = window.setInterval(sendPing, 8000);
    };

    socket.onmessage = (ev) => {
      if (closed) return;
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

    socket.onclose = () => {
      stopPing();
      if (ws === socket) ws = null;
      handlers.onStatusChange?.(false);
      if (!closed) {
        reconnectTimer = window.setTimeout(open, reconnectDelayMs);
        reconnectDelayMs = Math.min(30000, Math.round(reconnectDelayMs * 1.8));
      }
    };

    socket.onerror = () => {
      if (socket.readyState === WebSocket.OPEN) socket.close();
    };
  };

  // Defer slightly so React StrictMode dev unmount cancels cleanly before opening a socket.
  connectTimer = window.setTimeout(open, 60);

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
      if (connectTimer !== null) window.clearTimeout(connectTimer);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
      ws = null;
    },
  };
}
