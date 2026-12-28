import { describe, expect, it } from 'vitest';
import {
  deriveDxfExportPath,
  drawingExtension,
  DWG_EXPORT_TIMEOUT_MS,
  DWG_OPEN_TIMEOUT_MS,
  fetchFilteredExportedDxfContent,
  formatMegabytes,
  importDrawingViaBridge,
  importDwgFileViaBridge,
  importLargeDxfViaServer,
  uploadDwgFile,
  uploadDxfFile,
  isSimulatedBridgeData,
  validateWindowsDrawingPath,
  type BridgeCallFn,
  type ImportDrawingViaBridgeOptions,
} from '../src/services/drawingImport';
import type { BridgeProxyResult } from '../src/services/bridgeClient';

function proxyResult(data: unknown, ok = true, status = 200): BridgeProxyResult {
  return { ok, status, elapsedMs: 1, simulated: false, url: '', data };
}

interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
  port?: number;
  timeoutMs?: number;
}

function fakeBridge(handler: (path: string) => BridgeProxyResult) {
  const calls: RecordedCall[] = [];
  const callBridge: BridgeCallFn = async (method, path, body, port, timeoutMs) => {
    calls.push({ method, path, body, port, timeoutMs });
    return handler(path);
  };
  return { calls, callBridge };
}

const DWG = 'C:\\Plans\\Terminal_T1.dwg';
const DXF_OUT = 'C:\\Plans\\Terminal_T1.kjl-import.dxf';

describe('drawingImport paths', () => {
  it('derives the exported DXF path next to the DWG', () => {
    expect(deriveDxfExportPath(DWG)).toBe(DXF_OUT);
    expect(deriveDxfExportPath('C:/Plans/A.DWG')).toBe('C:/Plans/A.kjl-import.dxf');
    expect(() => deriveDxfExportPath('C:\\Plans\\a.dxf')).toThrow(/\.dwg/);
  });

  it('validates absolute Windows DWG paths like the Bridge policy', () => {
    expect(validateWindowsDrawingPath(DWG, '.dwg')).toBeNull();
    expect(validateWindowsDrawingPath('C:/Plans/a.dwg', '.dwg')).toBeNull();
    expect(validateWindowsDrawingPath('Plans\\a.dwg', '.dwg')).toMatch(/absolu Windows/);
    expect(validateWindowsDrawingPath('\\\\server\\share\\a.dwg', '.dwg')).toMatch(/absolu Windows/);
    expect(validateWindowsDrawingPath('C:\\Plans\\a.dxf', '.dwg')).toMatch(/Extension \.dwg/);
    expect(validateWindowsDrawingPath('C:\\Plans\\..\\a.dwg', '.dwg')).toMatch(/Traversée/);
    expect(validateWindowsDrawingPath('C:\\Plans\\a;b.dwg', '.dwg')).toMatch(/Caractères interdits/);
    expect(validateWindowsDrawingPath('', '.dwg')).toMatch(/requis/);
  });

  it('classifies extensions case-insensitively', () => {
    expect(drawingExtension('Plan.DWG')).toBe('.dwg');
    expect(drawingExtension('plan.Dxf')).toBe('.dxf');
    expect(drawingExtension('plan')).toBe('');
  });

  it('detects simulated bridge payloads', () => {
    expect(isSimulatedBridgeData({ simulated: true })).toBe(true);
    expect(isSimulatedBridgeData({ simulated: false, simulation: true })).toBe(true);
    expect(isSimulatedBridgeData({ simulated: false, simulation: false, exported: true })).toBe(false);
    expect(isSimulatedBridgeData(null)).toBe(false);
  });
});

