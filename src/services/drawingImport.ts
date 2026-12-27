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

export type DrawingImportStepId = 'open' | 'export-dxf' | 'read-dxf';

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

export interface ExportedDxfContent {
  ok: boolean;
  fileName?: string;
  content?: string;
  error?: string;
}

export type FetchExportedDxfFn = (dxfPath: string) => Promise<ExportedDxfContent>;

export interface ImportDrawingViaBridgeOptions {
  /** Chemin DWG absolu côté hôte Windows AutoCAD, ex. C:\Plans\Terminal.dwg */
  dwgPath: string;
  /** Port loopback de la session Bridge active (défaut : session active côté serveur). */
  port?: number;
  callBridge?: BridgeCallFn;
  fetchExportedDxf?: FetchExportedDxfFn;
  onProgress?: (steps: DrawingImportStep[]) => void;
}

export interface ImportDrawingViaBridgeResult {
  ok: boolean;
  /** Code stable pour l'UI. */
  code?: 'INVALID_PATH' | 'SIMULATION' | 'OFFLINE' | 'OPEN_FAILED' | 'EXPORT_FAILED' | 'READ_FAILED';
  error?: string;
  fileName?: string;
  content?: string;
  dxfPath?: string;
  dwgPath?: string;
  steps: DrawingImportStep[];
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
export async function fetchExportedDxfContent(dxfPath: string): Promise<ExportedDxfContent> {
  try {
    const res = await fetch('/api/bridge/drawing-content', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: dxfPath }),
      signal: AbortSignal.timeout(30000),
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const rec = asRecord(data);
    if (!res.ok || rec?.ok !== true || typeof rec?.content !== 'string') {
      const err = typeof rec?.error === 'string' ? rec.error : `Lecture du DXF exporté impossible (HTTP ${res.status}).`;
      return { ok: false, error: err };
    }
    return {
      ok: true,
      fileName: typeof rec.fileName === 'string' ? rec.fileName : drawingBaseName(dxfPath),
      content: rec.content as string,
    };
  } catch (err) {
    return { ok: false, error: `Lecture du DXF exporté impossible (${(err as Error).message}).` };
  }
}

const STEP_LABELS: Record<DrawingImportStepId, string> = {
  open: 'Ouverture du DWG dans AutoCAD (lecture seule)',
  'export-dxf': 'Export DXF via le Bridge (DxfOut)',
  'read-dxf': 'Lecture du DXF exporté',
};

function initialSteps(): DrawingImportStep[] {
  return (Object.keys(STEP_LABELS) as DrawingImportStepId[]).map((id) => ({ id, status: 'pending' }));
}

/**
 * Convertit un DWG hôte Windows en contenu DXF ASCII importable,
 * via les endpoints Bridge V01 existants (sans nouveau endpoint C#).
 */
export async function importDrawingViaBridge(options: ImportDrawingViaBridgeOptions): Promise<ImportDrawingViaBridgeResult> {
  const dwgPath = (options.dwgPath ?? '').trim();
  const callBridge = options.callBridge ?? callBridgeProxy;
  const fetchContent = options.fetchExportedDxf ?? fetchExportedDxfContent;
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
    60000,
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
      rec?.offline === true ? 'OFFLINE' : 'OPEN_FAILED',
      'open',
      bridgeErrorMessage(openRes, 'Ouverture du DWG refusée par le Bridge'),
    );
  }
  setStep('open', 'done', drawingBaseName(dwgPath));

  // 2) document/export-dxf — Database.DxfOut côté plugin C#.
  setStep('export-dxf', 'running');
  const exportRes = await callBridge(
    'POST',
    '/api/v1/document/export-dxf',
    { outputPath: dxfPath, simulation: false },
    options.port,
    120000,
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
      rec?.offline === true ? 'OFFLINE' : 'EXPORT_FAILED',
      'export-dxf',
      bridgeErrorMessage(exportRes, 'Export DXF (DxfOut) non confirmé par le Bridge'),
    );
  }
  setStep('export-dxf', 'done', exportedPath);

  // 3) Lecture du DXF exporté par server.ts (même hôte Windows que le Bridge).
  setStep('read-dxf', 'running');
  const content = await fetchContent(exportedPath);
  if (!content.ok || typeof content.content !== 'string' || !content.content) {
    return fail('READ_FAILED', 'read-dxf', content.error ?? 'DXF exporté vide ou illisible.');
  }
  setStep('read-dxf', 'done', content.fileName);

  return {
    ok: true,
    fileName: content.fileName ?? drawingBaseName(exportedPath),
    content: content.content,
    dxfPath: exportedPath,
    dwgPath,
    steps,
  };
}
