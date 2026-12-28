/**
 * Import Drawing (DWG & DXF) — orchestration via le Bridge V01.
 *
 * Flux DWG (le navigateur ne sait pas parser un DWG binaire) :
 *   1. POST /api/v1/document/open        (lecture seule, chemin hôte Windows)
 *   2. POST /api/v1/document/export-dxf  (Database.DxfOut côté AutoCAD)
 *   3. POST /api/bridge/drawing-content  (server.ts lit le DXF fraîchement
 *                                         exporté sur le même hôte Windows et
 *                                         le renvoie à l'assistant d'import)
 * Flux DXF : lecture locale directe, aucun Bridge requis (voir modal).
 *
 * Aucune réponse simulée (DEMO SIMULATION) n'est jamais présentée comme un
 * import réel : on s'arrête dès que le Bridge répond `simulated`/`simulation`.
 */
import { callBridgeProxy, type BridgeProxyResult } from './bridgeClient';

export type DrawingImportStepId = 'upload' | 'open' | 'export-dxf' | 'read-dxf';

export type DrawingImportStepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';

export interface DrawingImportStep {
  id: DrawingImportStepId;
  status: DrawingImportStepStatus;
  detail?: string;
}

export interface BridgeCallFn {
  (
    method: 'GET' | 'POST',
    endpointPath: string,
    body?: unknown,
    port?: number,
    timeoutMs?: number,
  ): Promise<BridgeProxyResult>;
}

/** Poids par calque d'un DXF volumineux, inspecté côté serveur en streaming. */
export interface ExportedDxfLayerInfo {
  name: string;
  entities: number;
  approxBytes: number;
  compactBytes?: number;
  heavyEntities?: number;
  hatchEntities?: number;
  hatchBytes?: number;
}

export interface ExportedDxfContent {
  ok: boolean;
  fileName?: string;
  content?: string;
  error?: string;
  /** Délai de lecture dépassé (fichier volumineux) — distinct d'une panne réseau. */
  timeout?: boolean;
  /** Taille du DXF exporté, en octets (quand le serveur la fournit). */
  sizeBytes?: number;
  /** True quand le DXF est trop volumineux pour être lu en entier par le navigateur. */
  tooLarge?: boolean;
  /** Calques disponibles pour un filtrage (présent si tooLarge). */
  layers?: ExportedDxfLayerInfo[];
  totalEntities?: number;
  totalHeavyEntities?: number;
}

/**
 * Budgets de temps du flux DWG. Un DWG de 40 Mo s'ouvre dans AutoCAD en
 * plusieurs dizaines de secondes/minutes et son DXF ASCII peut dépasser
 * 300 Mo : les anciens délais (60 s / 120 s / lecture 30 s) faisaient
 * échouer silencieusement tous les gros fichiers.
 */
export const DWG_UPLOAD_TIMEOUT_MS = 600000;
/**
 * En dessous de cette taille, un DXF choisi est lu directement dans le
 * navigateur (rapide) ; au-dessus, il transite par le serveur local qui
 * l'inspecte en streaming et ne renvoie que les calques choisis
 * (miroir de DIRECT_DXF_READ_LIMIT_BYTES côté server.ts).
 */
export const DXF_DIRECT_READ_LIMIT_BYTES = 40 * 1024 * 1024;
/** Plafond du DXF filtré renvoyé au navigateur (miroir de FILTERED_DXF_LIMIT_BYTES côté server.ts). */
export const DXF_FILTERED_LIMIT_BYTES = 120 * 1024 * 1024;
export const DWG_OPEN_TIMEOUT_MS = 300000;
export const DWG_EXPORT_TIMEOUT_MS = 900000;
export const DXF_READ_TIMEOUT_MS = 180000;
export const DXF_FILTERED_READ_TIMEOUT_MS = 600000;

export type FetchExportedDxfFn = (dxfPath: string) => Promise<ExportedDxfContent>;

