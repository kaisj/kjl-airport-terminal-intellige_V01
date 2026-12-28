import { describe, expect, it } from 'vitest';
import {
  dedupeCandidateZoneGeoms,
  importDxfFile,
  importDxfFileAsync,
  importFromParsedDxfAsync,
  inspectDxfFile,
  inspectDxfFileAsync,
  isDuplicateZoneGeometry,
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

  it('transforms OCS entities and INSERT blocks with extrusion (0, 0, -1) into WCS', () => {
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'ARM', '10', '0', '20', '0',
      '0', 'LINE', '5', 'L1', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'ENDBLK', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Mirrored INSERT: OCS (-20, 5), rot 30°, normal (0, 0, -1)
      // => WCS insertion point (+20, 5), tip at (+20 - 10*cos30, 5 + 10*sin30)
      '0', 'INSERT', '5', 'I_MIR', '8', 'L0', '2', 'ARM',
      '10', '-20', '20', '5', '50', '30',
      '210', '0', '220', '0', '230', '-1',
      // Mirrored LWPOLYLINE with bulge: OCS (-10, 0) -> (-20, 0), normal (0, 0, -1)
      // => WCS (+10, 0) -> (+20, 0), bulge negated
      '0', 'LWPOLYLINE', '5', 'P_MIR', '8', 'L0', '70', '0',
      '10', '-10', '20', '0', '42', '0.5',
      '10', '-20', '20', '0',
      '210', '0', '220', '0', '230', '-1',
      // Mirrored ARC: OCS center (-5, 2), start 0°, end 90°, normal (0, 0, -1)
      // => WCS center (+5, 2), start 90°, end 180°
      '0', 'ARC', '5', 'A_MIR', '8', 'L0',
      '10', '-5', '20', '2', '40', '10', '50', '0', '51', '90',
      '210', '0', '220', '0', '230', '-1',
      // Large ARC (>180°): 0° -> 350° splits into 2 half-arcs with bulge <= 1
      '0', 'ARC', '5', 'A_BIG', '8', 'L0',
      '10', '0', '20', '0', '40', '10', '50', '0', '51', '350',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');

    const res = importDxfFile(dxf, 'ocs-mirror.dxf', OPTS);
    const byHandle = new Map(res.geometries.map((g) => [g.dwgHandle, g]));

    const marker = byHandle.get('I_MIR')!;
    expect(marker.centroid.x).toBeCloseTo(20, 6);
    expect(marker.centroid.y).toBeCloseTo(5, 6);
    expect(Number(marker.attributes?.BLOCK_ROTATION_DEG)).toBeCloseTo(150, 4);

    const armChild = byHandle.get('I_MIR#0')!;
    expect(armChild.rawGeometry.kind).toBe('Polyline');
    if (armChild.rawGeometry.kind === 'Polyline') {
      const [p0, p1] = armChild.rawGeometry.vertices;
      expect(p0.x).toBeCloseTo(20, 6);
      expect(p0.y).toBeCloseTo(5, 6);
      expect(p1.x).toBeCloseTo(20 - 10 * Math.cos(Math.PI / 6), 5);
      expect(p1.y).toBeCloseTo(5 + 10 * Math.sin(Math.PI / 6), 5);
    }

    const poly = byHandle.get('P_MIR')!;
    expect(poly.rawGeometry.kind).toBe('Polyline');
    if (poly.rawGeometry.kind === 'Polyline') {
      expect(poly.rawGeometry.vertices[0].x).toBeCloseTo(10, 6);
      expect(poly.rawGeometry.vertices[1].x).toBeCloseTo(20, 6);
      expect(poly.rawGeometry.vertices[0].bulge).toBeCloseTo(-0.5, 6);
    }

    const arcMir = byHandle.get('A_MIR')!;
    expect(arcMir.rawGeometry.kind).toBe('Polyline');
    if (arcMir.rawGeometry.kind === 'Polyline') {
      // Mirrored arc goes from (5, 12) to (-5, 2)
      expect(arcMir.rawGeometry.vertices[0].x).toBeCloseTo(5, 5);
      expect(arcMir.rawGeometry.vertices[0].y).toBeCloseTo(12, 5);
      expect(arcMir.rawGeometry.vertices[1].x).toBeCloseTo(-5, 5);
      expect(arcMir.rawGeometry.vertices[1].y).toBeCloseTo(2, 5);
    }

    const arcBig = byHandle.get('A_BIG')!;
    expect(arcBig.rawGeometry.kind).toBe('Polyline');
    if (arcBig.rawGeometry.kind === 'Polyline') {
      expect(arcBig.rawGeometry.vertices).toHaveLength(3);
      expect(Math.abs(arcBig.rawGeometry.vertices[0].bulge ?? 0)).toBeLessThan(1);
    }
  });

  it('deduplicates HATCH boundaries against identical closed contours and prioritizes zoning layers then native polylines', () => {
    const hatchRect = (handle: string, layer: string, x0: number, y0: number, w: number, h: number) => [
      '0', 'HATCH', '5', handle, '8', layer,
      '2', 'SOLID', '70', '1',
      '91', '1', '92', '3', '72', '0', '73', '1', '93', '4',
      '10', String(x0), '20', String(y0),
      '10', String(x0 + w), '20', String(y0),
      '10', String(x0 + w), '20', String(y0 + h),
      '10', String(x0), '20', String(y0 + h),
      '97', '0',
    ];
    const polyRect = (handle: string, layer: string, x0: number, y0: number, w: number, h: number) => [
      '0', 'LWPOLYLINE', '5', handle, '8', layer, '70', '1',
      '10', String(x0), '20', String(y0),
      '10', String(x0 + w), '20', String(y0),
      '10', String(x0 + w), '20', String(y0 + h),
      '10', String(x0), '20', String(y0 + h),
    ];

    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Paire 1 : même calque de zonage → polyline native prioritaire sur le HATCH
      ...hatchRect('H_SAME', 'A-ZONING', 0, 0, 20, 10),
      ...polyRect('P_SAME', 'A-ZONING', 0, 0, 20, 10),
      // Paire 2 : HATCH sur calque de zonage vs polyline sur calque neutre → HATCH de zonage prioritaire
      ...polyRect('P_NEUTRAL', 'A-WALL', 50, 0, 20, 10),
      ...hatchRect('H_ZONING', 'LOT-01', 50, 0, 20, 10),
      // Pièce distincte (même surface mais décalée) → conservée
      ...polyRect('P_OTHER', 'A-ZONING', 100, 0, 20, 10),
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');

    const res = importDxfFile(dxf, 'dedupe-zones.dxf', OPTS);
    const byId = new Map(res.geometries.map((g) => [g.id, g]));
    const keptHandles = res.candidateZoneGeomIds
      .map((id) => byId.get(id)?.dwgHandle)
      .filter((h): h is string => Boolean(h));

    expect(keptHandles).toHaveLength(3);
    expect(keptHandles).toContain('P_SAME');
    expect(keptHandles).not.toContain('H_SAME-h0');
    expect(keptHandles).toContain('H_ZONING-h0');
    expect(keptHandles).not.toContain('P_NEUTRAL');
    expect(keptHandles).toContain('P_OTHER');
    expect(res.warnings.some((w) => w.includes('doublon'))).toBe(true);

    const pSame = res.geometries.find((g) => g.dwgHandle === 'P_SAME')!;
    const hSame = res.geometries.find((g) => g.dwgHandle === 'H_SAME-h0')!;
    const pOther = res.geometries.find((g) => g.dwgHandle === 'P_OTHER')!;
    expect(isDuplicateZoneGeometry(pSame, hSame)).toBe(true);
    expect(isDuplicateZoneGeometry(pSame, pOther)).toBe(false);

    const direct = dedupeCandidateZoneGeoms([hSame.id, pSame.id], byId, new Map([[hSame.layerId, 'A-ZONING'], [pSame.layerId, 'A-ZONING']]));
    expect(direct.keptIds).toEqual([pSame.id]);
    expect(direct.droppedCount).toBe(1);
  });

  it('ignores HATCH trailing seed points (0,0) and parses real AutoCAD external edge loops (92=1)', () => {
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // 1) Polyline HATCH (92=3) offset away from origin, followed by 97/330/75/76/78 and 98 seed point (0,0)
      '0', 'HATCH', '5', 'H_POLY', '8', 'A-ZONING',
      '10', '0', '20', '0', '30', '0',
      '2', 'SOLID', '70', '1', '71', '0',
      '91', '1',
      '92', '3', '72', '0', '73', '1', '93', '4',
      '10', '100', '20', '50',
      '10', '120', '20', '50',
      '10', '120', '20', '60',
      '10', '100', '20', '60',
      '97', '1', '330', '1F',
      '75', '1', '76', '1', '47', '0.5',
      '98', '1', '10', '0', '20', '0',
      // 2) Real AutoCAD external edge HATCH (92=1, bit 2 = 0!) followed by 93 directly, then 98 seed point (0,0)
      '0', 'HATCH', '5', 'H_EDGE', '8', 'A-ZONING',
      '2', 'ANSI31', '70', '0', '71', '0',
      '91', '1',
      '92', '1', '93', '4',
      '72', '1', '10', '200', '20', '80', '11', '210', '21', '80',
      '72', '1', '10', '210', '20', '80', '11', '210', '21', '90',
      '72', '1', '10', '210', '20', '90', '11', '200', '21', '90',
      '72', '1', '10', '200', '20', '90', '11', '200', '21', '80',
      '97', '0',
      '75', '0', '76', '1', '98', '1', '10', '0', '20', '0',
      // 3) Mixed external edge HATCH with a spline edge (internal 97 fit count) + line edges + trailing seed (0,0)
      '0', 'HATCH', '5', 'H_SPLINE', '8', 'LOT-02',
      '2', 'SOLID', '70', '1', '71', '0',
      '91', '1',
      '92', '1', '93', '4',
      '72', '4', '94', '2', '73', '0', '74', '0', '95', '0', '96', '2',
      '10', '300', '20', '100', '10', '310', '20', '100',
      '97', '2', '11', '300', '21', '100', '11', '310', '21', '100',
      '72', '1', '10', '310', '20', '100', '11', '310', '21', '110',
      '72', '1', '10', '310', '20', '110', '11', '300', '21', '110',
      '72', '1', '10', '300', '20', '110', '11', '300', '21', '100',
      '97', '1', '330', '2A',
      '98', '1', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');

    const res = importDxfFile(dxf, 'hatch-seed-regression.dxf', OPTS);
    const byHandle = new Map(res.geometries.map((g) => [g.dwgHandle, g]));

    const hPoly = byHandle.get('H_POLY-h0')!;
    expect(hPoly).toBeDefined();
    expect(hPoly.bbox.minX).toBeCloseTo(100, 6);
    expect(hPoly.bbox.minY).toBeCloseTo(50, 6);
    expect(hPoly.bbox.maxX).toBeCloseTo(120, 6);
    expect(hPoly.bbox.maxY).toBeCloseTo(60, 6);
    expect(hPoly.areaMeters2).toBeCloseTo(200, 6);

    const hEdge = byHandle.get('H_EDGE-h0')!;
    expect(hEdge).toBeDefined();
    expect(hEdge.bbox.minX).toBeCloseTo(200, 6);
    expect(hEdge.bbox.minY).toBeCloseTo(80, 6);
    expect(hEdge.bbox.maxX).toBeCloseTo(210, 6);
    expect(hEdge.bbox.maxY).toBeCloseTo(90, 6);
    expect(hEdge.areaMeters2).toBeCloseTo(100, 6);

    const hSpline = byHandle.get('H_SPLINE-h0')!;
    expect(hSpline).toBeDefined();
    expect(hSpline.bbox.minX).toBeCloseTo(300, 6);
    expect(hSpline.bbox.minY).toBeCloseTo(100, 6);
    expect(hSpline.bbox.maxX).toBeCloseTo(310, 6);
    expect(hSpline.bbox.maxY).toBeCloseTo(110, 6);
    expect(hSpline.areaMeters2).toBeCloseTo(100, 6);
  });

  it('reads standard-polyline HATCH boundaries closed by code 72 only (writer variants)', () => {
    // Frontière standard (92 bit 2) sans code 73 : fermeture portée par 72
    // seul (writers non conformes) → la boucle reste fermée, zone créée.
    // Quand 73 est présent, il fait foi (72 = « has bulges » en standard).
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'HATCH', '5', 'H72', '8', 'A-ZONING',
      '91', '1', '92', '34', '72', '1', '93', '4',
      '10', '0', '20', '0',
      '10', '20', '20', '0',
      '10', '20', '20', '10',
      '10', '0', '20', '10',
      '2', 'SOLID',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const res = importDxfFile(dxf, 'hatch72.dxf', OPTS);
    expect(res.candidateZoneGeomIds).toHaveLength(1);
    expect(res.geometries.find((g) => g.dwgHandle === 'H72-h0')?.isClosed).toBe(true);
  });

  it('deduplicates inset HATCH loops against same-room contours but keeps nested distinct rooms', () => {
    const hatchRect = (handle: string, layer: string, x0: number, y0: number, w: number, h: number) => [
      '0', 'HATCH', '5', handle, '8', layer,
      '91', '1', '92', '33', '72', '1', '93', '4',
      '10', String(x0), '20', String(y0),
      '10', String(x0 + w), '20', String(y0),
      '10', String(x0 + w), '20', String(y0 + h),
      '10', String(x0), '20', String(y0 + h),
      '2', 'SOLID',
    ];
    const polyRect = (handle: string, layer: string, x0: number, y0: number, w: number, h: number) => [
      '0', 'LWPOLYLINE', '5', handle, '8', layer, '70', '1',
      '10', String(x0), '20', String(y0),
      '10', String(x0 + w), '20', String(y0),
      '10', String(x0 + w), '20', String(y0 + h),
      '10', String(x0), '20', String(y0 + h),
    ];

    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Même pièce : contour 20x10 + hachure inset (19,2x9,2 centrée) → 1 zone.
      ...polyRect('P_ROOM', 'A-WALL', 0, 0, 20, 10),
      ...hatchRect('H_INSET', 'A-HATCHL', 0.4, 0.4, 19.2, 9.2),
      // Pièce distincte imbriquée : grand hall contouré + petite hachure → 2 zones.
      ...polyRect('P_HALL', 'A-WALL', 100, 0, 60, 40),
      ...hatchRect('H_SMALL', 'A-HATCHL', 120, 10, 8, 8),
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');

    const res = importDxfFile(dxf, 'inset-zones.dxf', OPTS);
    const byId = new Map(res.geometries.map((g) => [g.id, g]));
    const keptHandles = res.candidateZoneGeomIds
      .map((id) => byId.get(id)?.dwgHandle)
      .filter((h): h is string => Boolean(h));

    expect(keptHandles).toHaveLength(3);
    expect(keptHandles).toContain('P_ROOM');
    expect(keptHandles).not.toContain('H_INSET-h0');
    expect(keptHandles).toContain('P_HALL');
    expect(keptHandles).toContain('H_SMALL-h0');
  });
});
