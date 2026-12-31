import { describe, expect, it } from 'vitest';
import {
  detectPlanLegend,
  importDxfFile,
  legendColorDistance,
  matchPlanLegendEntry,
  parseDxfRawAsync,
} from '../src/engines/dxfParser';
import { createEntityGeometry } from '../src/engines/geometryEngine';
import { convertGeometriesToZones } from '../src/engines/zoneIntelligenceEngine';
import { DEFAULT_CATEGORIES } from '../src/schema/catalogs';
import type { PlanLegendEntry } from '../src/schema/types';

/**
 * Légende du plan (option d'import « classifier selon la légende ») :
 * le fichier dessine ses propres rectangles colorés + textes codés
 * (« 02_PASS & ID CHECKING ») et les zones portent les mêmes couleurs
 * (ACI ou couleur vraie 420). detectPlanLegend lit la légende dans le
 * parse brut ; la conversion applique LEGEND_CODE/LEGEND_LABEL et exclut
 * les rectangles de légende des zones candidates.
 */
describe('légende du plan (détection + application)', () => {
  const lwpoly = (handle: string, aci: number | null, trueColor: number | null, pts: [number, number][]) => {
    const p: string[] = ['0', 'LWPOLYLINE', '5', handle, '8', 'ZONES'];
    if (aci !== null) p.push('62', String(aci));
    if (trueColor !== null) p.push('420', String(trueColor));
    p.push('70', '1', '90', String(pts.length));
    for (const [x, y] of pts) p.push('10', String(x), '20', String(y));
    return p;
  };
  const text = (handle: string, x: number, y: number, s: string) =>
    ['0', 'TEXT', '5', handle, '8', 'LEGEND', '10', String(x), '20', String(y), '40', '18', '1', s];

  function dxfWithLegend(): string {
    const parts: string[] = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER',
      '0', 'LAYER', '2', 'LEGEND', '70', '0', '62', '7',
      '0', 'LAYER', '2', 'ZONES', '70', '0', '62', '7',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Rectangles de légende (petits, à gauche des textes codés)
      ...lwpoly('S1', 1, null, [[40, 40], [320, 40], [320, 160], [40, 160]]),
      ...text('T1', 360, 88, '02_PASS & ID CHECKING'),
      ...lwpoly('S2', 6, null, [[40, 200], [320, 200], [320, 320], [40, 320]]),
      ...text('T2', 360, 248, '07_RESTROOM'),
      // Vraies zones : ACI 1 (même couleur adoucie que S1), couleur vraie 420 FF00FF (= ACI 6 canonique, comme S2), vert sans légende
      ...lwpoly('Z1', 1, null, [[1200, 400], [3200, 400], [3200, 2000], [1200, 2000]]),
      ...lwpoly('Z2', null, 0xff00ff, [[3600, 400], [6000, 400], [6000, 2400], [3600, 2400]]),
      ...lwpoly('Z3', 3, null, [[1200, 2800], [6800, 2800], [6800, 5200], [1200, 5200]]),
      '0', 'ENDSEC', '0', 'EOF',
    ];
    return parts.join('\n');
  }

  it('détecte les entrées de légende (code, libellé, couleur, effectifs)', async () => {
    const raw = await parseDxfRawAsync(dxfWithLegend());
    const entries = detectPlanLegend(raw);
    expect(entries).toHaveLength(2);
    const byCode = new Map(entries.map((e) => [e.code, e]));
    expect(byCode.get('02')?.label).toBe('PASS & ID CHECKING');
    expect(byCode.get('02')?.colorHex).toBe('#EF4444'); // palette interne ACI 1
    expect(byCode.get('02')?.matchCount).toBe(1);
    expect(byCode.get('07')?.label).toBe('RESTROOM');
    expect(byCode.get('07')?.colorHex).toBe('#D946EF'); // palette interne ACI 6
    expect(byCode.get('07')?.matchCount).toBe(1);
  });

  it('applique LEGEND_* aux zones correspondantes et exclut les rectangles de légende', async () => {
    const dxf = dxfWithLegend();
    const raw = await parseDxfRawAsync(dxf);
    const entries = detectPlanLegend(raw);
    const res = importDxfFile(dxf, 'legend.dxf', {
      targetLevelId: 'lvl-0', mode: 'SINGLE_LEVEL', legendEntries: entries,
    });
    const byHandle = new Map(res.geometries.map((g) => [g.dwgHandle, g]));
    expect(byHandle.get('Z1')?.attributes?.LEGEND_CODE).toBe('02');
    expect(byHandle.get('Z1')?.attributes?.LEGEND_LABEL).toBe('PASS & ID CHECKING');
    // Couleur vraie 420 0xFF00FF appariée à la légende ACI 6 magenta
    expect(byHandle.get('Z2')?.attributes?.LEGEND_CODE).toBe('07');
    // Zone verte : aucune correspondance → aucun attribut légende
    expect(byHandle.get('Z3')?.attributes?.LEGEND_CODE).toBeUndefined();
    // Les rectangles de légende ne sont plus des zones candidates
    const candidateHandles = new Set(
      res.candidateZoneGeomIds.map((id) => res.geometries.find((g) => g.id === id)?.dwgHandle),
    );
    expect(candidateHandles.has('S1')).toBe(false);
    expect(candidateHandles.has('S2')).toBe(false);
    expect(candidateHandles.has('Z1')).toBe(true);
  });

  it('sans option légende, le comportement historique est inchangé', () => {
    const res = importDxfFile(dxfWithLegend(), 'legend.dxf', { targetLevelId: 'lvl-0', mode: 'SINGLE_LEVEL' });
    expect(res.geometries.every((g) => g.attributes?.LEGEND_CODE === undefined)).toBe(true);
    expect(res.legendEntries).toBeUndefined();
  });

  it('aucune légende dans un plan ordinaire → liste vide', async () => {
    const parts: string[] = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      ...lwpoly('Z1', 1, null, [[0, 0], [1000, 0], [1000, 800], [0, 800]]),
      ...text('T1', 100, 900, 'SALLE D ATTENTE'),
      '0', 'ENDSEC', '0', 'EOF',
    ];
    const raw = await parseDxfRawAsync(parts.join('\n'));
    expect(detectPlanLegend(raw)).toEqual([]);
  });

  it('matchPlanLegendEntry : couleur proche, repli code de calque, aucun faux positif', () => {
    const entries: PlanLegendEntry[] = [
      { code: '02', label: 'PASS', colorHex: '#FF0000' },
      { code: '11', label: 'FIRST AID', colorHex: '#FFA500' },
    ];
    expect(matchPlanLegendEntry({ colorHex: '#FF0000', layerName: 'X' }, entries)?.code).toBe('02');
    // Légère variation (quantification) acceptée sous le seuil
    expect(matchPlanLegendEntry({ colorHex: '#F01010', layerName: 'X' }, entries)?.code).toBe('02');
    // Couleur lointaine → repli sur le code présent dans le nom de calque
    expect(matchPlanLegendEntry({ colorHex: '#00FF00', layerName: 'A-11-OFFICE' }, entries)?.code).toBe('11');
    // Ni couleur ni code → null (pas d'invention)
    expect(matchPlanLegendEntry({ colorHex: '#00FF00', layerName: 'ZONES' }, entries)).toBeNull();
    expect(legendColorDistance('#000000', '#FFFFFF')).toBeCloseTo(Math.hypot(255, 255, 255), 5);
    // Couleur vraie magenta pur vs entrée ACI 6 (palette adoucie) : variante canonique
    const magentaEntry: PlanLegendEntry[] = [{ code: '09', label: 'SECURITY', colorHex: '#D946EF', aci: 6 }];
    expect(matchPlanLegendEntry({ colorHex: '#FF00FF', layerName: 'X' }, magentaEntry)?.code).toBe('09');
    // Index ACI exact prioritaire sur une couleur d'une autre entrée plus proche
    expect(matchPlanLegendEntry({ colorHex: '#FF0000', layerName: 'X', aci: 6 }, magentaEntry)?.code).toBe('09');
  });
});