export interface ImportDrawingViaBridgeOptions {
  /** Chemin DWG absolu côté hôte Windows AutoCAD, ex. C:\Plans\Terminal.dwg */
  dwgPath: string;
  /** Port loopback de la session Bridge active (défaut : session active côté serveur). */
  port?: number;
  /** Export DXF compact (6 décimales au lieu de 16 — fortement recommandé sur grands projets). */
  compact?: boolean;
  /** Annulation explicite côté navigateur. */
  signal?: AbortSignal;
  callBridge?: BridgeCallFn;
  fetchExportedDxf?: FetchExportedDxfFn;
  onProgress?: (steps: DrawingImportStep[]) => void;
}

export interface ImportDrawingViaBridgeResult {
  ok: boolean;
  /** Code stable pour l'UI. */
  code?: 'INVALID_PATH' | 'SIMULATION' | 'OFFLINE' | 'OPEN_FAILED' | 'EXPORT_FAILED' | 'READ_FAILED' | 'TIMEOUT' | 'NEEDS_LAYER_FILTER' | 'UPLOAD_FAILED';
  error?: string;
  fileName?: string;
  content?: string;
  dxfPath?: string;
  dwgPath?: string;
  /** Taille du DXF exporté (octets) quand elle est connue. */
  sizeBytes?: number;
  /** Calques proposés quand code = NEEDS_LAYER_FILTER (DXF trop volumineux). */
  layers?: ExportedDxfLayerInfo[];
  steps: DrawingImportStep[];
}