describe('importDrawingViaBridge (document/open + export-dxf/DxfOut)', () => {
  const opts = (extra: Partial<ImportDrawingViaBridgeOptions>): ImportDrawingViaBridgeOptions => ({
    dwgPath: DWG,
    port: 5280,
    fetchExportedDxf: async (p) => ({ ok: true, fileName: 'Terminal_T1.kjl-import.dxf', content: `0\nSECTION\n${p}` }),
    ...extra,
  });

  it('opens read-only, exports DXF, then reads the exported file — in order', async () => {
    const { calls, callBridge } = fakeBridge((path) => {
      if (path === '/api/v1/document/open') {
        return proxyResult({ ok: true, simulated: false, simulation: false, opened: true, document: { name: 'Terminal_T1.dwg', path: DWG } });
      }
      if (path === '/api/v1/document/export-dxf') {
        return proxyResult({ ok: true, simulated: false, simulation: false, exported: true, path: DXF_OUT });
      }
      throw new Error(`unexpected ${path}`);
    });

    const result = await importDrawingViaBridge(opts({ callBridge }));

    expect(result.ok).toBe(true);
    expect(result.fileName).toBe('Terminal_T1.kjl-import.dxf');
    expect(result.content).toContain('SECTION');
    expect(calls.map((c) => c.path)).toEqual(['/api/v1/document/open', '/api/v1/document/export-dxf']);
    expect(calls[0].body).toEqual({ path: DWG, readOnly: true, simulation: false });
    expect(calls[1].body).toEqual({ outputPath: DXF_OUT, simulation: false });
    expect(calls.every((c) => c.port === 5280)).toBe(true);
    expect(result.steps.map((s) => s.status)).toEqual(['done', 'done', 'done']);
  });

  it('stops before export when the bridge answers in DEMO SIMULATION', async () => {
    const { calls, callBridge } = fakeBridge(() =>
      proxyResult({ ok: true, simulated: true, note: 'DEMO' })
    );
    let contentFetched = false;
    const result = await importDrawingViaBridge(opts({
      callBridge,
      fetchExportedDxf: async () => {
        contentFetched = true;
        return { ok: true, content: 'should-not-be-read' };
      },
    }));

    expect(result.ok).toBe(false);
    expect(result.code).toBe('SIMULATION');
    expect(result.error).toMatch(/DEMO SIMULATION/);
    expect(calls).toHaveLength(1);
    expect(contentFetched).toBe(false);
  });

  it('stops before export-dxf when the bridge is offline', async () => {
    // Même forme que le proxy réel : HTTP 200 + { ok:false, offline:true }
    // → callBridgeProxy normalise en ok:false, status:0.
    const { calls, callBridge } = fakeBridge(() =>
      proxyResult({ ok: false, offline: true, error: 'Bridge injoignable sur 127.0.0.1:5280' }, false, 0)
    );
    const result = await importDrawingViaBridge(opts({ callBridge }));

    expect(result.ok).toBe(false);
    expect(result.code).toBe('OFFLINE');
    expect(calls).toHaveLength(1);
    expect(result.steps.find((s) => s.id === 'open')?.status).toBe('error');
  });

  it('fails honestly when DxfOut does not confirm the export', async () => {
    const { callBridge } = fakeBridge((path) =>
      path === '/api/v1/document/open'
        ? proxyResult({ ok: true, simulated: false, simulation: false, opened: false, alreadyOpen: true })
        : proxyResult({ ok: true, simulated: false, simulation: true, exported: false, path: DXF_OUT })
    );
    const result = await importDrawingViaBridge(opts({ callBridge }));

    expect(result.ok).toBe(false);
    expect(result.code).toBe('SIMULATION');
    expect(result.steps.find((s) => s.id === 'export-dxf')?.status).toBe('error');
  });

  it('propagates a read failure of the exported DXF', async () => {
    const { callBridge } = fakeBridge((path) =>
      path === '/api/v1/document/open'
        ? proxyResult({ ok: true, simulated: false, simulation: false, opened: true })
        : proxyResult({ ok: true, simulated: false, simulation: false, exported: true, path: DXF_OUT })
    );
    const result = await importDrawingViaBridge(opts({
      callBridge,
      fetchExportedDxf: async () => ({ ok: false, error: 'DXF non autorisé : seul un fichier généré par un export-dxf réussi peut être relu.' }),
    }));

    expect(result.ok).toBe(false);
    expect(result.code).toBe('READ_FAILED');
    expect(result.error).toMatch(/non autorisé/);
  });

  it('rejects an invalid DWG path without calling the bridge', async () => {
    const { calls, callBridge } = fakeBridge(() => proxyResult({ ok: true }));
    const result = await importDrawingViaBridge(opts({ dwgPath: 'relative\\plan.dwg', callBridge }));

    expect(result.ok).toBe(false);
    expect(result.code).toBe('INVALID_PATH');
    expect(calls).toHaveLength(0);
  });
});

