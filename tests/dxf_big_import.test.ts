import { describe, expect, it } from 'vitest';
import {
  importDxfFile,
  importDxfFileAsync,
  importFromParsedDxfAsync,
  inspectDxfFile,
  inspectDxfFileAsync,
  MAX_EXPANDED_CHILDREN,
  parseDxfRawAsync,
  type DxfImportStageInfo,
} from '../src/engines/dxfParser';

/**
 * Régression « Page ne répondant pas » sur PTB 13.dxf (58 Mo, ~9 000 INSERT) :
 * - le parsing/import doivent exister en version asynchrone par morceaux
 *   (importDxfFileAsync / inspectDxfFileAsync + progression) ;
 * - le dépliage des blocs doit être plafonné (budget global d'enfants,
 *   plafond par INSERT, définitions surdimensionnées non dépliées) avec
 *   un warning explicite, au lieu de générer des centaines de milliers
 *   de géométries en un bloc synchrone.
 */
describe('dxfParser gros fichiers (async + plafonds de dépliage)', () => {
  function dxfWithBlocks(insertCount: number, linesPerBlock: number): string {
    const parts: string[] = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'BLK', '10', '0', '20', '0',
    ];
    for (let i = 0; i < linesPerBlock; i++) {
      parts.push('0', 'LINE', '5', `B${i}`, '8', '0', '10', '0', '20', String(i), '11', '1', '21', String(i));
    }
    parts.push('0', 'ENDBLK', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES');
    for (let i = 0; i < insertCount; i++) {
      parts.push('0', 'INSERT', '5', `I${i}`, '8', 'L0', '2', 'BLK', '10', String(i * 10), '20', '0');
    }
    parts.push('0', 'ENDSEC', '0', 'EOF');
    return parts.join('\n');
  }

  const OPTS = { targetLevelId: 'lvl-0', mode: 'SINGLE_LEVEL' as const };

  it('async import matches sync import and reports progress 0→1', async () => {
    const dxf = dxfWithBlocks(3, 2);
    const progresses: number[] = [];
    const res = await importDxfFileAsync(dxf, 'blocks.dxf', OPTS, undefined, (p) => progresses.push(p));
    const sync = importDxfFile(dxf, 'blocks.dxf', OPTS);
    // 3 repères INSERT + 3×2 enfants dépliés (calque « 0 » → calque de l'INSERT)
    expect(res.geometries).toHaveLength(9);
    expect(res.geometries.length).toBe(sync.geometries.length);
    expect(res.geometries.filter((g) => g.dwgHandle.includes('#'))).toHaveLength(6);
    expect(progresses.length).toBeGreaterThan(0);
    expect(progresses[progresses.length - 1]).toBe(1);
    expect(progresses.every((p) => p >= 0 && p <= 1)).toBe(true);
    for (let i = 1; i < progresses.length; i++) {
      expect(progresses[i]).toBeGreaterThanOrEqual(progresses[i - 1]);
    }

    const infoAsync = await inspectDxfFileAsync(dxf, 'blocks.dxf');
    const infoSync = inspectDxfFile(dxf, 'blocks.dxf');
    expect(infoAsync.layers.map((l) => l.name)).toEqual(infoSync.layers.map((l) => l.name));
    expect(infoAsync.entityCounts['INSERT']).toBe(3);
  });

  it('does not expand oversized block definitions (marker only + warning)', () => {
    const dxf = dxfWithBlocks(1, 2_001);
    const res = importDxfFile(dxf, 'big-block.dxf', OPTS);
    expect(res.geometries).toHaveLength(1);
    expect(res.geometries[0].entityType).toBe('BlockReference');
    expect(res.warnings.some((w) => w.includes('trop volumineux'))).toBe(true);
  });

  it('caps total expanded block children to the anti-crash budget', () => {
    const linesPerBlock = 5;
    const insertCount = Math.floor(MAX_EXPANDED_CHILDREN / linesPerBlock) + 1_000;
    const dxf = dxfWithBlocks(insertCount, linesPerBlock);
    const res = importDxfFile(dxf, 'many-inserts.dxf', OPTS);
    const children = res.geometries.filter((g) => g.dwgHandle.includes('#'));
    const markers = res.geometries.filter((g) => g.entityType === 'BlockReference');
    expect(markers).toHaveLength(insertCount);
    expect(children.length).toBe(MAX_EXPANDED_CHILDREN);
    expect(res.geometries.length).toBe(insertCount + MAX_EXPANDED_CHILDREN);
    expect(res.warnings.some((w) => w.includes('plafonné'))).toBe(true);
  }, 60_000);

  it('supports expandBlocks: false (fast mode) and custom maxExpandedChildren cap', () => {
    const dxf = dxfWithBlocks(5, 4);
    const fast = importDxfFile(dxf, 'fast.dxf', { ...OPTS, expandBlocks: false });
    expect(fast.geometries).toHaveLength(5);
    expect(fast.geometries.every((g) => g.entityType === 'BlockReference')).toBe(true);
    expect(fast.warnings.some((w) => w.includes('mode rapide'))).toBe(true);

    const capped = importDxfFile(dxf, 'capped.dxf', { ...OPTS, maxExpandedChildren: 6 });
    const children = capped.geometries.filter((g) => g.dwgHandle.includes('#'));
    expect(children).toHaveLength(6);
    expect(capped.warnings.some((w) => w.includes('plafonné'))).toBe(true);
  });

  it('skips excluded layers before expanding blocks and reuses parsed raw DXF across stages', async () => {
    const dxf = dxfWithBlocks(4, 3);
    const raw = await parseDxfRawAsync(dxf);
    const stages: DxfImportStageInfo[] = [];

    const stageExcluded = await importFromParsedDxfAsync(
      raw,
      'staged.dxf',
      dxf.slice(0, 512),
      { ...OPTS, excludedLayers: ['L0'] },
      undefined,
      { onStage: (s) => stages.push(s) },
    );
    expect(stageExcluded.geometries).toHaveLength(0);
    expect(stageExcluded.warnings.some((w) => w.includes('plafonné'))).toBe(false);
    expect(stages.some((s) => s.stage === 'finalize')).toBe(true);

    const stageIncluded = await importFromParsedDxfAsync(raw, 'staged.dxf', dxf.slice(0, 512), OPTS);
    const sync = importDxfFile(dxf, 'staged.dxf', OPTS);
    expect(stageIncluded.geometries).toHaveLength(sync.geometries.length);
  });

  it('aborts cleanly when AbortSignal is already triggered', async () => {
    const dxf = dxfWithBlocks(2, 2);
    const controller = new AbortController();
    controller.abort();
    await expect(parseDxfRawAsync(dxf, undefined, controller.signal)).rejects.toThrow(/annulée/i);
    const raw = await parseDxfRawAsync(dxf);
    await expect(
      importFromParsedDxfAsync(raw, 'aborted.dxf', dxf.slice(0, 512), OPTS, undefined, { signal: controller.signal }),
    ).rejects.toThrow(/interrompu/i);
  });
});