/** Formate une taille en Mo lisibles (« 287 Mo », « 3,5 Mo »). */
export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${Math.round(mb)} Mo`;
  return `${mb.toFixed(1).replace('.', ',')} Mo`;
}

/** Réponse Bridge signalant un délai dépassé (timeout honnête du proxy serveur). */
export function isTimeoutBridgeData(data: unknown): boolean {
  const rec = asRecord(data);
  return rec?.timeout === true;
}

const FORBIDDEN_PATH_CHARS = /["';|<>*?]/;

/**
 * Validation cliente d'un chemin DWG hôte Windows, alignée sur
 * BridgePathPolicy.ValidateSafePath du plugin C# (appelé en premier pour
 * échouer vite avec un message clair). Retourne null si le chemin est acceptable.
 */
export function validateWindowsDrawingPath(rawPath: string, expectedExt: '.dwg' | '.dxf'): string | null {
  const p = (rawPath ?? '').trim();
  if (!p) return 'Chemin DWG requis (ex. C:\\Plans\\Terminal.dwg).';
  if (p.includes('..')) return "Traversée '..' interdite dans le chemin.";
  if (FORBIDDEN_PATH_CHARS.test(p)) return 'Caractères interdits dans le chemin (" \' ; | < > * ?).';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(p)) return 'Caractères de contrôle interdits dans le chemin.';
  // Chemin absolu Windows uniquement : le Bridge tourne sous AutoCAD/Windows
  // et valide avec Path.GetFullPath + BridgePathPolicy (UNC refusé sauf racines autorisées).
  if (!/^[A-Za-z]:[\\/]/.test(p)) {
    return 'Chemin absolu Windows requis (ex. C:\\Plans\\Terminal.dwg) — les chemins relatifs et UNC ne sont pas acceptés par le Bridge.';
  }
  if (!p.toLowerCase().endsWith(expectedExt)) {
    return `Extension ${expectedExt} attendue : ${p}`;
  }
  return null;
}

/** Dérive le chemin du DXF exporté : même dossier, même nom, suffixe .kjl-import.dxf. */
export function deriveDxfExportPath(dwgPath: string): string {
  const p = (dwgPath ?? '').trim();
  if (!p.toLowerCase().endsWith('.dwg')) {
    throw new Error(`Extension .dwg attendue : ${p}`);
  }
  return `${p.slice(0, -4)}.kjl-import.dxf`;
}

/** Nom de base d'un chemin Windows ou POSIX. */
export function drawingBaseName(p: string): string {
  const parts = (p ?? '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function drawingExtension(fileName: string): string {
  const name = (fileName ?? '').trim().toLowerCase();
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx) : '';
}

type UnknownRecord = Record<string, unknown>;

function asRecord(data: unknown): UnknownRecord | null {
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as UnknownRecord) : null;
}

/** Une réponse Bridge est-elle une réponse DEMO SIMULATION (à ne jamais traiter comme réelle) ? */
export function isSimulatedBridgeData(data: unknown): boolean {
  const rec = asRecord(data);
  if (!rec) return false;
  if (rec.simulated === true) return true;
  // Le plugin C# renvoie { simulated: false, simulation: true|false } :
  // `simulation: true` = dry-run, aucun fichier n'a été ouvert/exporté.
  if (rec.simulation === true) return true;
  return false;
}

function bridgeErrorMessage(result: BridgeProxyResult, fallback: string): string {
  const rec = asRecord(result.data);
  const err = rec?.error;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (rec?.offline === true) return 'Bridge AutoCAD injoignable. Lancez AutoCAD + STARTDASHBOARD, ou activez DEMO SIMULATION pour tester sans AutoCAD réel.';
  return `${fallback} (HTTP ${result.status || 'hors ligne'}).`;
}

/**
 * Lit le DXF fraîchement exporté via server.ts. Le serveur n'accepte que les
 * chemins enregistrés lors d'un export-dxf réussi (registre à TTL), jamais
 * un chemin arbitraire du navigateur.
 */
function combineAbortSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!external) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeout, external]);
  }
  const ctrl = new AbortController();
  const abort = (reason?: unknown) => ctrl.abort(reason);
  if (external.aborted) abort(external.reason);
  else external.addEventListener('abort', () => abort(external.reason), { once: true });
  timeout.addEventListener('abort', () => abort(timeout.reason), { once: true });
  return ctrl.signal;
}

export async function fetchExportedDxfContent(
  dxfPath: string,
  timeoutMs: number = DXF_READ_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<ExportedDxfContent> {
  try {
    const res = await fetch('/api/bridge/drawing-content', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dxfPath }),
      signal: combineAbortSignal(timeoutMs, signal),
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const rec = asRecord(data);
    const sizeBytes = typeof rec?.sizeBytes === 'number' ? (rec.sizeBytes as number) : undefined;
    // DXF trop volumineux : le serveur a inspecté les calques en streaming
    // au lieu de renvoyer le fichier entier — l'UI propose le filtrage.
    if (res.ok && rec?.ok === true && rec?.tooLarge === true) {
      return {
        ok: true,
        tooLarge: true,
        sizeBytes,
        fileName: typeof rec.fileName === 'string' ? rec.fileName : drawingBaseName(dxfPath),
        layers: Array.isArray(rec.layers) ? (rec.layers as ExportedDxfLayerInfo[]) : [],
        totalEntities: typeof rec.totalEntities === 'number' ? (rec.totalEntities as number) : undefined,
        totalHeavyEntities: typeof rec.totalHeavyEntities === 'number' ? (rec.totalHeavyEntities as number) : undefined,
      };
    }
    if (!res.ok || rec?.ok !== true || typeof rec?.content !== 'string') {
      const err = typeof rec?.error === 'string' ? rec.error : `Lecture du DXF exporté impossible (HTTP ${res.status}).`;
      return { ok: false, error: err, sizeBytes };
    }
    return {
      ok: true,
      sizeBytes,
      fileName: typeof rec.fileName === 'string' ? rec.fileName : drawingBaseName(dxfPath),
      content: rec.content as string,
    };
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError';
    return {
      ok: false,
      timeout: timedOut,
      error: timedOut
        ? 'Lecture du DXF exporté trop longue (délai dépassé ou annulé). Le DXF est sans doute très volumineux : réessayez — le serveur proposera alors un filtrage par calques.'
        : `Lecture du DXF exporté impossible (${(err as Error).message}).`,
    };
  }
}

/**
 * Lit le DXF exporté filtré sur les calques choisis (gros DXF inspectés
 * côté serveur). Le serveur ne renvoie que HEADER + TABLES + les entités
 * des calques demandés.
 */
export async function fetchFilteredExportedDxfContent(
  dxfPath: string,
  layers: string[],
  options?: { stripHeavyEntities?: boolean; preserveHatchPatterns?: string[]; signal?: AbortSignal },
): Promise<ExportedDxfContent> {
  try {
    const payload: Record<string, unknown> = { path: dxfPath, layers };
    if (options?.stripHeavyEntities) payload.stripHeavyEntities = true;
    if (options?.preserveHatchPatterns && options.preserveHatchPatterns.length > 0) {
      payload.preserveHatchPatterns = options.preserveHatchPatterns;
    }
    const res = await fetch('/api/bridge/drawing-content/filtered', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: combineAbortSignal(DXF_FILTERED_READ_TIMEOUT_MS, options?.signal),
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const rec = asRecord(data);
    const sizeBytes = typeof rec?.sizeBytes === 'number' ? (rec.sizeBytes as number) : undefined;
    if (!res.ok || rec?.ok !== true || typeof rec?.content !== 'string') {
      const err = typeof rec?.error === 'string' ? rec.error : `Lecture du DXF filtré impossible (HTTP ${res.status}).`;
      return { ok: false, error: err, sizeBytes };
    }
    return {
      ok: true,
      sizeBytes,
      fileName: typeof rec.fileName === 'string' ? rec.fileName : drawingBaseName(dxfPath),
      content: rec.content as string,
    };
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError';
    return {
      ok: false,
      timeout: timedOut,
      error: timedOut
        ? 'Filtrage du DXF interrompu ou délai dépassé. Réduisez la sélection de calques ou activez l’allègement.'
        : `Lecture du DXF filtré impossible (${(err as Error).message}).`,
    };
  }
}

const STEP_LABELS: Record<DrawingImportStepId, string> = {
  upload: 'Envoi du DWG choisi à l’hôte AutoCAD (copie temporaire)',
  open: 'Ouverture du DWG dans AutoCAD (lecture seule)',
  'export-dxf': 'Export DXF via le Bridge (DxfOut)',
  'read-dxf': 'Lecture du DXF exporté',
};

function initialSteps(includeUpload = false): DrawingImportStep[] {
  const ids: DrawingImportStepId[] = includeUpload
    ? ['upload', 'open', 'export-dxf', 'read-dxf']
    : ['open', 'export-dxf', 'read-dxf'];
  return ids.map((id) => ({ id, status: 'pending' }));
}

/** Résultat de l'envoi d'un DWG choisi dans le navigateur vers l'hôte AutoCAD. */
export interface DwgUploadResult {
  ok: boolean;
  /** Chemin hôte absolu de la copie temporaire déposée par server.ts. */
  dwgPath?: string;
  fileName?: string;
  sizeBytes?: number;
  error?: string;
  timeout?: boolean;
}

export type UploadDwgFileFn = (file: File) => Promise<DwgUploadResult>;

/**
 * Envoie les octets du DWG choisi (même geste que la lecture directe d'un
 * DXF) à server.ts, qui dépose une copie temporaire sur l'hôte AutoCAD.
 * Le navigateur ne révèle jamais de chemin : aucun chemin n'est donc à
 * saisir par l'utilisateur pour ce flux.
 */
async function uploadDrawingFileToHost(
  file: File,
  timeoutMs: number = DWG_UPLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<DwgUploadResult> {
  try {
    const res = await fetch(`/api/bridge/drawing-upload?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
      signal: combineAbortSignal(timeoutMs, signal),
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const rec = asRecord(data);
    if (!res.ok || rec?.ok !== true || typeof rec?.dwgPath !== 'string') {
      const err = typeof rec?.error === 'string' ? rec.error : `Envoi du DWG impossible (HTTP ${res.status}).`;
      return { ok: false, error: err };
    }
    return {
      ok: true,
      dwgPath: rec.dwgPath as string,
      fileName: typeof rec.fileName === 'string' ? rec.fileName : file.name,
      sizeBytes: typeof rec.sizeBytes === 'number' ? (rec.sizeBytes as number) : file.size,
    };
  } catch (err) {
    const timedOut = (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError';
    return {
      ok: false,
      timeout: timedOut,
      error: timedOut
        ? 'Envoi du DWG trop long (délai dépassé ou annulé). Réessayez, ou utilisez le chemin hôte si le fichier est déjà sur la machine AutoCAD.'
        : `Envoi du DWG impossible (${(err as Error).message}).`,
    };
  }
}