describe('drawingImport — gros DWG (DXF volumineux)', () => {
  it('passes minute-scale timeouts to document/open (5 min) and export-dxf (15 min)', async () => {
    const { calls, callBridge } = fakeBridge((path) => {
      if (path.includes('document/open')) return proxyResult({ ok: true });
      if (path.includes('export-dxf')) {
        return proxyResult({ ok: true, exported: true, path: DXF_OUT, sizeBytes: 287 * 1024 * 1024 });
      }
      return proxyResult({ ok: true });
    });
    const result = await importDrawingViaBridge({
      dwgPath: DWG,
      callBridge,
      fetchExportedDxf: async () => ({ ok: true, fileName: 'Terminal_T1.kjl-import.dxf', content: '0\nEOF\n' }),
    });
    expect(result.ok).toBe(true);
    const openCall = calls.find((c) => c.path.includes('document/open'));
    const exportCall = calls.find((c) => c.path.includes('export-dxf'));
    expect(openCall?.timeoutMs).toBe(DWG_OPEN_TIMEOUT_MS);
    expect(DWG_OPEN_TIMEOUT_MS).toBe(300000);
    expect(exportCall?.timeoutMs).toBe(DWG_EXPORT_TIMEOUT_MS);
    expect(DWG_EXPORT_TIMEOUT_MS).toBe(900000);
    // La taille du DXF exporté (plusieurs centaines de Mo) est annoncée dans l'étape.
    const exportStep = result.steps.find((s) => s.id === 'export-dxf');
    expect(exportStep?.detail).toContain('287 Mo');
  });

  it('maps an honest proxy timeout to code TIMEOUT instead of a misleading offline error', async () => {
    const { callBridge } = fakeBridge((path) => {
      if (path.includes('document/open')) {
        return proxyResult(
          { ok: false, timeout: true, error: 'Le Bridge n\u2019a pas répondu dans les délais côté serveur (300 s)' },
          false,
        );
      }
      return proxyResult({ ok: true });
    });
    const result = await importDrawingViaBridge({ dwgPath: DWG, callBridge });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('TIMEOUT');
    expect(result.error).toContain('délais');
  });

  it('returns NEEDS_LAYER_FILTER with server-inspected layers when the exported DXF is huge', async () => {
    const { callBridge } = fakeBridge((path) => {
      if (path.includes('export-dxf')) return proxyResult({ ok: true, exported: true, path: DXF_OUT, sizeBytes: 300 * 1024 * 1024 });
      return proxyResult({ ok: true });
    });
    const result = await importDrawingViaBridge({
      dwgPath: DWG,
      callBridge,
      fetchExportedDxf: async () => ({
        ok: true,
        tooLarge: true,
        sizeBytes: 300 * 1024 * 1024,
        layers: [
          { name: 'A-PLAN', entities: 120000, approxBytes: 200 * 1024 * 1024 },
          { name: '0', entities: 5, approxBytes: 1000 },
        ],
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('NEEDS_LAYER_FILTER');
    expect(result.dxfPath).toBe(DXF_OUT);
    expect(result.layers?.map((l) => l.name)).toEqual(['A-PLAN', '0']);
    const readStep = result.steps.find((s) => s.id === 'read-dxf');
    expect(readStep?.status).toBe('done');
    expect(readStep?.detail).toContain('300 Mo');
  });

  it('formats megabyte sizes readably', () => {
    expect(formatMegabytes(300 * 1024 * 1024)).toBe('300 Mo');
    expect(formatMegabytes(Math.round(3.5 * 1024 * 1024))).toBe('3,5 Mo');
    expect(formatMegabytes(512 * 1024)).toBe('0,5 Mo');
    expect(formatMegabytes(Number.NaN)).toBe('');
  });

  it('fetchFilteredExportedDxfContent posts the chosen layers to the filtered endpoint', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedBody: unknown = null;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, fileName: 'x.kjl-import.dxf', sizeBytes: 42, content: '0\nEOF\n' }),
      };
    }) as typeof fetch;
    try {
      const res = await fetchFilteredExportedDxfContent('C:\\x.kjl-import.dxf', ['A-PLAN']);
      expect(res.ok).toBe(true);
      expect(res.content).toContain('EOF');
      expect(capturedUrl).toContain('/api/bridge/drawing-content/filtered');
      expect(capturedBody).toEqual({ path: 'C:\\x.kjl-import.dxf', layers: ['A-PLAN'] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('drawingImport — DWG choisi envoyé sans chemin (comme un DXF)', () => {
  const tmpDwgPath = 'C:\\Users\\Cad\\Documents\\KJLStudio\\imports\\1234-abcd\\CURBSIDE.dwg';

  it('uploadDwgFile posts the picked file bytes to the host upload endpoint', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, dwgPath: tmpDwgPath, fileName: 'CURBSIDE.dwg', sizeBytes: 123 }),
      };
    }) as typeof fetch;
    try {
      const file = new File(['dwg-bytes'], 'CURBSIDE.dwg', { type: 'application/octet-stream' });
      const res = await uploadDwgFile(file);
      expect(res.ok).toBe(true);
      expect(res.dwgPath).toBe(tmpDwgPath);
      expect(res.sizeBytes).toBe(123);
      expect(capturedUrl).toContain('/api/bridge/drawing-upload?filename=CURBSIDE.dwg');
      expect(capturedInit?.method).toBe('POST');
      expect(capturedInit?.body).toBe(file);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('importDwgFileViaBridge uploads then delegates with the host temp path (no user-typed path)', async () => {
    const { calls, callBridge } = fakeBridge((path) => {
      if (path.includes('export-dxf')) return proxyResult({ ok: true, exported: true, path: DXF_OUT });
      return proxyResult({ ok: true });
    });
    const uploadFile = async () => ({ ok: true, dwgPath: tmpDwgPath, fileName: 'CURBSIDE.dwg', sizeBytes: 4096 });
    const result = await importDwgFileViaBridge({
      file: new File(['x'], 'CURBSIDE.dwg'),
      callBridge,
      uploadFile,
      fetchExportedDxf: async () => ({ ok: true, fileName: 'out.dxf', content: '0\nEOF\n' }),
    });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.id)).toEqual(['upload', 'open', 'export-dxf', 'read-dxf']);
    const openCall = calls.find((c) => c.path.includes('document/open'));
    expect((openCall?.body as { path?: string })?.path).toBe(tmpDwgPath);
  });

  it('stops on upload failure with UPLOAD_FAILED and never calls the Bridge', async () => {
    const { calls, callBridge } = fakeBridge(() => proxyResult({ ok: true }));
    const result = await importDwgFileViaBridge({
      file: new File(['x'], 'CURBSIDE.dwg'),
      callBridge,
      uploadFile: async () => ({ ok: false, error: 'Nom de fichier DWG invalide (extension .dwg requise).' }),
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('UPLOAD_FAILED');
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].status).toBe('error');
    expect(calls).toHaveLength(0);
  });
});

