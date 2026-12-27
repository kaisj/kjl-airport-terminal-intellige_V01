import React from 'react';
import {
  ArrowUpDown,
  Check,
  Magnet,
  MoveHorizontal,
  PenTool,
  Pentagon,
  RectangleHorizontal,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  LINE_STYLE_OPTIONS,
  TERMINAL_FLOW_PRESETS,
  VERTICAL_ELEMENT_PRESETS,
  type SnapSettings,
} from '../../engines/cadDrawingEngine';
import type {
  AccessRestriction,
  AirportProject,
  AppLanguage,
  FlowAnimationDir,
  FlowArrowHead,
  FlowLineStyle,
  FlowRoutingMode,
  NodeType,
  TerminalFlowCategory,
  VerticalElementCategory,
} from '../../schema/types';
import { ACCESS_LABELS } from '../../i18n';

export interface ZoneDraftConfig {
  code: string;
  name: string;
  categoryId: string;
  accessRestriction: AccessRestriction;
  colorOverride: string;
}

export interface VerticalDraftConfig {
  verticalCategory: VerticalElementCategory;
  type: NodeType;
  code: string;
  flowDirectionLabel: 'Up' | 'Down' | 'Up/Down';
  targetLevelId: string;
  functionDesc: string;
}

export interface FlowLineDraftConfig {
  code: string;
  name: string;
  category: TerminalFlowCategory;
  colorHex: string;
  width: number;
  opacity: number;
  lineStyle: FlowLineStyle;
  routing: FlowRoutingMode;
  startHead: FlowArrowHead;
  endHead: FlowArrowHead;
  animated: boolean;
  animationDir: FlowAnimationDir;
  animationSpeed: number;
  glow: boolean;
  showStepNumbers: boolean;
  calloutFrom: string;
  calloutTo: string;
}

interface DrawingStudioBarProps {
  tool: 'draw-zone-rect' | 'draw-zone-poly' | 'draw-security-zone' | 'draw-flow-line' | 'place-vertical';
  project: AirportProject;
  activeLevelId: string;
  snap: SnapSettings;
  onChangeSnap: (next: SnapSettings) => void;
  zoneDraft: ZoneDraftConfig;
  onChangeZoneDraft: (next: ZoneDraftConfig) => void;
  verticalDraft: VerticalDraftConfig;
  onChangeVerticalDraft: (next: VerticalDraftConfig) => void;
  flowDraft: FlowLineDraftConfig;
  onChangeFlowDraft: (next: FlowLineDraftConfig) => void;
  draftPointCount: number;
  onFinishDraft: () => void;
  onUndoDraftPoint: () => void;
  onCancelDraft: () => void;
  lang: AppLanguage;
}

