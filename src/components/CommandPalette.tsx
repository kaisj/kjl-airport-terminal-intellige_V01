import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  DoorOpen,
  FileCode2,
  FileSpreadsheet,
  GitBranch,
  Layers,
  MapPin,
  Palette,
  Printer,
  Redo2,
  Search,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react';
import { MODULE_NAV } from '../i18n';
import type { AirportProject, AppLanguage, ModuleId } from '../schema/types';
import type { SymbologyMode } from './PlanCanvas';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  lang: AppLanguage;
  project: AirportProject;
  activeLevelId: string;
  activeScenarioId: string;
  canUndo: boolean;
  canRedo: boolean;
  onSelectModule: (id: ModuleId) => void;
  onSelectLevel: (id: string) => void;
  onSelectScenario: (id: string) => void;
  onSelectSymbology: (mode: SymbologyMode) => void;
  onJumpToZone: (zoneId: string, levelId: string) => void;
  onJumpToOpening: (openingId: string, levelId: string) => void;
  onExportDxfLevel: () => void;
  onExportDxfAll: () => void;
  onExportSurfacesXlsx: () => void;
  onExportFullXlsx: () => void;
  onPrintDossier: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  lang,
  project,
  activeLevelId,
  activeScenarioId,
  canUndo,
  canRedo,
  onSelectModule,
  onSelectLevel,
  onSelectScenario,
  onSelectSymbology,
  onJumpToZone,
  onJumpToOpening,
  onExportDxfLevel,
  onExportDxfAll,
  onExportSurfacesXlsx,
  onExportFullXlsx,
  onPrintDossier,
  onUndo,
  onRedo,
}: CommandPaletteProps) {
  const fr = lang === 'fr';
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    // Exports & deliverables
    const gExport = fr ? 'Exports & Livrables' : 'Exports & Deliverables';
    list.push(
      {
        id: 'exp-dossier',
        group: gExport,
        label: fr ? 'Générer Dossier PDF Comité & Chantier' : 'Generate Committee & Site PDF Dossier',
        hint: 'PDF',
        keywords: 'pdf dossier comite chantier rapport imprimer print',
        icon: <Printer className="w-3.5 h-3.5 text-sky-500" />,
        run: onPrintDossier,
      },
      {
        id: 'exp-dxf-lvl',
        group: gExport,
        label: fr ? 'Exporter DXF AutoCAD (niveau actif)' : 'Export AutoCAD DXF (active level)',
        hint: 'DXF',
        keywords: 'dxf autocad cad export plan niveau',
        icon: <FileCode2 className="w-3.5 h-3.5 text-amber-500" />,
        run: onExportDxfLevel,
      },
      {
        id: 'exp-dxf-all',
        group: gExport,
        label: fr ? 'Exporter DXF AutoCAD (tous niveaux)' : 'Export AutoCAD DXF (all levels)',
        hint: 'DXF',
        keywords: 'dxf autocad multi niveaux all levels export',
        icon: <FileCode2 className="w-3.5 h-3.5 text-orange-500" />,
        run: onExportDxfAll,
      },
      {
        id: 'exp-xlsx-so',
        group: gExport,
        label: fr ? 'Exporter Excel Surfaces & Ouvertures' : 'Export Excel Areas & Openings',
        hint: 'XLSX',
        keywords: 'excel xlsx tableur surfaces ouvertures metres pmr',
        icon: <FileSpreadsheet className="w-3.5 h-3.5 text-teal-500" />,
        run: onExportSurfacesXlsx,
      },
      {
        id: 'exp-xlsx-full',
        group: gExport,
        label: fr ? 'Exporter Excel Complet (10 onglets)' : 'Export Full Excel (10 sheets)',
        hint: 'XLSX',
        keywords: 'excel xlsx complet rapport 10 onglets',
        icon: <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />,
        run: onExportFullXlsx,
      },
    );

    // Quick actions
    const gAct = fr ? 'Actions rapides' : 'Quick Actions';
    if (canUndo) {
      list.push({
        id: 'act-undo',
        group: gAct,
        label: fr ? 'Annuler la dernière action' : 'Undo last action',
        hint: 'Ctrl+Z',
        keywords: 'undo annuler retour',
        icon: <Undo2 className="w-3.5 h-3.5" />,
        run: onUndo,
      });
    }
    if (canRedo) {
      list.push({
        id: 'act-redo',
        group: gAct,
        label: fr ? 'Rétablir la dernière action' : 'Redo last action',
        hint: 'Ctrl+Y',
        keywords: 'redo retablir refaire',
        icon: <Redo2 className="w-3.5 h-3.5" />,
        run: onRedo,
      });
    }

    // Symbology overlays
    const gSym = fr ? 'Symbologie & Cartographie' : 'Symbology & Cartography';
    const syms: { mode: SymbologyMode; label: string; kw: string; icon?: React.ReactNode }[] = [
      { mode: 'COMPLIANCE', label: fr ? 'Cartographie Conformité PMR & Sûreté' : 'PMR & Security Compliance Map', kw: 'pmr surete conformite audit badge compliance', icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" /> },
      { mode: 'TOPO_COVERAGE', label: fr ? 'Couverture TopoTwin (exact)' : 'TopoTwin Coverage (exact)', kw: 'topotwin sliver overlap recouvrement' },
      { mode: 'CATEGORY', label: fr ? 'Couleur par Catégorie' : 'Color by Category', kw: 'categorie category' },
      { mode: 'ACCESS', label: fr ? 'Couleur par Accès / Sûreté' : 'Color by Access', kw: 'acces surete access' },
      { mode: 'HEATMAP', label: fr ? 'Carte de chaleur flux' : 'Flow Heatmap', kw: 'heatmap chaleur charge' },
      { mode: 'LOT', label: fr ? 'Couleur par Lot travaux' : 'Color by Work Lot', kw: 'lot travaux chantier' },
    ];
    for (const s of syms) {
      list.push({
        id: `sym-${s.mode}`,
        group: gSym,
        label: s.label,
        hint: fr ? 'Calque' : 'Overlay',
        keywords: `symbologie calque ${s.kw}`,
        icon: s.icon ?? <Palette className="w-3.5 h-3.5 text-sky-500" />,
        run: () => onSelectSymbology(s.mode),
      });
    }

    // Modules
    const gMod = fr ? 'Modules' : 'Modules';
    for (const m of MODULE_NAV) {
      list.push({
        id: `mod-${m.id}`,
        group: gMod,
        label: fr ? m.labelFr : m.labelEn,
        hint: fr ? m.descFr : m.descEn,
        keywords: `${m.id} ${m.labelFr} ${m.labelEn} ${m.descFr}`,
        icon: <ArrowRight className="w-3.5 h-3.5 studio-ink-muted" />,
        run: () => onSelectModule(m.id),
      });
    }

    // Levels
    const gLv = fr ? 'Niveaux' : 'Levels';
    for (const lv of [...project.levels].sort((a, b) => a.order - b.order)) {
      list.push({
        id: `lv-${lv.id}`,
        group: gLv,
        label: `${lv.code} — ${lv.name}`,
        hint: lv.id === activeLevelId ? (fr ? 'Actif' : 'Active') : `${lv.elevationMeters} m`,
        keywords: `niveau level ${lv.code} ${lv.name}`,
        icon: <Layers className="w-3.5 h-3.5 text-cyan-500" />,
        run: () => onSelectLevel(lv.id),
      });
    }

    // Scenarios
    const gScn = fr ? 'Scénarios' : 'Scenarios';
    for (const sc of project.scenarios.filter((s) => !s.isArchived)) {
      list.push({
        id: `scn-${sc.id}`,
        group: gScn,
        label: `${sc.code} — ${sc.name}`,
        hint: sc.id === activeScenarioId ? (fr ? 'Actif' : 'Active') : `${sc.overrides.length} deltas`,
        keywords: `scenario ${sc.code} ${sc.name}`,
        icon: <GitBranch className="w-3.5 h-3.5 text-violet-500" />,
        run: () => onSelectScenario(sc.id),
      });
    }

    // Zones (top matching / searchable)
    const gZone = fr ? 'Zones' : 'Zones';
    for (const z of project.zones) {
      list.push({
        id: `zone-${z.id}`,
        group: gZone,
        label: `${z.code} · ${z.name}`,
        hint: `${z.areaMeters2.toFixed(0)} m²`,
        keywords: `zone ${z.code} ${z.name} ${z.levelId}`,
        icon: <MapPin className="w-3.5 h-3.5 text-sky-500" />,
        run: () => onJumpToZone(z.id, z.levelId),
      });
    }

    // Openings
    const gOp = fr ? 'Ouvertures & Baies' : 'Openings & Bays';
    for (const op of project.openings ?? []) {
      list.push({
        id: `op-${op.id}`,
        group: gOp,
        label: `${op.code} · ${op.kind}`,
        hint: op.widthMeters?.value != null ? `${op.widthMeters.value.toFixed(2)} m` : '?',
        keywords: `ouverture baie porte opening ${op.code} ${op.kind}`,
        icon: <DoorOpen className="w-3.5 h-3.5 text-teal-500" />,
        run: () => onJumpToOpening(op.id, op.levelId),
      });
    }

    return list;
  }, [
    fr, project, activeLevelId, activeScenarioId, canUndo, canRedo,
    onSelectModule, onSelectLevel, onSelectScenario, onSelectSymbology,
    onJumpToZone, onJumpToOpening, onExportDxfLevel, onExportDxfAll,
    onExportSurfacesXlsx, onExportFullXlsx, onPrintDossier, onUndo, onRedo,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Show compact priority slice when query is empty
      return items.filter((it) => !it.id.startsWith('zone-') && !it.id.startsWith('op-')).slice(0, 28);
    }
    const terms = q.split(/\s+/);
    return items
      .filter((it) => {
        const hay = `${it.label} ${it.hint ?? ''} ${it.keywords}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 32);
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const exec = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[11vh] px-4 bg-slate-950/55 kjl-backdrop-in"
      onMouseDown={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={fr ? 'Palette de commandes' : 'Command palette'}
    >
      <div
        className="kjl-bevel kjl-modal-in w-full max-w-xl rounded-2xl border studio-border studio-surface shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b studio-border">
          <Search className="w-4 h-4 studio-ink-muted shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                exec(filtered[activeIndex]);
              }
            }}
            placeholder={fr ? 'Rechercher une commande, zone, ouverture, export DXF/PDF…' : 'Search command, zone, opening, DXF/PDF export…'}
            className="flex-1 bg-transparent outline-none text-sm studio-ink placeholder:studio-ink-muted"
          />
          <kbd className="px-1.5 py-0.5 rounded border studio-border text-[10px] font-mono studio-ink-muted">ESC</kbd>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[54vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs studio-ink-muted">
              {fr ? 'Aucun résultat pour cette recherche.' : 'No matching commands.'}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const showGroup = idx === 0 || filtered[idx - 1].group !== item.group;
              const selected = idx === activeIndex;
              return (
                <React.Fragment key={item.id}>
                  {showGroup && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider studio-ink-muted">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => exec(item)}
                    className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                      selected ? 'bg-sky-500/15 studio-ink font-semibold' : 'studio-ink-2 hover:bg-slate-500/10'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="shrink-0">{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.hint && (
                      <span className="text-[10px] font-mono studio-ink-muted truncate max-w-[170px] shrink-0">
                        {item.hint}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-3.5 py-2 border-t studio-border text-[10px] font-mono studio-ink-muted flex items-center justify-between">
          <span>↑↓ {fr ? 'naviguer' : 'navigate'} · ↵ {fr ? 'exécuter' : 'run'} · ESC {fr ? 'fermer' : 'close'}</span>
          <span>{filtered.length} {fr ? 'résultat(s)' : 'result(s)'}</span>
        </div>
      </div>
    </div>
  );
}