export function uploadDwgFile(file: File, timeoutMs?: number, signal?: AbortSignal): Promise<DwgUploadResult> {
  return uploadDrawingFileToHost(file, timeoutMs, signal);
}

/** Même dépôt local que le DWG, pour les DXF directs trop volumineux à parser côté navigateur. */
export function uploadDxfFile(file: File, timeoutMs?: number, signal?: AbortSignal): Promise<DwgUploadResult> {
  return uploadDrawingFileToHost(file, timeoutMs, signal);
}

export interface ImportDwgFileViaBridgeOptions {
  /** Fichier DWG choisi dans le sélecteur (octets lus par le navigateur). */
  file: File;
  port?: number;
  compact?: boolean;
  signal?: AbortSignal;
  callBridge?: BridgeCallFn;
  fetchExportedDxf?: FetchExportedDxfFn;
  uploadFile?: UploadDwgFileFn;
  onProgress?: (steps: DrawingImportStep[]) => void;
}

/**
 * Flux DWG « fichier choisi » : envoi des octets à l'hôte AutoCAD (copie
 * temporaire déposée par server.ts), puis délégation au flux chemin
 * existant (document/open lecture seule → export-dxf → lecture/filtrage).
 * Aucun chemin n'est à saisir — même geste que pour un DXF.
 */
