import { describe, expect, it } from 'vitest';
import {
  collectFilteredDxf,
  DEFAULT_HATCH_PRESERVE_PATTERNS,
  HEAVY_NON_ZONE_ENTITY_TYPES,
  inspectDxfStream,
  matchesLayerPatterns,
  parseLayerPatternList,
} from '../src/engines/dxfStreamFilter';
import { importDxfFile } from '../src/engines/dxfParser';

async function* toLines(text: string): AsyncGenerator<string> {
  for (const line of text.split('\n')) yield line;
}

const pairs = (...list: Array<[number, string]>): string =>
  list.map(([code, value]) => `${code}\n${value}`).join('\n') + '\n';

const BHY_DOOR =
  'BHY-Door-Double Flush Panel - C1030_BHY_DoorDoubleFlushPanel_2400x2400_ADO3';

const SAMPLE_DXF =
  pairs(
    [0, 'SECTION'], [2, 'HEADER'],
    [9, '$INSUNITS'], [70, '6'],
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'TABLES'],
    [0, 'LAYER'], [2, 'A-PLAN'], [70, '0'], [62, '7'],
    [0, 'LAYER'], [2, 'B-JUNK'], [70, '0'], [62, '1'],
    [0, 'LAYER'], [2, 'C-EMPTY'], [70, '0'], [62, '3'],
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'BLOCKS'],
    [0, 'BLOCK'], [8, 'B-JUNK'], [2, '*D1'],
    [0, 'LINE'], [8, 'B-JUNK'], [10, '0'], [20, '0'], [11, '1'], [21, '1'],
    [0, 'ENDBLK'], [8, 'B-JUNK'],
    [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    // LWPOLYLINE fermé sur A-PLAN (contour de zone)
    [0, 'LWPOLYLINE'], [5, '10'], [8, 'A-PLAN'], [70, '1'],
    [10, '0'], [20, '0'], [10, '20'], [20, '0'], [10, '20'], [20, '10'], [10, '0'], [20, '10'],
    // LINE sur B-JUNK
    [0, 'LINE'], [5, '11'], [8, 'B-JUNK'], [10, '0'], [20, '0'], [11, '5'], [21, '5'],
    // TEXT sans code 8 → calque '0' par défaut
    [0, 'TEXT'], [5, '12'], [10, '3'], [20, '3'], [40, '0.5'], [1, 'Hall'],
    // INSERT porte BHY sur A-PLAN
    [0, 'INSERT'], [5, '13'], [8, 'A-PLAN'], [2, BHY_DOOR], [10, '20'], [20, '5'],
    // Ancienne POLYLINE + SEQEND sur B-JUNK
    [0, 'POLYLINE'], [5, '14'], [8, 'B-JUNK'], [70, '1'],
    [0, 'VERTEX'], [8, 'B-JUNK'], [10, '0'], [20, '0'],
    [0, 'VERTEX'], [8, 'B-JUNK'], [10, '9'], [20, '9'],
    [0, 'SEQEND'], [8, 'B-JUNK'],
    [0, 'ENDSEC'],
    [0, 'EOF'],
  );

describe('inspectDxfStream', () => {
  it('counts ENTITIES per layer (SEQEND excluded, missing layer = 0) and lists TABLES-only layers', async () => {
    const inspection = await inspectDxfStream(toLines(SAMPLE_DXF));
    const byName = new Map(inspection.layers.map((l) => [l.name, l]));
    expect(byName.get('A-PLAN')?.entities).toBe(2); // LWPOLYLINE + INSERT
    expect(byName.get('B-JUNK')?.entities).toBe(2); // LINE + POLYLINE (VERTEX/SEQEND rattachés, non comptés)
    expect(byName.get('0')?.entities).toBe(1); // TEXT sans code 8
    expect(byName.get('C-EMPTY')?.entities).toBe(0);
    expect(inspection.totalEntities).toBe(5);
    // Les entités de la section BLOCKS ne comptent pas (parité avec le parseur client).
    expect(byName.get('B-JUNK')?.approxBytes).toBeGreaterThan(0);
    expect(byName.get('A-PLAN')?.approxBytes).toBeGreaterThan(byName.get('0')?.approxBytes ?? 0);
  });
});