describe('légende du plan — régressions hachures, bordures et catégories', () => {
  const hatchRect = (handle: string, layer: string, trueColor: number, x0: number, y0: number, x1: number, y1: number) => [
    '0', 'HATCH', '5', handle, '8', layer,
    '420', String(trueColor),
    '2', 'SOLID', '70', '1', '91', '1',
    '92', '2', '72', '0', '73', '1', '93', '4',
    '10', String(x0), '20', String(y0),
    '10', String(x1), '20', String(y0),
    '10', String(x1), '20', String(y1),
    '10', String(x0), '20', String(y1),
    '97', '0',
  ];
  const lwpolyLayer = (handle: string, layer: string, aci: number, pts: [number, number][]) => {
    const p: string[] = ['0', 'LWPOLYLINE', '5', handle, '8', layer, '62', String(aci), '70', '1', '90', String(pts.length)];
    for (const [x, y] of pts) p.push('10', String(x), '20', String(y));
    return p;
  };
  const textEnt = (handle: string, x: number, y: number, s: string) =>
    ['0', 'TEXT', '5', handle, '8', 'LEGEND', '10', String(x), '20', String(y), '40', '20', '1', s];

  it('privilégie la hachure colorée sur sa bordure blanche et exclut les deux (y compris suffixe -h0)', async () => {
    const parts: string[] = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER',
      '0', 'LAYER', '2', 'LEGEND', '70', '0', '62', '7',
      '0', 'LAYER', '2', 'ZONES', '70', '0', '62', '7',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Bordure blanche AVANT la hachure colorée (doit être ignorée comme couleur, mais exclue des zones)
      ...lwpolyLayer('B1', 'LEGEND', 7, [[1000, 1000], [1400, 1000], [1400, 1400], [1000, 1400]]),
      ...hatchRect('H1', 'LEGEND', 0xf29df2, 1000, 1000, 1400, 1400),
      ...textEnt('TL1', 1500, 1200, '02_PASS & ID CHECKING'),
      ...lwpolyLayer('B2', 'LEGEND', 7, [[1000, 1600], [1400, 1600], [1400, 2000], [1000, 2000]]),
      ...hatchRect('H2', 'LEGEND', 0x6ab4f5, 1000, 1600, 1400, 2000),
      ...textEnt('TL2', 1500, 1800, '07_RESTROOM'),
      // Vraie pièce 1 : contour neutre + hachure rose superposée (dédoublonnage doit conserver LEGEND_*)
      ...lwpolyLayer('R1', 'ZONES', 7, [[5000, 1000], [9000, 1000], [9000, 5000], [5000, 5000]]),
      ...hatchRect('RH1', 'ZONES', 0xf29df2, 5000, 1000, 9000, 5000),
      // Vraie pièce 2 : hachure seule bleu ciel + texte de pièce interne
      ...hatchRect('RH2', 'ZONES', 0x6ab4f5, 12000, 1000, 18000, 7000),
      ...textEnt('TR2', 14000, 4000, 'WC-104'),
      // Grande emprise globale pour que les carrés de légende soient ≤ 4,5 %
      ...lwpolyLayer('FRAME', 'ZONES', 7, [[0, 0], [30000, 0], [30000, 20000], [0, 20000]]),
      '0', 'ENDSEC', '0', 'EOF',
    ];
    const dxf = parts.join('\n');
    const raw = await parseDxfRawAsync(dxf);
    const entries = detectPlanLegend(raw);
    expect(entries).toHaveLength(2);
    const passEntry = entries.find((e) => e.code === '02');
    const wcEntry = entries.find((e) => e.code === '07');
    expect(passEntry?.colorHex?.toUpperCase()).toBe('#F29DF2');
    expect(passEntry?.swatchHandle).toBe('H1');
    expect(passEntry?.swatchHandles).toEqual(['H1', 'B1']);
    expect(wcEntry?.colorHex?.toUpperCase()).toBe('#6AB4F5');
    expect(wcEntry?.matchCount).toBe(1);

    const res = importDxfFile(dxf, 'terminal.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SINGLE_LEVEL',
      legendEntries: entries,
    });
    const geomById = new Map(res.geometries.map((g) => [g.id, g]));
    const candHandles = new Set(res.candidateZoneGeomIds.map((id) => geomById.get(id)?.dwgHandle));

    // Aucun carré de légende (ni HATCH -h0 ni bordure blanche) ne revient après dédoublonnage
    expect(candHandles.has('H1-h0')).toBe(false);
    expect(candHandles.has('B1')).toBe(false);
    expect(candHandles.has('H2-h0')).toBe(false);
    expect(candHandles.has('B2')).toBe(false);

    // Le contour R1 gagne le dédoublonnage mais récupère LEGEND_* de RH1
    expect(candHandles.has('R1')).toBe(true);
    const r1 = res.geometries.find((g) => g.dwgHandle === 'R1');
    expect(r1?.attributes?.LEGEND_CODE).toBe('02');
    expect(r1?.attributes?.LEGEND_LABEL).toBe('PASS & ID CHECKING');
    expect(r1?.attributes?.LEGEND_COLOR?.toUpperCase()).toBe('#F29DF2');

    // Conversion en zones : colorOverride, nom interne conservé, confiance relevée et catégories OK
    const candidateGeoms = res.candidateZoneGeomIds.map((id) => geomById.get(id)!).filter(Boolean);
    const zones = convertGeometriesToZones(candidateGeoms, res.layers, res.texts, [], DEFAULT_CATEGORIES, new Set());
    const zPass = zones.find((z) => z.code.startsWith('02-'));
    const zWc = zones.find((z) => z.code.startsWith('07-'));
    expect(zPass?.categoryId).toBe('cat-passport');
    expect(zPass?.colorOverride?.toUpperCase()).toBe('#F29DF2');
    expect(zPass?.identificationConfidence).toBeGreaterThanOrEqual(0.85);
    expect(zPass?.identificationSource).not.toBe('MANUAL');
    expect(zWc?.categoryId).toBe('cat-toilets');
    expect(zWc?.name).toBe('RESTROOM — WC-104');
    expect(zWc?.colorOverride?.toUpperCase()).toBe('#6AB4F5');
  });

  it('classe les 10 entrées typiques d’une légende terminal (aucune en cat-unclassified)', () => {
    const labels = [
      ['02', 'PASS & ID CHECKING', '#F29DF2'],
      ['03', 'SECURITY/ SCREENING', '#F462DF'],
      ['04', 'ARRIVAL/ IN-TRANSIT', '#C6C2DF'],
      ['07', 'RESTROOM', '#6AB4F5'],
      ['11', 'FIRST AID CLINIC', '#F4AC0A'],
      ['12', 'OFFICE', '#FFFF00'],
      ['14', 'SUPPORT FACILITY', '#E67399'],
      ['15', 'BOH', '#A3AB00'],
      ['16', 'CIRCULATION', '#FFA07A'],
      ['17', 'MEP', '#8C8C8C'],
    ] as const;

    const geoms = labels.map(([code, label, colorHex], i) =>
      createEntityGeometry({
        dwgHandle: `H${i}`,
        drawingId: 'dwg-1',
        levelId: 'lvl-0',
        layerId: 'lyr-1',
        entityType: 'LightweightPolyline',
        rawGeometry: {
          kind: 'Polyline',
          closed: true,
          vertices: [{ x: i * 10, y: 0 }, { x: i * 10 + 8, y: 0 }, { x: i * 10 + 8, y: 8 }, { x: i * 10, y: 8 }],
        },
        unitToMeters: 1,
        aciColor: 7,
        trueColorHex: colorHex,
        attributes: { LEGEND_CODE: code, LEGEND_LABEL: label, LEGEND_COLOR: colorHex },
      }),
    );

    const zones = convertGeometriesToZones(geoms, [{ id: 'lyr-1', drawingId: 'dwg-1', name: 'ZONES', category: 'ZONES', colorHex: '#FFFFFF', aciColor: 7, visible: true, locked: false, frozen: false, isBackground: false, entityCount: geoms.length }], [], [], DEFAULT_CATEGORIES, new Set());
    expect(zones).toHaveLength(10);
    expect(zones.filter((z) => z.categoryId === 'cat-unclassified')).toEqual([]);
    const byPrefix = new Map(zones.map((z) => [z.code.slice(0, 2), z]));
    expect(byPrefix.get('02')?.categoryId).toBe('cat-passport');
    expect(byPrefix.get('03')?.categoryId).toBe('cat-security');
    expect(byPrefix.get('04')?.categoryId).toBe('cat-transfer');
    expect(byPrefix.get('07')?.categoryId).toBe('cat-toilets');
    expect(byPrefix.get('11')?.categoryId).toBe('cat-admin');
    expect(byPrefix.get('12')?.categoryId).toBe('cat-airline-off');
    expect(byPrefix.get('14')?.categoryId).toBe('cat-storage');
    expect(byPrefix.get('15')?.categoryId).toBe('cat-storage');
    expect(byPrefix.get('16')?.categoryId).toBe('cat-pub-circ');
    expect(byPrefix.get('17')?.categoryId).toBe('cat-tech');
  });

  it('ignore les faux positifs (3.11.1, 3.12.2, carrés dispersés) et lit uniquement le bloc LEGEND quel que soit le nombre d’entrées', async () => {
    const legendDefs: Array<[string, number]> = [
      ['02_PASS & ID CHECKING', 0xf29df2],
      ['03_SECURITY/ SCREENING', 0xf462df],
      ['04_ARRIVAL/ IN-TRANSIT', 0xc6c2df],
      ['07_RESTROOM', 0x6ab4f5],
      ['11_FIRST AID CLINIC', 0xf4ac0a],
      ['12_OFFICE', 0xffff00],
      ['14_SUPPORT FACILITY', 0xe67399],
      ['15_BOH', 0xa3ab00],
      ['16_CIRCULATION', 0xffa07a],
      ['17_MEP', 0x8c8c8c],
      ['18_LOUNGE', 0x5c7cfa],
      ['19_RETAIL', 0x20c997],
    ];
    const parts: string[] = [
      '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LAYER',
      '0', 'LAYER', '2', '0', '70', '0', '62', '7',
      '0', 'LAYER', '2', 'ZONES', '70', '0', '62', '7',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      // Titre LEGEND :- au-dessus de la colonne de 12 entrées
      ...textEnt('HDR', 1000, 12400, 'LEGEND :-'),
    ];
    legendDefs.forEach(([label, color], i) => {
      const y0 = 11400 - i * 650;
      parts.push(...lwpolyLayer(`LB${i}`, '0', 7, [[1000, y0], [1400, y0], [1400, y0 + 400], [1000, y0 + 400]]));
      parts.push(...hatchRect(`LH${i}`, '0', color, 1000, y0, 1400, y0 + 400));
      parts.push(...textEnt(`LT${i}`, 1520, y0 + 200, label));
    });
    // Faux positifs dispersés dans le plan (comme 3.11.1, 3.11.2, 3.12.1, 3.12.2 sur PTB l3-zonage.dxf)
    const noise: Array<[string, number, number, number]> = [
      ['3.11.1', 12000, 9000, 0xffff00],
      ['3.11.2', 14000, 8200, 0xffa500],
      ['3.12.1', 16000, 7400, 0xff69b4],
      ['3.12.2', 18000, 6600, 0xff69b4],
      ['05_FAKE ROOM', 21000, 4200, 0x00ff00],
    ];
    noise.forEach(([txt, x, y, color], i) => {
      parts.push(...hatchRect(`NH${i}`, 'ZONES', color, x, y, x + 400, y + 400));
      parts.push(...textEnt(`NT${i}`, x + 520, y + 200, txt));
    });
    // Grande emprise globale
    parts.push(...lwpolyLayer('FRAME', 'ZONES', 7, [[0, 0], [40000, 0], [40000, 20000], [0, 20000]]));
    parts.push('0', 'ENDSEC', '0', 'EOF');

    const raw = await parseDxfRawAsync(parts.join('\n'));
    const entries = detectPlanLegend(raw);
    expect(entries).toHaveLength(12);
    expect(entries.some((e) => e.label === '11.1' || e.label === '12.2' || e.label === 'FAKE ROOM')).toBe(false);
    expect(entries.find((e) => e.code === '02')?.colorHex?.toUpperCase()).toBe('#F29DF2');
    expect(entries.find((e) => e.code === '19')?.label).toBe('RETAIL');
  });
});