export async function importDwgFileViaBridge(
  options: ImportDwgFileViaBridgeOptions,
): Promise<ImportDrawingViaBridgeResult> {
  const uploadFn = options.uploadFile ?? ((f) => uploadDwgFile(f, undefined, options.signal));
  const uploadStep: DrawingImportStep = { id: 'upload', status: 'running' };
  const emitUpload = () => options.onProgress?.([{ ...uploadStep }]);
  emitUpload();

  const uploaded = await uploadFn(options.file);
  if (!uploaded.ok || !uploaded.dwgPath) {
    uploadStep.status = 'error';
    if (uploaded.error) uploadStep.detail = uploaded.error;
    emitUpload();
    return {
      ok: false,
      code: uploaded.timeout ? 'TIMEOUT' : 'UPLOAD_FAILED',
      error: uploaded.error ?? 'Envoi du DWG à l’hôte AutoCAD impossible.',
      steps: [{ ...uploadStep }],
    };
  }
  uploadStep.status = 'done';
  uploadStep.detail = uploaded.sizeBytes ? `${options.file.name} — ${formatMegabytes(uploaded.sizeBytes)}` : options.file.name;
  emitUpload();

  const result = await importDrawingViaBridge({
    dwgPath: uploaded.dwgPath,
    port: options.port,
    compact: options.compact,
    signal: options.signal,
    callBridge: options.callBridge,
    fetchExportedDxf: options.fetchExportedDxf,
    onProgress: (inner) => options.onProgress?.([{ ...uploadStep }, ...inner]),
  });
  return { ...result, steps: [{ ...uploadStep }, ...result.steps] };
}

/**
 * Convertit un DWG hôte Windows en contenu DXF ASCII importable,
 * via les endpoints Bridge V01 existants (sans nouveau endpoint C#).
 */