describe('filterDxfStream / collectFilteredDxf', () => {
  it('keeps HEADER + TABLES and only the chosen layers\u2019 entities, dropping BLOCKS', async () => {
    const filtered = await collectFilteredDxf(toLines(SAMPLE_DXF), new Set(['A-PLAN']));
    expect(filtered).toContain('$INSUNITS');
    expect(filtered).toContain('A-PLAN');
    expect(filtered).toContain('LWPOLYLINE');
    expect(filtered).toContain(BHY_DOOR);
    // TABLES est conservé tel quel (les noms de calques y figurent donc
    // toujours) : on vérifie l'absence des *entités* B-JUNK et de la section BLOCKS.
    expect(filtered).not.toContain('\nLINE\n');
    expect(filtered).not.toContain('\nBLOCKS\n');
    expect(filtered).not.toContain('SEQEND');
    expect(filtered.trimEnd().endsWith('EOF')).toBe(true);
  });

  it('keeps SEQEND attached to a kept parent POLYLINE and drops it with a dropped one', async () => {
    const kept = await collectFilteredDxf(toLines(SAMPLE_DXF), new Set(['B-JUNK']));
    expect(kept).toContain('POLYLINE');
    expect(kept).toContain('SEQEND');
    expect(kept).not.toContain('LWPOLYLINE');
    expect(kept).not.toContain(BHY_DOOR);
  });

  it('produces a DXF the regular importer can parse (kept layers only)', async () => {
    const filtered = await collectFilteredDxf(toLines(SAMPLE_DXF), new Set(['A-PLAN']));
    const res = importDxfFile(filtered, 'filtered.dxf', {
      targetLevelId: 'lvl-0',
      mode: 'SINGLE_LEVEL',
      excludedLayers: [],
      originOffset: { x: 0, y: 0 },
    });
    const layerNames = new Set(res.geometries.map((g) => res.layers.find((l) => l.id === g.layerId)?.name));
    expect(layerNames).toEqual(new Set(['A-PLAN']));
    expect(res.geometries.some((g) => g.entityType === 'BlockReference' && g.blockName === BHY_DOOR)).toBe(true);
    expect(res.candidateZoneGeomIds.length).toBeGreaterThanOrEqual(1);
    expect(res.drawing.units).toBe('Meters');
  });

  it('strips heavy non-zone entities when excludeEntityTypes is provided and reports compactBytes', async () => {
    const withHeavy = pairs(
      [0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, '6'], [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'TABLES'], [0, 'LAYER'], [2, 'A-PLAN'], [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'ENTITIES'],
      [0, 'LWPOLYLINE'], [8, 'A-PLAN'], [70, '1'], [10, '0'], [20, '0'], [10, '10'], [20, '0'], [10, '10'], [20, '10'],
      [0, 'HATCH'], [8, 'A-PLAN'], [2, 'SOLID'], [10, '0'], [20, '0'],
      [0, 'DIMENSION'], [8, 'A-PLAN'], [10, '0'], [20, '0'],
      [0, 'WIPEOUT'], [8, 'A-PLAN'], [10, '0'], [20, '0'],
      [0, 'ENDSEC'],
      [0, 'EOF'],
    );
    const inspection = await inspectDxfStream(toLines(withHeavy));
    const stat = inspection.layers.find((l) => l.name === 'A-PLAN');
    expect(stat?.heavyEntities).toBe(3);
    expect(inspection.totalHeavyEntities).toBe(3);
    expect((stat?.compactBytes ?? 0)).toBeLessThan(stat?.approxBytes ?? 0);

    const stripped = await collectFilteredDxf(
      toLines(withHeavy),
      new Set(['A-PLAN']),
      { excludeEntityTypes: HEAVY_NON_ZONE_ENTITY_TYPES },
    );
    expect(stripped).toContain('LWPOLYLINE');
    expect(stripped).not.toContain('HATCH');
    expect(stripped).not.toContain('DIMENSION');
    expect(stripped).not.toContain('WIPEOUT');
  });

  it('parses and matches zoning layer wildcard patterns (case-insensitive)', () => {
    const patterns = parseLayerPatternList(' *zoni* , *LOT* ; zone ');
    expect(patterns).toEqual(['*zoni*', '*LOT*', 'zone']);
    expect(matchesLayerPatterns('A-ZONING-HATCH', patterns)).toBe(true);
    expect(matchesLayerPatterns('lot-01', patterns)).toBe(true);
    expect(matchesLayerPatterns('SUBZONE_B', patterns)).toBe(true);
    expect(matchesLayerPatterns('A-WALL', patterns)).toBe(false);
    expect(matchesLayerPatterns('0', patterns)).toBe(false);
    expect(matchesLayerPatterns('A-ZONING', DEFAULT_HATCH_PRESERVE_PATTERNS)).toBe(true);
  });

  it('reports hatchEntities/hatchBytes and preserves HATCH only on matching zoning layers', async () => {
    const dxfWithZoningHatches = pairs(
      [0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, '6'], [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'TABLES'],
      [0, 'LAYER'], [2, 'A-ZONING'],
      [0, 'LAYER'], [2, 'LOT-01'],
      [0, 'LAYER'], [2, 'A-WALL'],
      [0, 'ENDSEC'],
      [0, 'SECTION'], [2, 'ENTITIES'],
      [0, 'HATCH'], [5, 'H1'], [8, 'A-ZONING'], [2, 'SOLID'], [10, '0'], [20, '0'],
      [0, 'HATCH'], [5, 'H2'], [8, 'LOT-01'], [2, 'ANSI31'], [10, '0'], [20, '0'],
      [0, 'HATCH'], [5, 'H3'], [8, 'A-WALL'], [2, 'SOLID'], [10, '0'], [20, '0'],
      [0, 'DIMENSION'], [5, 'D1'], [8, 'A-ZONING'], [10, '0'], [20, '0'],
      [0, 'LWPOLYLINE'], [5, 'P1'], [8, 'A-WALL'], [70, '1'], [10, '0'], [20, '0'], [10, '5'], [20, '0'], [10, '5'], [20, '5'],
      [0, 'ENDSEC'],
      [0, 'EOF'],
    );

    const inspection = await inspectDxfStream(toLines(dxfWithZoningHatches));
    const byName = new Map(inspection.layers.map((l) => [l.name, l]));
    expect(byName.get('A-ZONING')?.hatchEntities).toBe(1);
    expect((byName.get('A-ZONING')?.hatchBytes ?? 0)).toBeGreaterThan(0);
    expect(byName.get('LOT-01')?.hatchEntities).toBe(1);
    expect(byName.get('A-WALL')?.hatchEntities).toBe(1);

    const filtered = await collectFilteredDxf(
      toLines(dxfWithZoningHatches),
      new Set(['A-ZONING', 'LOT-01', 'A-WALL']),
      {
        excludeEntityTypes: HEAVY_NON_ZONE_ENTITY_TYPES,
        preserveHatchLayerPatterns: ['*zoni*', '*lot*'],
      },
    );
    expect(filtered).toContain('\nH1\n');
    expect(filtered).toContain('\nH2\n');
    expect(filtered).not.toContain('\nH3\n');
    expect(filtered).not.toContain('\nD1\n');
    expect(filtered).toContain('\nP1\n');
  });
});
