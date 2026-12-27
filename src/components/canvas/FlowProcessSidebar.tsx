import React, { useState } from 'react';
import {
  ArrowDown, CheckCircle2, Diamond, GitCommitHorizontal, MapPin, Plus, X,
} from 'lucide-react';
import {
  FLOW_PROCESS_TEMPLATES,
  type FlowProcessTemplate,
} from '../../engines/cadDrawingEngine';
import type { AppLanguage } from '../../schema/types';

interface FlowProcessSidebarProps {
  onClose: () => void;
  onDeployTemplate: (tpl: FlowProcessTemplate) => void;
  lang: AppLanguage;
}

/**
 * Modern interactive Passenger / Transfer / Goods / Waste / Crew Process Mapping Flowchart
 * inspired directly by the reference BIA Terminal Flow Mapping diagrams.
 */
export function FlowProcessSidebar({ onClose, onDeployTemplate, lang }: FlowProcessSidebarProps) {
  const [selectedId, setSelectedId] = useState<string>(FLOW_PROCESS_TEMPLATES[0].id);
  const tpl = FLOW_PROCESS_TEMPLATES.find((t) => t.id === selectedId) ?? FLOW_PROCESS_TEMPLATES[0];

  return (
    <div className="kjl-drawer-in absolute top-14 left-3 bottom-12 w-[276px] rounded-xl border studio-border studio-glass shadow-2xl flex flex-col overflow-hidden z-20">
      <div className="px-3.5 py-2.5 border-b studio-border flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="font-display text-xs font-bold studio-ink flex items-center gap-1.5">
            <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            {lang === 'fr' ? 'Processus de Flux' : 'Process Mapping'}
          </div>
          <div className="text-[10px] studio-ink-muted truncate">
            {lang === 'fr' ? 'Passenger · Transfer · Goods · Waste · Crew' : 'Passenger · Transfer · Goods · Waste · Crew'}
          </div>
        </div>
        <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Template Picker */}
      <div className="p-2.5 border-b studio-border space-y-1.5">
        <select
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          className="studio-input w-full px-2 py-1.5 text-[11px] font-medium"
        >
          {FLOW_PROCESS_TEMPLATES.map((t) => (
            <option key={t.id} value={t.id}>
              {lang === 'fr' ? t.titleFr : t.titleEn}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-2 text-[10px] studio-ink-muted">
          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: tpl.colorHex }} />
          <span className="truncate">{lang === 'fr' ? tpl.subtitleFr : tpl.subtitleEn}</span>
        </div>
      </div>

      {/* Vertical Numbered Flowchart */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-0">
        {tpl.steps.map((step, idx) => (
          <div key={step.stepNumber} className="flex flex-col items-center">
            <div
              className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg border transition-colors ${
                step.shape === 'transition'
                  ? 'bg-amber-400/18 border-amber-500/40'
                  : step.shape === 'decision'
                    ? 'bg-sky-500/12 border-sky-500/35'
                    : step.shape === 'endpoint'
                      ? 'studio-surface-2 studio-border-strong'
                      : 'studio-surface studio-border'
              }`}
            >
              <span
                className="w-5 h-5 rounded-full text-white text-[10px] font-mono font-bold flex items-center justify-center shrink-0 tabular-nums"
                style={{ backgroundColor: tpl.colorHex }}
              >
                {step.stepNumber}
              </span>
              <span className="text-[11px] font-medium studio-ink leading-tight flex-1 min-w-0">
                {step.label}
              </span>
              {step.shape === 'decision' && <Diamond className="w-3 h-3 text-sky-500 shrink-0" />}
              {step.shape === 'transition' && <MapPin className="w-3 h-3 text-amber-500 shrink-0" />}
              {step.shape === 'endpoint' && <CheckCircle2 className="w-3 h-3 opacity-60 shrink-0" />}
            </div>
            {idx < tpl.steps.length - 1 && (
              <div className="flex flex-col items-center py-0.5 text-slate-400 dark:text-slate-500">
                <div className="w-px h-2.5 border-l border-dashed border-current" />
                <ArrowDown className="w-2.5 h-2.5 -mt-0.5" />
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Deploy straight onto active canvas */}
      <div className="p-3 border-t studio-border space-y-1.5">
        <button
          type="button"
          onClick={() => onDeployTemplate(tpl)}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-white text-xs font-semibold hover:opacity-90 cursor-pointer shadow-sm"
          style={{ backgroundColor: tpl.colorHex }}
        >
          <Plus className="w-3.5 h-3.5" />
          {lang === 'fr' ? 'Implanter sur le plan actif' : 'Deploy onto active plan'}
        </button>
        <p className="text-[9.5px] studio-ink-muted text-center">
          {lang === 'fr'
            ? 'Crée une ligne animée numérotée ①…⑩ modifiable librement.'
            : 'Creates an editable animated numbered flow line ①…⑩.'}
        </p>
      </div>
    </div>
  );
}