export async function importDrawingViaBridge(options: ImportDrawingViaBridgeOptions): Promise<ImportDrawingViaBridgeResult> {
  const dwgPath = (options.dwgPath ?? '').trim();
  const callBridge = options.callBridge ?? callBridgeProxy;
  const fetchContent = options.fetchExportedDxf ?? ((p) => fetchExportedDxfContent(p, undefined, options.signal));
  const steps = initialSteps();
  const emit = () => options.onProgress?.(steps.map((s) => ({ ...s })));
  const setStep = (id: DrawingImportStepId, status: DrawingImportStepStatus, detail?: string) => {
    const step = steps.find((s) => s.id === id);
    if (step) {
      step.status = status;
      if (detail) step.detail = detail;
    }
    emit();
  };
  const fail = (
    code: NonNullable<ImportDrawingViaBridgeResult['code']>,
    failedStep: DrawingImportStepId | null,
    error: string,
  ): ImportDrawingViaBridgeResult => {
    if (failedStep) setStep(failedStep, 'error', error);
    return { ok: false, code, error, dwgPath, steps };
  };

  emit();

  const pathError = validateWindowsDrawingPath(dwgPath, '.dwg');
  if (pathError) {
    return fail('INVALID_PATH', null, pathError);
  }
  const dxfPath = deriveDxfExportPath(dwgPath);

  // 1) document/open — lecture seule, le DWG source n'est jamais modifié.
  setStep('open', 'running');
  const openRes = await callBridge(
    'POST',
    '/api/v1/document/open',
    { path: dwgPath, readOnly: true, simulation: false },
    options.port,
    DWG_OPEN_TIMEOUT_MS,
  );
  if (isSimulatedBridgeData(openRes.data)) {
    setStep('export-dxf', 'skipped', 'DEMO SIMULATION');
    setStep('read-dxf', 'skipped', 'DEMO SIMULATION');
    return {
      ok: false,
      code: 'SIMULATION',
      error: "Bridge en DEMO SIMULATION : aucun DWG réel n'a été ouvert ni converti. Lancez AutoCAD Windows + le Bridge V01 (STARTDASHBOARD) pour importer un DWG, ou importez directement un fichier .dxf.",
      dwgPath,
      dxfPath,
      steps,
    };
  }
  if (!openRes.ok) {
    const rec = asRecord(openRes.data);
    return fail(
      isTimeoutBridgeData(openRes.data) ? 'TIMEOUT' : rec?.offline === true ? 'OFFLINE' : 'OPEN_FAILED',
      'open',
      bridgeErrorMessage(openRes, 'Ouverture du DWG refusée par le Bridge'),
    );
  }
  setStep('open', 'done', drawingBaseName(dwgPath));

  // 2) document/export-dxf — Database.DxfOut côté plugin C#.
  setStep('export-dxf', 'running');
  const exportPayload: Record<string, unknown> = { outputPath: dxfPath, simulation: false };
  if (options.compact) exportPayload.compact = true;
  const exportRes = await callBridge(
    'POST',
    '/api/v1/document/export-dxf',
    exportPayload,
    options.port,
    DWG_EXPORT_TIMEOUT_MS,
  );
  if (isSimulatedBridgeData(exportRes.data)) {
    setStep('read-dxf', 'skipped', 'DEMO SIMULATION');
    return fail(
      'SIMULATION',
      'export-dxf',
      "Bridge en DEMO SIMULATION : le DXF n'a pas été généré (DxfOut non exécuté).",
    );
  }
  const exportRec = asRecord(exportRes.data);
  const exportedPath = typeof exportRec?.path === 'string' ? (exportRec.path as string) : dxfPath;
  if (!exportRes.ok || exportRec?.exported !== true) {
    const rec = asRecord(exportRes.data);
    return fail(
      isTimeoutBridgeData(exportRes.data) ? 'TIMEOUT' : rec?.offline === true ? 'OFFLINE' : 'EXPORT_FAILED',
      'export-dxf',
      bridgeErrorMessage(exportRes, 'Export DXF (DxfOut) non confirmé par le Bridge'),
    );
  }
  const exportedSize = typeof exportRec?.sizeBytes === 'number' ? (exportRec.sizeBytes as number) : undefined;
  setStep('export-dxf', 'done', exportedSize ? `${exportedPath} — ${formatMegabytes(exportedSize)}` : exportedPath);

  // 3) Lecture du DXF exporté par server.ts (même hôte Windows que le Bridge).
  setStep('read-dxf', 'running');
  const content = await fetchContent(exportedPath);
  if (!content.ok) {
    return fail(
      content.timeout ? 'TIMEOUT' : 'READ_FAILED',
      'read-dxf',
      content.error ?? 'DXF exporté vide ou illisible.',
    );
  }
  if (content.tooLarge) {
    // DXF trop volumineux pour le navigateur : le serveur a inspecté les
    // calques en streaming ; l'UI propose de ne lire que les calques choisis.
    const sizeLabel = content.sizeBytes ? formatMegabytes(content.sizeBytes) : 'volumineux';
    setStep('read-dxf', 'done', `DXF de ${sizeLabel} — filtrage par calques requis`);
    return {
      ok: false,
      code: 'NEEDS_LAYER_FILTER',
      error: `DXF exporté trop volumineux (${sizeLabel}) pour être lu en entier par le navigateur : choisissez les calques à importer.`,
      dxfPath: exportedPath,
      dwgPath,
      sizeBytes: content.sizeBytes,
      layers: content.layers ?? [],
      steps,
    };
  }
  if (typeof content.content !== 'string' || !content.content) {
    return fail('READ_FAILED', 'read-dxf', content.error ?? 'DXF exporté vide ou illisible.');
  }
  setStep('read-dxf', 'done', content.fileName);

  return {
    ok: true,
    fileName: content.fileName ?? drawingBaseName(exportedPath),
    content: content.content,
    dxfPath: exportedPath,
    dwgPath,
    sizeBytes: content.sizeBytes,
    steps,
  };
}