const ZONE_SWATCHES = ['#0284C7', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#22C55E', '#CA8A04'];

function LineStylePreview({ styleId, color }: { styleId: FlowLineStyle; color: string }) {
  const dash =
    styleId === 'dashed' ? '6 3.5' :
    styleId === 'dotted' ? '0.6 3.8' :
    styleId === 'chevron' ? '4 3 1.4 3' :
    styleId === 'beads' ? '0.2 7' :
    styleId === 'arrows' ? '6 4' :
    undefined;

  return (
    <svg viewBox="0 0 48 12" className="w-full h-3.5 overflow-visible">
      {styleId === 'neon' && (
        <line x1="2" y1="6" x2="46" y2="6" stroke={color} strokeWidth="6" strokeLinecap="round" opacity="0.28" />
      )}
      {styleId === 'double' ? (
        <>
          <line x1="2" y1="6" x2="46" y2="6" stroke={color} strokeWidth="4.2" strokeLinecap="round" />
          <line x1="2" y1="6" x2="46" y2="6" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
        </>
      ) : (
        <>
          <line
            x1="2"
            y1="6"
            x2="46"
            y2="6"
            stroke={color}
            strokeWidth={styleId === 'beads' ? 4.2 : styleId === 'dotted' ? 3 : 2.4}
            strokeDasharray={dash}
            strokeLinecap={styleId === 'chevron' ? 'square' : 'round'}
          />
          {styleId === 'neon' && (
            <line x1="2" y1="6" x2="46" y2="6" stroke="#FFFFFF" strokeWidth="1" strokeDasharray="7 6" strokeLinecap="round" />
          )}
          {styleId === 'beads' && (
            <line x1="2" y1="6" x2="46" y2="6" stroke="#FFFFFF" strokeWidth="1.4" strokeDasharray="0.2 7" strokeLinecap="round" />
          )}
          {styleId === 'arrows' && (
            <path d="M22 3 L27 6 L22 9 M33 3 L38 6 L33 9" fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </>
      )}
    </svg>
  );
}

const CODE_PREFIXES = ['ESC-A', 'PL-A', 'STB-A', 'SL-A', 'DL-A', 'FL-B', 'VVIPL-A', 'STF-A'];

export function DrawingStudioBar({
  tool,
  project,
  activeLevelId,
  snap,
  onChangeSnap,
  zoneDraft,
  onChangeZoneDraft,
  verticalDraft,
  onChangeVerticalDraft,
  flowDraft,
  onChangeFlowDraft,
  draftPointCount,
  onFinishDraft,
  onUndoDraftPoint,
  onCancelDraft,
  lang,
}: DrawingStudioBarProps) {
  const isSecurity = tool === 'draw-security-zone';
  const isZone = tool === 'draw-zone-rect' || tool === 'draw-zone-poly' || isSecurity;
  const isFlow = tool === 'draw-flow-line';
  const isVert = tool === 'place-vertical';

  const canFinish =
    (tool === 'draw-zone-poly' && draftPointCount >= 3) ||
    (tool === 'draw-flow-line' && draftPointCount >= 2);

  const otherLevels = project.levels.filter((l) => l.id !== activeLevelId);

  return (
    <div className="kjl-drawer-in absolute top-14 left-3 w-[308px] max-w-[calc(100vw-24px)] max-h-[calc(100%-96px)] rounded-xl border studio-border studio-glass shadow-2xl flex flex-col overflow-hidden z-20 text-xs">
      {/* Header */}
      <div className={`px-3 py-2 border-b studio-border flex items-center justify-between gap-2 shrink-0 ${isSecurity ? 'bg-red-500/10' : ''}`}>
        <div className="flex items-center gap-1.5 font-display font-bold studio-ink text-[11.5px] truncate">
          {tool === 'draw-zone-rect' && <RectangleHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
          {tool === 'draw-zone-poly' && <Pentagon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
          {isSecurity && <ShieldAlert className="w-3.5 h-3.5 shrink-0 text-red-500" />}
          {tool === 'draw-flow-line' && <PenTool className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
          {tool === 'place-vertical' && <ArrowUpDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
          <span>
            {tool === 'draw-zone-rect' && (lang === 'fr' ? 'Tracer une zone (Rectangle)' : 'Draw Zone (Rectangle)')}
            {tool === 'draw-zone-poly' && (lang === 'fr' ? 'Tracer une zone (Polygone)' : 'Draw Zone (Polygon)')}
            {isSecurity && (lang === 'fr' ? 'Zone de sécurité restreinte' : 'Restricted Security Zone')}
            {tool === 'draw-flow-line' && (lang === 'fr' ? 'Dessiner un flux animé' : 'Draw Animated Flow Line')}
            {tool === 'place-vertical' && (lang === 'fr' ? 'Circulation verticale' : 'Vertical Circulation')}
          </span>
        </div>
        <button
          type="button"
          onClick={onCancelDraft}
          title={lang === 'fr' ? 'Fermer l’outil (Échap)' : 'Close tool (Esc)'}
          className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* === Always-visible CAD Snapping Strip === */}
        <div className="p-2 rounded-lg border studio-border studio-surface-alt space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider studio-ink-muted flex items-center gap-1">
              <Magnet className="w-3 h-3" style={{ color: snap.enabled ? 'var(--accent)' : undefined }} />
              {lang === 'fr' ? 'Accrochage CAO' : 'CAD Snapping'}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onChangeSnap({ ...snap, enabled: !snap.enabled })}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold cursor-pointer border ${
                  snap.enabled
                    ? 'bg-sky-600 text-white border-sky-600'
                    : 'studio-border studio-ink-muted hover:bg-slate-500/10'
                }`}
              >
                SNAP [S]
              </button>
              <button
                type="button"
                onClick={() => onChangeSnap({ ...snap, ortho: !snap.ortho })}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold cursor-pointer border ${
                  snap.ortho
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'studio-border studio-ink-muted hover:bg-slate-500/10'
                }`}
              >
                ORTHO [O]
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-[10px]">
            <div className="flex items-center gap-2 flex-wrap studio-ink-2">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.snapToVertices}
                  onChange={(e) => onChangeSnap({ ...snap, snapToVertices: e.target.checked })}
                  className="accent-sky-600"
                />
                {lang === 'fr' ? 'Sommets' : 'Verts'}
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.snapToNodes}
                  onChange={(e) => onChangeSnap({ ...snap, snapToNodes: e.target.checked })}
                  className="accent-sky-600"
                />
                {lang === 'fr' ? 'Nœuds' : 'Nodes'}
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.snapToMidpoints}
                  onChange={(e) => onChangeSnap({ ...snap, snapToMidpoints: e.target.checked })}
                  className="accent-sky-600"
                />
                {lang === 'fr' ? 'Milieux' : 'Mids'}
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.snapToIntersections}
                  onChange={(e) => onChangeSnap({ ...snap, snapToIntersections: e.target.checked })}
                  className="accent-sky-600"
                />
                {lang === 'fr' ? 'Intersect.' : 'Intersect.'}
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.snapToNearest}
                  onChange={(e) => onChangeSnap({ ...snap, snapToNearest: e.target.checked })}
                  className="accent-sky-600"
                />
                {lang === 'fr' ? 'Sur ligne' : 'On edge'}
              </label>
            </div>
            <select
              value={snap.gridStep}
              onChange={(e) => onChangeSnap({ ...snap, gridStep: Number(e.target.value), snapToGrid: Number(e.target.value) > 0 })}
              className="studio-input px-1.5 py-0.5 font-mono text-[10px]"
              title={lang === 'fr' ? 'Pas de grille' : 'Grid step'}
            >
              <option value={0.5}>0.5m</option>
              <option value={1}>1m</option>
              <option value={2}>2m</option>
              <option value={5}>5m</option>
              <option value={0}>{lang === 'fr' ? 'Libre' : 'Off'}</option>
            </select>
          </div>
        </div>

        {/* === ZONE DRAWING CONFIG === */}
        {isZone && (
          <div className="space-y-2.5">
            <div className={`text-[10.5px] leading-snug rounded-lg px-2.5 py-1.5 border ${
              isSecurity
                ? 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
                : 'studio-ink-muted bg-sky-500/8 border-sky-500/20'
            }`}>
              {isSecurity ? (
                <span className="flex items-start gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {lang === 'fr'
                      ? 'Tracez la zone (glisser ou 2 clics) : contrôle automatique des accès Airside, points PIF et conflits publics.'
                      : 'Frame the zone (drag or 2 clicks): automatic Airside access, checkpoint, and public-zone conflict check.'}
                  </span>
                </span>
              ) : tool === 'draw-zone-rect'
                ? (lang === 'fr'
                  ? 'Cliquez-glissez ou cliquez 2 coins opposés pour cadrer la zone.'
                  : 'Click-drag or click 2 opposite corners to frame the zone.')
                : (lang === 'fr'
                  ? `Clics successifs (${draftPointCount} pts). Fermez sur le 1er sommet ou appuyez sur Entrée.`
                  : `Click points (${draftPointCount} pts). Click first vertex or press Enter to close.`)}
            </div>

            {isSecurity && (
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  { id: 'SECURITY_RESTRICTED' as AccessRestriction, labelFr: 'Sûreté restreinte', labelEn: 'Security Restr.', color: '#EF4444' },
                  { id: 'AIRSIDE_STERILE' as AccessRestriction, labelFr: 'Airside stérile', labelEn: 'Airside Sterile', color: '#6366F1' },
                  { id: 'INTERNATIONAL_TRANSIT' as AccessRestriction, labelFr: 'Transit Int.', labelEn: 'Int. Transit', color: '#8B5CF6' },
                  { id: 'FORBIDDEN' as AccessRestriction, labelFr: 'Accès interdit', labelEn: 'Forbidden', color: '#991B1B' },
                ]).map((opt) => {
                  const active = zoneDraft.accessRestriction === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeZoneDraft({ ...zoneDraft, accessRestriction: opt.id, colorOverride: opt.color })}
                      className={`px-2 py-1.5 rounded-lg border text-[10px] font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                        active ? 'ring-2 ring-red-500/50 border-red-500/60 studio-surface' : 'studio-border hover:bg-slate-500/5'
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: opt.color }} />
                      <span className="truncate studio-ink">{lang === 'fr' ? opt.labelFr : opt.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-[1fr_1.4fr] gap-2">
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">Code</label>
                <input
                  value={zoneDraft.code}
                  onChange={(e) => onChangeZoneDraft({ ...zoneDraft, code: e.target.value })}
                  className="studio-input w-full px-2 py-1 font-mono text-[11px]"
                  placeholder="Z-NEW"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Nom / Fonction' : 'Name'}</label>
                <input
                  value={zoneDraft.name}
                  onChange={(e) => onChangeZoneDraft({ ...zoneDraft, name: e.target.value })}
                  className="studio-input w-full px-2 py-1 text-[11px]"
                  placeholder={lang === 'fr' ? 'Nouvelle zone' : 'New zone'}
                />
              </div>
            </div>

            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Thème / Catégorie fonctionnelle' : 'Category / Theme'}</label>
              <select
                value={zoneDraft.categoryId}
                onChange={(e) => {
                  const cat = project.categories.find((c) => c.id === e.target.value);
                  onChangeZoneDraft({
                    ...zoneDraft,
                    categoryId: e.target.value,
                    colorOverride: cat?.colorHex ?? zoneDraft.colorOverride,
                  });
                }}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                {project.categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Restriction d’accès' : 'Access Restriction'}</label>
              <select
                value={zoneDraft.accessRestriction}
                onChange={(e) => onChangeZoneDraft({ ...zoneDraft, accessRestriction: e.target.value as AccessRestriction })}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                {Object.entries(ACCESS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{lang === 'fr' ? v.fr : v.en}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">{lang === 'fr' ? 'Couleur du thème' : 'Theme color'}</label>
              <div className="flex items-center gap-1.5 flex-wrap">
                {ZONE_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => onChangeZoneDraft({ ...zoneDraft, colorOverride: hex })}
                    className={`w-5 h-5 rounded-md border-2 cursor-pointer transition-transform ${
                      zoneDraft.colorOverride.toLowerCase() === hex.toLowerCase()
                        ? 'border-white scale-110 shadow ring-1 ring-sky-500'
                        : 'border-transparent'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <input
                  type="color"
                  value={zoneDraft.colorOverride}
                  onChange={(e) => onChangeZoneDraft({ ...zoneDraft, colorOverride: e.target.value })}
                  className="w-6 h-5 rounded border studio-border cursor-pointer bg-transparent p-0"
                  title={lang === 'fr' ? 'Couleur personnalisée' : 'Custom color'}
                />
              </div>
            </div>
          </div>
        )}

        {/* === VERTICAL CIRCULATION CONFIG === */}
        {isVert && (
          <div className="space-y-2.5">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                {lang === 'fr' ? 'Catégorie d’élément (Code couleur BIA)' : 'Element category'}
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {VERTICAL_ELEMENT_PRESETS.map((p) => {
                  const active = verticalDraft.verticalCategory === p.category;
                  return (
                    <button
                      key={p.category}
                      type="button"
                      onClick={() =>
                        onChangeVerticalDraft({
                          ...verticalDraft,
                          verticalCategory: p.category,
                          type: p.defaultType,
                          code: p.defaultPrefix,
                          functionDesc: p.defaultFunction,
                        })
                      }
                      className={`px-2 py-1.5 rounded-lg border text-left text-[10.5px] font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
                        active ? 'ring-2 ring-sky-500/60 studio-surface' : 'studio-border hover:bg-slate-500/5'
                      }`}
                    >
                      <span className="w-3 h-3 rounded-sm shrink-0 border border-black/10" style={{ backgroundColor: p.colorHex }} />
                      <span className="truncate studio-ink">{p.category}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Type' : 'Type'}</label>
                <select
                  value={verticalDraft.type}
                  onChange={(e) => onChangeVerticalDraft({ ...verticalDraft, type: e.target.value as NodeType })}
                  className="studio-input w-full px-2 py-1 text-[11px]"
                >
                  <option value="ESCALATOR">Escalator (ESC)</option>
                  <option value="ELEVATOR">Elevator / Lift (PL/SL/DL/FL)</option>
                  <option value="STAIRCASE">Staircase (STB/STF)</option>
                  <option value="RAMP">Ramp</option>
                  <option value="BAGGAGE_CHUTE">Chute / Waste</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Flux' : 'Flow'}</label>
                <select
                  value={verticalDraft.flowDirectionLabel}
                  onChange={(e) =>
                    onChangeVerticalDraft({
                      ...verticalDraft,
                      flowDirectionLabel: e.target.value as 'Up' | 'Down' | 'Up/Down',
                    })
                  }
                  className="studio-input w-full px-2 py-1 text-[11px]"
                >
                  <option value="Up/Down">Up / Down</option>
                  <option value="Up">Up</option>
                  <option value="Down">Down</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">Code (ex: ESC-A01, PL-A02, STB-B04)</label>
              <input
                value={verticalDraft.code}
                onChange={(e) => onChangeVerticalDraft({ ...verticalDraft, code: e.target.value })}
                className="studio-input w-full px-2 py-1 font-mono text-[11px] mb-1"
              />
              <div className="flex flex-wrap gap-1">
                {CODE_PREFIXES.map((px) => (
                  <button
                    key={px}
                    type="button"
                    onClick={() => onChangeVerticalDraft({ ...verticalDraft, code: `${px}01` })}
                    className="px-1.5 py-0.5 rounded border studio-border text-[9.5px] font-mono studio-ink-2 hover:bg-slate-500/10 cursor-pointer"
                  >
                    {px}
                  </button>
                ))}
              </div>
            </div>

            {otherLevels.length > 0 && (
              <div>
                <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Connecté vers niveau' : 'Connected level'}</label>
                <select
                  value={verticalDraft.targetLevelId}
                  onChange={(e) => onChangeVerticalDraft({ ...verticalDraft, targetLevelId: e.target.value })}
                  className="studio-input w-full px-2 py-1 text-[11px] font-mono"
                >
                  <option value="">{lang === 'fr' ? '— Aucun lien —' : '— None —'}</option>
                  {otherLevels.map((l) => (
                    <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Fonction' : 'Function'}</label>
              <input
                value={verticalDraft.functionDesc}
                onChange={(e) => onChangeVerticalDraft({ ...verticalDraft, functionDesc: e.target.value })}
                className="studio-input w-full px-2 py-1 text-[11px]"
                placeholder="For arriving international passengers"
              />
            </div>

            <div className="text-[10.5px] studio-ink-muted bg-emerald-500/8 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
              {lang === 'fr'
                ? 'Cliquez sur le plan pour poser le marqueur vertical (avec accrochage CAO).'
                : 'Click the plan to drop the vertical element marker.'}
            </div>
          </div>
        )}

        {/* === ANIMATED FLOW LINE CONFIG === */}
        {isFlow && (
          <div className="space-y-2.5">
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-0.5">
                {lang === 'fr' ? 'Catégorie de flux terminal' : 'Terminal Flow Category'}
              </label>
              <select
                value={flowDraft.category}
                onChange={(e) => {
                  const cat = e.target.value as TerminalFlowCategory;
                  const preset = TERMINAL_FLOW_PRESETS.find((p) => p.category === cat);
                  if (!preset) return;
                  onChangeFlowDraft({
                    ...flowDraft,
                    category: cat,
                    name: lang === 'fr' ? preset.labelFr : preset.labelEn,
                    code: preset.shortLabel.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8),
                    colorHex: preset.colorHex,
                    lineStyle: preset.defaultStyle,
                    routing: preset.defaultRouting,
                    endHead: preset.defaultEndHead,
                    width: preset.defaultWidth,
                    animationSpeed: preset.defaultSpeed,
                    glow: preset.defaultGlow,
                  });
                }}
                className="studio-input w-full px-2 py-1 text-[11px]"
              >
                {TERMINAL_FLOW_PRESETS.map((p) => (
                  <option key={p.category} value={p.category}>
                    {lang === 'fr' ? p.labelFr : p.labelEn}
                  </option>
                ))}
              </select>
            </div>

            {/* Visual 8-Style Picker */}
            <div>
              <label className="text-[10px] font-semibold studio-ink-muted block mb-1">
                {lang === 'fr' ? 'Style de ligne animée (8 styles)' : 'Animated Line Style (8 styles)'}
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {LINE_STYLE_OPTIONS.map((opt) => {
                  const active = flowDraft.lineStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeFlowDraft({ ...flowDraft, lineStyle: opt.id })}
                      className={`px-2 py-1.5 rounded-lg border flex flex-col gap-1 cursor-pointer transition-all ${
                        active
                          ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/50'
                          : 'studio-border hover:bg-slate-500/5'
                      }`}
                    >
                      <LineStylePreview styleId={opt.id} color={flowDraft.colorHex} />
                      <span className="text-[9.5px] font-medium studio-ink truncate">
                        {lang === 'fr' ? opt.labelFr : opt.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Routing + Heads */}
            <div className="grid grid-cols-3 gap-1.5">
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Tracé' : 'Routing'}</label>
                <select
                  value={flowDraft.routing}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, routing: e.target.value as FlowRoutingMode })}
                  className="studio-input w-full px-1 py-1 text-[10.5px]"
                >
                  <option value="orthogonal">Ortho</option>
                  <option value="rounded">{lang === 'fr' ? 'Arrondi' : 'Rounded'}</option>
                  <option value="bezier">{lang === 'fr' ? 'Courbe' : 'Bezier'}</option>
                  <option value="straight">{lang === 'fr' ? 'Direct' : 'Straight'}</option>
                </select>
              </div>
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Début' : 'Start'}</label>
                <select
                  value={flowDraft.startHead}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, startHead: e.target.value as FlowArrowHead })}
                  className="studio-input w-full px-1 py-1 text-[10.5px]"
                >
                  <option value="dot">● Dot</option>
                  <option value="none">— None</option>
                  <option value="bar">| Bar</option>
                  <option value="arrow">→ Arrow</option>
                  <option value="triangle">▸ Tri</option>
                </select>
              </div>
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Fin' : 'End'}</label>
                <select
                  value={flowDraft.endHead}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, endHead: e.target.value as FlowArrowHead })}
                  className="studio-input w-full px-1 py-1 text-[10.5px]"
                >
                  <option value="arrow">→ Arrow</option>
                  <option value="triangle">▸ Tri</option>
                  <option value="dot">● Dot</option>
                  <option value="bar">| Bar</option>
                  <option value="none">— None</option>
                </select>
              </div>
            </div>

            {/* Color, Width, Opacity */}
            <div className="grid grid-cols-[auto_1fr_1fr] gap-2 items-end">
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">{lang === 'fr' ? 'Coul.' : 'Col.'}</label>
                <input
                  type="color"
                  value={flowDraft.colorHex}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, colorHex: e.target.value })}
                  className="w-8 h-7 rounded border studio-border cursor-pointer bg-transparent p-0"
                />
              </div>
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">
                  {lang === 'fr' ? 'Épaisseur' : 'Width'} {flowDraft.width.toFixed(1)}
                </label>
                <input
                  type="range"
                  min={0.6}
                  max={3.0}
                  step={0.1}
                  value={flowDraft.width}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, width: Number(e.target.value) })}
                  className="w-full accent-sky-600"
                />
              </div>
              <div>
                <label className="text-[9.5px] font-semibold studio-ink-muted block mb-0.5">
                  {lang === 'fr' ? 'Opacité' : 'Opacity'} {Math.round(flowDraft.opacity * 100)}%
                </label>
                <input
                  type="range"
                  min={0.25}
                  max={1}
                  step={0.05}
                  value={flowDraft.opacity}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, opacity: Number(e.target.value) })}
                  className="w-full accent-sky-600"
                />
              </div>
            </div>

            {/* Animation Controls */}
            <div className="grid grid-cols-2 gap-1.5 items-center">
              <label className="inline-flex items-center gap-1.5 text-[10.5px] studio-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={flowDraft.animated}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, animated: e.target.checked })}
                  className="accent-sky-600"
                />
                <Sparkles className="w-3 h-3 text-amber-500" />
                {lang === 'fr' ? 'Animée' : 'Animated'}
              </label>
              <select
                value={flowDraft.animationDir}
                onChange={(e) => onChangeFlowDraft({ ...flowDraft, animationDir: e.target.value as FlowAnimationDir })}
                className="studio-input px-1.5 py-1 text-[10.5px]"
              >
                <option value="forward">{lang === 'fr' ? 'Sens avant →' : 'Forward →'}</option>
                <option value="reverse">{lang === 'fr' ? 'Sens inverse ←' : 'Reverse ←'}</option>
                <option value="bidirectional">{lang === 'fr' ? 'Double sens ↔' : 'Bi-dir ↔'}</option>
                <option value="none">{lang === 'fr' ? 'Statique' : 'Static'}</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <label className="inline-flex items-center gap-1.5 studio-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={flowDraft.glow}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, glow: e.target.checked })}
                  className="accent-sky-600"
                />
                Glow
              </label>
              <label className="inline-flex items-center gap-1.5 studio-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={flowDraft.showStepNumbers}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, showStepNumbers: e.target.checked })}
                  className="accent-sky-600"
                />
                ① ② ③
              </label>
              <div className="flex items-center gap-1 studio-ink-muted font-mono">
                <MoveHorizontal className="w-3 h-3" />
                <input
                  type="range"
                  min={0.4}
                  max={2.4}
                  step={0.1}
                  value={flowDraft.animationSpeed}
                  onChange={(e) => onChangeFlowDraft({ ...flowDraft, animationSpeed: Number(e.target.value) })}
                  className="w-14 accent-sky-600"
                  title={lang === 'fr' ? 'Vitesse' : 'Speed'}
                />
                <span>{flowDraft.animationSpeed.toFixed(1)}×</span>
              </div>
            </div>

            {/* Callout Tags */}
            <div className="grid grid-cols-2 gap-1.5">
              <input
                value={flowDraft.calloutFrom}
                onChange={(e) => onChangeFlowDraft({ ...flowDraft, calloutFrom: e.target.value })}
                placeholder={lang === 'fr' ? 'Tag début (ex: From L2)' : 'Start tag'}
                className="studio-input px-2 py-1 text-[10.5px]"
              />
              <input
                value={flowDraft.calloutTo}
                onChange={(e) => onChangeFlowDraft({ ...flowDraft, calloutTo: e.target.value })}
                placeholder={lang === 'fr' ? 'Tag fin (ex: Remote gates)' : 'End tag'}
                className="studio-input px-2 py-1 text-[10.5px]"
              />
            </div>

            <div className="text-[10px] studio-ink-muted bg-sky-500/8 border border-sky-500/20 rounded-lg px-2 py-1">
              {lang === 'fr'
                ? `${draftPointCount} point(s) posé(s) · Cliquez sur le plan · Entrée pour valider.`
                : `${draftPointCount} point(s) placed · Click plan · Enter to finish.`}
            </div>
          </div>
        )}
      </div>

      {/* Action Footer */}
      {(tool === 'draw-zone-poly' || tool === 'draw-flow-line') && (
        <div className="px-3 py-2 border-t studio-border studio-surface-alt flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={!canFinish}
            onClick={onFinishDraft}
            className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 text-white text-[11px] font-semibold hover:bg-sky-700 disabled:opacity-35 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {lang === 'fr' ? 'Terminer' : 'Finish'}
          </button>
          <button
            type="button"
            disabled={draftPointCount === 0}
            onClick={onUndoDraftPoint}
            title={lang === 'fr' ? 'Annuler dernier point (Retour)' : 'Undo point'}
            className="p-1.5 rounded-lg border studio-border studio-ink-2 hover:bg-slate-500/10 disabled:opacity-35 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCancelDraft}
            className="px-2 py-1.5 rounded-lg border studio-border studio-ink-2 hover:bg-slate-500/10 text-[11px] cursor-pointer"
          >
            <Square className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}
