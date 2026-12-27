import React from 'react';
import { ArrowUpDown, Crosshair, X } from 'lucide-react';
import { VERTICAL_ELEMENT_PRESETS } from '../../engines/cadDrawingEngine';
import type { AirportProject, AppLanguage, CirculationNode, VerticalElementCategory } from '../../schema/types';

interface VerticalCirculationTableProps {
  project: AirportProject;
  activeLevelId: string;
  onFocusNode: (node: CirculationNode) => void;
  onClose: () => void;
  lang: AppLanguage;
}

function inferCategory(n: CirculationNode): VerticalElementCategory {
  if (n.verticalCategory) return n.verticalCategory;
  const c = n.code.toUpperCase();
  if (c.startsWith('VVIP')) return 'VVIP';
  if (c.startsWith('STB') || c.startsWith('ST-') || c.includes('EMERG')) return 'EMERGENCY';
  if (c.startsWith('SL') || c.startsWith('DL') || c.startsWith('FL') || c.startsWith('CHU') || c.startsWith('BLF')) return 'STAFF';
  return 'PAX';
}

/**
 * Compact Vertical Circulation Reference Matrix (TYPE | CONNECTION | FLOW | FUNCTION)
 * modeled directly after the attached airport Level 1 / Level 2 / Level 3 diagrams.
 */
export function VerticalCirculationTable({
  project, activeLevelId, onFocusNode, onClose, lang,
}: VerticalCirculationTableProps) {
  const verticalNodes = project.nodes.filter(
    (n) =>
      n.levelId === activeLevelId &&
      (n.isVerticalConnector ||
        n.type === 'ESCALATOR' ||
        n.type === 'ELEVATOR' ||
        n.type === 'STAIRCASE' ||
        n.type === 'RAMP' ||
        n.type === 'BAGGAGE_CHUTE')
  );

  const catOrder: VerticalElementCategory[] = ['PAX', 'STAFF', 'VVIP', 'EMERGENCY'];
  const sorted = [...verticalNodes].sort(
    (a, b) => catOrder.indexOf(inferCategory(a)) - catOrder.indexOf(inferCategory(b))
  );

  const levelCode = (id: string) => project.levels.find((l) => l.id === id)?.code ?? id;

  return (
    <div className="kjl-drawer-in absolute top-14 right-3 w-[430px] max-w-[92vw] max-h-[65%] rounded-xl border studio-border studio-glass shadow-2xl flex flex-col overflow-hidden z-20">
      <div className="px-3.5 py-2.5 border-b studio-border flex items-center justify-between gap-2">
        <div className="font-display text-xs font-bold studio-ink flex items-center gap-1.5">
          <ArrowUpDown className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          {lang === 'fr' ? 'Éléments de circulation verticale' : 'Vertical Circulation Elements'}
          <span className="font-mono text-[10px] studio-ink-muted">({sorted.length})</span>
        </div>
        <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Color Legend Strip matching reference slides */}
      <div className="px-3 py-1.5 border-b studio-border flex items-center gap-2.5 flex-wrap text-[10px] font-semibold studio-ink-2">
        {VERTICAL_ELEMENT_PRESETS.map((p) => (
          <span key={p.category} className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: p.colorHex }} />
            {p.category}
          </span>
        ))}
      </div>

      <div className="flex-1 overflow-auto">
        {sorted.length === 0 ? (
          <div className="p-6 text-center text-xs studio-ink-muted">
            {lang === 'fr'
              ? 'Aucun élément vertical sur ce niveau. Utilisez l’outil de marquage vertical pour en placer.'
              : 'No vertical elements on this floor. Use the vertical marker tool to place one.'}
          </div>
        ) : (
          <table className="w-full text-[10.5px]">
            <thead className="sticky top-0 studio-surface-2 border-b studio-border text-[9.5px] studio-ink-muted tracking-wide">
              <tr>
                <th className="text-left py-1.5 px-2 font-semibold">TYPE</th>
                <th className="text-left py-1.5 px-2 font-semibold">CONNECTION</th>
                <th className="text-left py-1.5 px-2 font-semibold">FLOW</th>
                <th className="text-left py-1.5 px-2 font-semibold">FUNCTION</th>
                <th className="w-6" />
              </tr>
            </thead>
            <tbody className="divide-y studio-border">
              {sorted.map((n) => {
                const cat = inferCategory(n);
                const preset = VERTICAL_ELEMENT_PRESETS.find((p) => p.category === cat) ?? VERTICAL_ELEMENT_PRESETS[0];
                const conn = n.connectionLabel
                  ?? (n.connectedLevelIds && n.connectedLevelIds.length > 0
                    ? n.connectedLevelIds.map(levelCode).join(' – ')
                    : levelCode(n.levelId));
                return (
                  <tr
                    key={n.id}
                    onClick={() => onFocusNode(n)}
                    className="hover:bg-slate-500/8 cursor-pointer"
                  >
                    <td className="py-1.5 px-2 font-mono font-bold whitespace-nowrap" style={{ backgroundColor: `${preset.colorHex}26`, color: preset.category === 'EMERGENCY' ? '#DC2626' : undefined }}>
                      <span className="inline-block w-1.5 h-3 rounded-sm mr-1.5 align-middle" style={{ backgroundColor: preset.colorHex }} />
                      {n.code}
                    </td>
                    <td className="py-1.5 px-2 font-mono studio-ink-2 whitespace-nowrap">{conn}</td>
                    <td className="py-1.5 px-2 font-mono studio-ink-2 whitespace-nowrap">{n.flowDirectionLabel ?? 'Up/Down'}</td>
                    <td className="py-1.5 px-2 studio-ink-muted truncate max-w-[160px]">{n.functionDesc ?? n.label}</td>
                    <td className="pr-2"><Crosshair className="w-3 h-3 studio-ink-muted" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