export interface ImportLargeDxfViaServerOptions {
  file: File;
  signal?: AbortSignal;
  uploadFile?: UploadDwgFileFn;
  fetchContent?: FetchExportedDxfFn;
  onProgress?: (steps: DrawingImportStep[]) => void;
}

/**
 * Flux « gros DXF direct » (grands projets) : le DXF choisi dépasse la
 * limite de lecture navigateur — il est déposé sur l'hôte (server.ts),
 * inspecté en streaming, puis filtré par calques si nécessaire. Aucun
 * Bridge/AutoCAD requis : le DXF est déjà du texte. Réutilise les codes
 * de retour du flux Bridge (NEEDS_LAYER_FILTER compris) pour que la
 * modale partage un seul panneau de choix des calques.
 */
export async function importLargeDxfViaServer(
  options: ImportLargeDxfViaServerOptions,
): Promise<ImportDrawingViaBridgeResult> {
  const uploadFn = options.uploadFile ?? ((f) => uploadDxfFile(f, undefined, options.signal));
  const fetchContent = options.fetchContent ?? ((p) => fetchExportedDxfContent(p, undefined, options.signal));
  const steps: DrawingImportStep[] = [
    { id: 'upload', status: 'running' },
    { id: 'read-dxf', status: 'pending' },
  ];
  const emit = () => options.onProgress?.(steps.map((s) => ({ ...s })));
  const setStep = (id: DrawingImportStepId, status: DrawingImportStepStatus, detail?: string) => {
    const step = steps.find((s) => s.id === id);
    if (step) {
      step.status = status;
      if (detail) step.detail = detail;
    }
    emit();
  };
  emit();

  const uploaded = await uploadFn(options.file);
  if (!uploaded.ok || !uploaded.dwgPath) {
    return {
      ok: false,
      code: uploaded.timeout ? 'TIMEOUT' : 'UPLOAD_FAILED',
      error: uploaded.error ?? 'Envoi du DXF au serveur local impossible.',
      steps,
    };
  }
  const dxfPath = uploaded.dwgPath;
  setStep('upload', 'done', uploaded.sizeBytes ? `${options.file.name} — ${formatMegabytes(uploaded.sizeBytes)}` : options.file.name);

  setStep('read-dxf', 'running');
  const content = await fetchContent(dxfPath);
  if (!content.ok) {
    setStep('read-dxf', 'error', content.error);
    return {
      ok: false,
      code: content.timeout ? 'TIMEOUT' : 'READ_FAILED',
      error: content.error ?? 'DXF déposé illisible.',
      dxfPath,
      steps,
    };
  }
  if (content.tooLarge) {
    const sizeLabel = content.sizeBytes ? formatMegabytes(content.sizeBytes) : 'volumineux';
    setStep('read-dxf', 'done', `DXF de ${sizeLabel} — filtrage par calques requis`);
    return {
      ok: false,
      code: 'NEEDS_LAYER_FILTER',
      error: `DXF trop volumineux (${sizeLabel}) pour être lu en entier par le navigateur : choisissez les calques à importer.`,
      dxfPath,
      sizeBytes: content.sizeBytes,
      layers: content.layers ?? [],
      steps,
    };
  }
  if (typeof content.content !== 'string' || !content.content) {
    setStep('read-dxf', 'error', 'DXF déposé vide ou illisible.');
    return { ok: false, code: 'READ_FAILED', error: 'DXF déposé vide ou illisible.', dxfPath, steps };
  }
  setStep('read-dxf', 'done', content.fileName);
  return {
    ok: true,
    fileName: content.fileName ?? drawingBaseName(dxfPath),
    content: content.content,
    dxfPath,
    sizeBytes: content.sizeBytes,
    steps,
  };
}
