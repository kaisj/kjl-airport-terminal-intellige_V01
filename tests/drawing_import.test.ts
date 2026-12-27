import { describe, expect, it } from 'vitest';
import {
  deriveDxfExportPath,
  drawingExtension,
  importDrawingViaBridge,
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
}

function fakeBridge(handler: (path: string) => BridgeProxyResult) {
  const calls: RecordedCall[] = [];
  const callBridge: BridgeCallFn = async (method, path, body, port) => {
    calls.push({ method, path, body, port });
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
