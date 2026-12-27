import React, { useState } from 'react';
import { Magnet, Palette, Plus, RotateCcw, Settings2, ShieldCheck } from 'lucide-react';
import type { AirportProject, AppLanguage, Category, FlowColorPalette, Lot } from '../../schema/types';
import {
  SNAP_PRESETS,
  matchSnapPreset,
  type SnapSettings,
} from '../../engines/cadDrawingEngine';

interface SettingsViewProps {
  project: AirportProject;
  onUpdateFlowColors: (colors: Partial<FlowColorPalette>) => void;
  onAddCategory: (cat: Category) => void;
  onAddLot: (lot: Lot) => void;
  onToggleSeparationRule: (id: string) => void;
  snap: SnapSettings;
  onChangeSnap: (next: SnapSettings) => void;
  onResetDemo: () => void;
  lang: AppLanguage;
}

export function SettingsView({
  project, onUpdateFlowColors, onAddCategory, onAddLot, onToggleSeparationRule, snap, onChangeSnap, onResetDemo, lang,
}: SettingsViewProps) {
  const [catCode, setCatCode] = useState('');
  const [catName, setCatName] = useState('');
  const [catColor, setCatColor] = useState('#0EA5E9');
  const [lotCode, setLotCode] = useState('');
  const [lotName, setLotName] = useState('');
  const [lotColor, setLotColor] = useState('#8B5CF6');

  const flowEntries: Array<{ key: keyof FlowColorPalette; fr: string; en: string }> = [
    { key: 'departure', fr: 'Passagers Départ', en: 'Departures' },
    { key: 'arrival', fr: 'Passagers Arrivée', en: 'Arrivals' },
    { key: 'transfer', fr: 'Correspondances', en: 'Transfers' },
    { key: 'public', fr: 'Circulation Publique', en: 'Public' },
    { key: 'baggage', fr: 'Bagages BHS', en: 'BHS Baggage' },
    { key: 'vehicle', fr: 'Véhicules', en: 'Vehicles' },
    { key: 'staff', fr: 'Personnel', en: 'Staff' },
    { key: 'prm', fr: 'PMR / Accessibilité', en: 'PRM' },
  ];

  // Modes d'accrochage configurables (glyphes identiques au repère sur le plan).
  const snapModes: Array<{
    key: 'snapToVertices' | 'snapToMidpoints' | 'snapToIntersections' | 'snapToNearest' | 'snapToNodes';
    fr: string; en: string; descFr: string; descEn: string; glyph: React.ReactNode;
  }> = [
    {
      key: 'snapToVertices', fr: 'Extrémités', en: 'Endpoints',
      descFr: 'Sommets des zones, géométries DWG et points de flux',
      descEn: 'Zone and DWG vertices, flow line points',
      glyph: (
        <svg viewBox="-10 -10 20 20" className="w-5 h-5 shrink-0" aria-hidden>
          <rect x={-6} y={-6} width={12} height={12} fill="none" stroke="#06B6D4" strokeWidth={2} />
        </svg>
      ),
    },
    {
      key: 'snapToMidpoints', fr: 'Milieux de côtés', en: 'Edge midpoints',
      descFr: 'Milieux des côtés de zones, dessins DWG et flux',
      descEn: 'Midpoints of zone, DWG and flow edges',
      glyph: (
        <svg viewBox="-10 -10 20 20" className="w-5 h-5 shrink-0" aria-hidden>
          <polygon points="0,-7 7,5 -7,5" fill="none" stroke="#F59E0B" strokeWidth={2} />
        </svg>
      ),
    },
    {
      key: 'snapToIntersections', fr: 'Intersections', en: 'Intersections',
      descFr: 'Croisements des traits du dessin (arête × arête)',
      descEn: 'Crossings of drawing edges (edge × edge)',
      glyph: (
        <svg viewBox="-10 -10 20 20" className="w-5 h-5 shrink-0" aria-hidden>
          <g stroke="#A78BFA" strokeWidth={2}>
            <line x1={-6} y1={-6} x2={6} y2={6} />
            <line x1={-6} y1={6} x2={6} y2={-6} />
          </g>
        </svg>
      ),
    },
    {
      key: 'snapToNearest', fr: 'Sur un trait', en: 'On edge (nearest)',
      descFr: 'Point le plus proche sur un côté ou une ligne',
      descEn: 'Closest point on any edge or line',
      glyph: (
        <svg viewBox="-10 -10 20 20" className="w-5 h-5 shrink-0" aria-hidden>
          <g stroke="#38BDF8" strokeWidth={2}>
            <line x1={-4.5} y1={-4.5} x2={4.5} y2={4.5} />
            <line x1={-4.5} y1={4.5} x2={4.5} y2={-4.5} />
          </g>
        </svg>
      ),
    },
    {
      key: 'snapToNodes', fr: 'Nœuds', en: 'Nodes',
      descFr: 'Nœuds de circulation du niveau actif',
      descEn: 'Circulation nodes of the active level',
      glyph: (
        <svg viewBox="-10 -10 20 20" className="w-5 h-5 shrink-0" aria-hidden>
          <circle r={6.5} fill="none" stroke="#10B981" strokeWidth={2} />
        </svg>
      ),
    },
  ];

  const activePresetId = matchSnapPreset(snap);

  return (
    <div className="flex-1 overflow-y-auto p-6 studio-canvas-bg">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-display text-xl font-bold studio-ink flex items-center gap-2">
              <Settings2 className="w-5 h-5 text-sky-500" />
              {lang === 'fr' ? 'Paramètres, Bibliothèques & Règles Métier' : 'Settings, Libraries & Standards'}
            </h1>
            <p className="text-xs studio-ink-muted mt-1">
              {lang === 'fr' ? 'Accrochage CAD, couleurs personnalisables, catégories fonctionnelles, lots travaux et règles de séparation.' : 'CAD snapping, customizable flow palette, functional categories, work lots, and separation rules.'}
            </p>
          </div>
          <button type="button" onClick={onResetDemo} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/40 text-amber-700 dark:text-amber-300 bg-amber-500/10 text-xs font-medium hover:bg-amber-500/20 cursor-pointer">
            <RotateCcw className="w-3.5 h-3.5" />
            {lang === 'fr' ? 'Réinitialiser le terminal DÉMO' : 'Reset DEMO terminal'}
          </button>
        </div>

        {/* CAD Snapping Configuration */}
        <div className="rounded-2xl border studio-border studio-surface p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2">
              <Magnet className={`w-4 h-4 ${snap.enabled ? 'text-sky-500' : 'studio-ink-muted'}`} />
              {lang === 'fr' ? 'Accrochage CAD (snap)' : 'CAD Snapping'}
            </h2>
            <button
              type="button"
              onClick={() => onChangeSnap({ ...snap, enabled: !snap.enabled })}
              title={lang === 'fr' ? 'Interrupteur maître (touche S, case barre supérieure)' : 'Master switch (S key, top-bar checkbox)'}
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-bold cursor-pointer border transition-colors ${
                snap.enabled
                  ? 'bg-sky-600 text-white border-sky-600 hover:bg-sky-700'
                  : 'studio-border studio-ink-muted hover:bg-slate-500/10'
              }`}
            >
              SNAP {snap.enabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <p className="text-[11px] studio-ink-muted leading-snug">
            {lang === 'fr'
              ? 'S’applique au tracé (rectangle, polygone, flux, mesures, nœuds) comme à l’édition des poignées au double-clic. Pendant l’édition de sommets, la zone/ligne en cours est exclue des cibles (pas d’auto-attraction). Réglage mémorisé automatiquement.'
              : 'Applies to drawing tools (rectangle, polygon, flows, measures, nodes) and to double-click handle editing. While editing vertices, the edited zone/line is excluded from targets (no self-attraction). Saved automatically.'}
          </p>

          {/* Presets */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-bold uppercase tracking-wider studio-ink-muted mr-1">
              {lang === 'fr' ? 'Profil' : 'Profile'}
            </span>
            {SNAP_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChangeSnap({ ...preset.settings })}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer border transition-colors ${
                  activePresetId === preset.id
                    ? 'bg-sky-600 text-white border-sky-600'
                    : 'studio-border studio-ink-2 hover:bg-slate-500/10'
                }`}
              >
                {lang === 'fr' ? preset.labelFr : preset.labelEn}
              </button>
            ))}
            {activePresetId === 'custom' && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold border border-dashed studio-border studio-ink-muted">
                {lang === 'fr' ? 'Personnalisé' : 'Custom'}
              </span>
            )}
          </div>

          <div className={`space-y-3 transition-opacity ${snap.enabled ? '' : 'opacity-45 pointer-events-none'}`}>
            {/* Snap modes */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {snapModes.map((mode) => (
                <label key={mode.key} className="p-2.5 rounded-xl border studio-border studio-surface-alt flex items-start gap-2.5 cursor-pointer">
                  {mode.glyph}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11.5px] font-semibold studio-ink">{lang === 'fr' ? mode.fr : mode.en}</div>
                    <div className="text-[10.5px] studio-ink-muted leading-snug">{lang === 'fr' ? mode.descFr : mode.descEn}</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={snap[mode.key]}
                    onChange={(e) => onChangeSnap({ ...snap, [mode.key]: e.target.checked })}
                    className="accent-sky-600 mt-1 shrink-0"
                  />
                </label>
              ))}
            </div>

            {/* Grid / Ortho / Aperture */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div className="p-2.5 rounded-xl border studio-border studio-surface-alt flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 cursor-pointer min-w-0">
                  <input
                    type="checkbox"
                    checked={snap.snapToGrid}
                    onChange={(e) => onChangeSnap({ ...snap, snapToGrid: e.target.checked })}
                    className="accent-sky-600 shrink-0"
                  />
                  <span className="text-[11.5px] font-semibold studio-ink truncate">
                    {lang === 'fr' ? 'Grille' : 'Grid'}
                  </span>
                </label>
                <select
                  value={snap.gridStep}
                  disabled={!snap.snapToGrid}
                  onChange={(e) => onChangeSnap({ ...snap, gridStep: Number(e.target.value), snapToGrid: true })}
                  className="studio-input px-1.5 py-0.5 font-mono text-[11px] shrink-0 disabled:opacity-40"
                  title={lang === 'fr' ? 'Pas de grille' : 'Grid step'}
                >
                  <option value={0.5}>0,5 m</option>
                  <option value={1}>1 m</option>
                  <option value={2}>2 m</option>
                  <option value={5}>5 m</option>
                </select>
              </div>

              <label className="p-2.5 rounded-xl border studio-border studio-surface-alt flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={snap.ortho}
                  onChange={(e) => onChangeSnap({ ...snap, ortho: e.target.checked })}
                  className="accent-sky-600 shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-[11.5px] font-semibold studio-ink">ORTHO</span>
                  <span className="block text-[10.5px] studio-ink-muted leading-snug">
                    {lang === 'fr' ? 'Verrouille H/V (touche O)' : 'Locks H/V (O key)'}
                  </span>
                </span>
              </label>

              <div className="p-2.5 rounded-xl border studio-border studio-surface-alt flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold studio-ink truncate">
                  {lang === 'fr' ? 'Ouverture' : 'Aperture'}
                </span>
                <select
                  value={snap.aperturePx}
                  onChange={(e) => onChangeSnap({ ...snap, aperturePx: Number(e.target.value) })}
                  className="studio-input px-1.5 py-0.5 font-mono text-[11px] shrink-0"
                  title={lang === 'fr' ? 'Zone de capture à l’écran, en pixels (constante à tout zoom)' : 'Capture zone on screen, in pixels (constant at any zoom)'}
                >
                  {[6, 8, 12, 16, 20].map((px) => (
                    <option key={px} value={px}>{px} px</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Flow Color Palette */}
        <div className="rounded-2xl border studio-border studio-surface p-5 space-y-3">
          <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2"><Palette className="w-4 h-4 text-sky-500" /> {lang === 'fr' ? 'Palette de couleurs des flux' : 'Flow Color Palette'}</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {flowEntries.map((fe) => (
              <label key={fe.key} className="p-2.5 rounded-xl border studio-border studio-surface-alt flex items-center gap-2.5 cursor-pointer">
                <input
                  type="color"
                  value={project.graphicStyle.flowColors[fe.key]}
                  onChange={(e) => onUpdateFlowColors({ [fe.key]: e.target.value })}
                  className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium studio-ink truncate">{lang === 'fr' ? fe.fr : fe.en}</div>
                  <div className="text-[10px] font-mono studio-ink-muted">{project.graphicStyle.flowColors[fe.key]}</div>
                </div>
              </label>
            ))}
          </div>
        </div>

        {/* Separation Rules */}
        <div className="rounded-2xl border studio-border studio-surface p-5 space-y-3">
          <h2 className="font-display text-sm font-bold studio-ink flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-500" /> {lang === 'fr' ? 'Règles de séparation des flux' : 'Flow Separation Rules'}</h2>
          {project.separationRules.map((r) => (
            <label key={r.id} className="p-3 rounded-xl border studio-border studio-surface-alt flex items-start justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold studio-ink">{r.name}</div>
                <div className="text-[11px] studio-ink-muted mt-0.5">{r.description}</div>
              </div>
              <input type="checkbox" checked={r.enabled} onChange={() => onToggleSeparationRule(r.id)} className="accent-sky-600 mt-1" />
            </label>
          ))}
        </div>

        {/* Custom Category + Lot Creators */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-2xl border studio-border studio-surface p-5 space-y-3">
            <h2 className="font-display text-sm font-bold studio-ink">{lang === 'fr' ? 'Créer une catégorie fonctionnelle' : 'Add Custom Category'}</h2>
            <div className="flex gap-2">
              <input type="color" value={catColor} onChange={(e) => setCatColor(e.target.value)} className="w-9 h-8 rounded cursor-pointer border-0 bg-transparent" />
              <input value={catCode} onChange={(e) => setCatCode(e.target.value)} placeholder="Code" className="studio-input w-20 px-2 font-mono" />
              <input value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Nom catégorie" className="studio-input flex-1 px-2.5" />
            </div>
            <button
              type="button"
              onClick={() => {
                if (!catCode.trim() || !catName.trim()) return;
                onAddCategory({ id: `cat-custom-${Date.now().toString(36)}`, code: catCode.trim().toUpperCase(), name: catName.trim(), domain: 'CUSTOM', colorHex: catColor, defaultAccessLevel: 'PUBLIC', isCustom: true });
                setCatCode(''); setCatName('');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {lang === 'fr' ? 'Ajouter catégorie' : 'Add category'}
            </button>
          </div>

          <div className="rounded-2xl border studio-border studio-surface p-5 space-y-3">
            <h2 className="font-display text-sm font-bold studio-ink">{lang === 'fr' ? 'Créer un lot travaux' : 'Add Work Lot'}</h2>
            <div className="flex gap-2">
              <input type="color" value={lotColor} onChange={(e) => setLotColor(e.target.value)} className="w-9 h-8 rounded cursor-pointer border-0 bg-transparent" />
              <input value={lotCode} onChange={(e) => setLotCode(e.target.value)} placeholder="LOT-07" className="studio-input w-24 px-2 font-mono" />
              <input value={lotName} onChange={(e) => setLotName(e.target.value)} placeholder="Nom du lot" className="studio-input flex-1 px-2.5" />
            </div>
            <button
              type="button"
              onClick={() => {
                if (!lotCode.trim() || !lotName.trim()) return;
                onAddLot({ id: `lot-${Date.now().toString(36)}`, code: lotCode.trim().toUpperCase(), name: lotName.trim(), colorHex: lotColor, order: project.lots.length + 1, visible: true });
                setLotCode(''); setLotName('');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 text-white text-xs font-semibold hover:bg-sky-700 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {lang === 'fr' ? 'Ajouter lot' : 'Add lot'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
