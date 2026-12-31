import { describe, expect, it } from 'vitest';
import {
  detectPlanLegend,
  importDxfFile,
  legendColorDistance,
  matchPlanLegendEntry,
  parseDxfRawAsync,
} from '../src/engines/dxfParser';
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