describe('drawingImport — gros DXF direct via serveur (sans Bridge)', () => {
  it('uploadDxfFile deposits the DXF through the same host upload endpoint', async () => {
    const originalFetch = globalThis.fetch;
    let capturedUrl = '';
    globalThis.fetch = (async (url: unknown) => {
      capturedUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, dwgPath: 'C:\\tmp\\big.dxf', fileName: 'big.dxf', sizeBytes: 99, extension: '.dxf' }),
      };
    }) as typeof fetch;
    try {
      const res = await uploadDxfFile(new File(['x'], 'big.dxf'));
      expect(res.ok).toBe(true);
      expect(res.dwgPath).toBe('C:\\tmp\\big.dxf');
      expect(capturedUrl).toContain('/api/bridge/drawing-upload?filename=big.dxf');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('importLargeDxfViaServer returns NEEDS_LAYER_FILTER for huge DXFs without any Bridge call', async () => {
    let fetchContentPath: string | null = null;
    const result = await importLargeDxfViaServer({
      file: new File(['x'], 'GrandPlan.dxf'),
      uploadFile: async () => ({ ok: true, dwgPath: 'C:\\srv\\GrandPlan.dxf', sizeBytes: 93 * 1024 * 1024 }),
      fetchContent: async (dxfPath) => {
        fetchContentPath = dxfPath;
        return {
          ok: true,
          tooLarge: true,
          sizeBytes: 93 * 1024 * 1024,
          layers: [{ name: 'A-PLAN', entities: 90000, approxBytes: 48 * 1024 * 1024 }],
        };
      },
    });
    expect(result.ok).toBe(false);
    expect(result.code).toBe('NEEDS_LAYER_FILTER');
    expect(fetchContentPath).toBe('C:\\srv\\GrandPlan.dxf');
    expect(result.steps.map((s) => s.id)).toEqual(['upload', 'read-dxf']);
    expect(result.layers?.[0].name).toBe('A-PLAN');
  });

  it('importLargeDxfViaServer passes content through when the server can serve it whole', async () => {
    const result = await importLargeDxfViaServer({
      file: new File(['x'], 'Plan.dxf'),
      uploadFile: async () => ({ ok: true, dwgPath: 'C:\\srv\\Plan.dxf', sizeBytes: 10 }),
      fetchContent: async () => ({ ok: true, fileName: 'Plan.dxf', content: '0\nEOF\n', sizeBytes: 10 }),
    });
    expect(result.ok).toBe(true);
    expect(result.content).toContain('EOF');
    expect(result.steps.map((s) => s.status)).toEqual(['done', 'done']);
  });
});
