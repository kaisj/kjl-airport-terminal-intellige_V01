import React from 'react';
import { Accessibility, Activity, Briefcase, Car, Clock, FastForward, Pause, Play, RotateCcw, Users, X } from 'lucide-react';
import type { AppLanguage } from '../../schema/types';
import { evaluateHourlyPulse } from '../../engines/pulseTimelineEngine';

interface FlowSpeedPanelProps {
  lang: AppLanguage;
  isPlaying: boolean;
  onTogglePlay: () => void;
  globalSpeed: number;
  onChangeGlobalSpeed: (s: number) => void;
  paxSpeed: number;
  onChangePaxSpeed: (s: number) => void;
  baggageSpeed: number;
  onChangeBaggageSpeed: (s: number) => void;
  vehicleSpeed: number;
  onChangeVehicleSpeed: (s: number) => void;
  pmrSpeed: number;
  onChangePmrSpeed: (s: number) => void;
  pulseEnabled?: boolean;
  onTogglePulse?: (enabled: boolean) => void;
  pulseHour?: number;
  onChangePulseHour?: (hour: number) => void;
  onResetAll: () => void;
  onClose: () => void;
}

const PRESETS = [
  { value: 0.5, fr: '0.5×', en: '0.5×' },
  { value: 1, fr: '1×', en: '1×' },
  { value: 2, fr: '2×', en: '2×' },
  { value: 3, fr: '3×', en: '3×' },
];

export function FlowSpeedPanel({
  lang,
  isPlaying,
  onTogglePlay,
  globalSpeed,
  onChangeGlobalSpeed,
  paxSpeed,
  onChangePaxSpeed,
  baggageSpeed,
  onChangeBaggageSpeed,
  vehicleSpeed,
  onChangeVehicleSpeed,
  pmrSpeed,
  onChangePmrSpeed,
  pulseEnabled = false,
  onTogglePulse,
  pulseHour = 8.5,
  onChangePulseHour,
  onResetAll,
  onClose,
}: FlowSpeedPanelProps) {
  const fr = lang === 'fr';
  const paxEff = globalSpeed * paxSpeed;
  const bagEff = globalSpeed * baggageSpeed;
  const vehEff = globalSpeed * vehicleSpeed;
  const pmrEff = globalSpeed * pmrSpeed;
  const pulse = onChangePulseHour ? evaluateHourlyPulse(pulseHour) : null;
  const modified =
    globalSpeed !== 1 ||
    paxSpeed !== 1 ||
    baggageSpeed !== 1 ||
    vehicleSpeed !== 1 ||
    pmrSpeed !== 1 ||
    pulseEnabled;

  return (
    <div
      className="absolute bottom-24 left-1/2 -translate-x-1/2 w-[356px] max-w-[92vw] rounded-2xl border studio-border studio-glass shadow-2xl p-3.5 z-20 space-y-2.5"
      role="region"
      aria-label={fr ? 'Contrôle des vitesses de flux' : 'Flow speed controls'}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onTogglePlay}
            title={isPlaying ? (fr ? 'Pause' : 'Pause') : (fr ? 'Lecture' : 'Play')}
            className="w-6 h-6 rounded-full bg-sky-600 text-white flex items-center justify-center hover:bg-sky-700 cursor-pointer shrink-0"
          >
            {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
          </button>
          <span className="text-xs font-semibold studio-ink truncate">
            {fr ? 'Vitesses des flux (temps réel)' : 'Flow speeds (real-time)'}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onResetAll}
            disabled={!modified}
            title={fr ? 'Réinitialiser à 1×' : 'Reset to 1×'}
            className="p-1 rounded-lg studio-ink-muted hover:text-sky-600 hover:bg-slate-500/10 disabled:opacity-35 cursor-pointer disabled:cursor-default"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title={fr ? 'Fermer' : 'Close'}
            className="p-1 rounded-lg studio-ink-muted hover:text-slate-900 dark:hover:text-white hover:bg-slate-500/10 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Passagers */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium studio-ink">
            <Users className="w-3.5 h-3.5 text-sky-500" />
            {fr ? 'Flux passagers' : 'Passenger flow'}
          </span>
          <span className="font-mono tabular-nums text-[10.5px] studio-ink-2">
            <span className="font-semibold text-sky-600 dark:text-sky-400">{paxSpeed.toFixed(1)}×</span>
            {globalSpeed !== 1 && (
              <span className="studio-ink-muted ml-1">(eff. {paxEff.toFixed(1)}×)</span>
            )}
          </span>
        </div>
        <input
          type="range"
          min={0.1}
          max={4}
          step={0.1}
          value={paxSpeed}
          onChange={(e) => onChangePaxSpeed(Number(e.target.value))}
          aria-label={fr ? 'Vitesse des flux passagers' : 'Passenger flow speed'}
          className="w-full accent-sky-500 cursor-pointer"
        />
      </div>

      {/* Bagages (BHS) */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium studio-ink">
            <Briefcase className="w-3.5 h-3.5 text-cyan-500" />
            {fr ? 'Flux bagages (BHS)' : 'Baggage flow (BHS)'}
          </span>
          <span className="font-mono tabular-nums text-[10.5px] studio-ink-2">
            <span className="font-semibold text-cyan-600 dark:text-cyan-400">{baggageSpeed.toFixed(1)}×</span>
            {globalSpeed !== 1 && (
              <span className="studio-ink-muted ml-1">(eff. {bagEff.toFixed(1)}×)</span>
            )}
          </span>
        </div>
        <input
          type="range"
          min={0.1}
          max={4}
          step={0.1}
          value={baggageSpeed}
          onChange={(e) => onChangeBaggageSpeed(Number(e.target.value))}
          aria-label={fr ? 'Vitesse des flux bagages BHS' : 'BHS baggage flow speed'}
          className="w-full accent-cyan-500 cursor-pointer"
        />
      </div>

      {/* Véhicules */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium studio-ink">
            <Car className="w-3.5 h-3.5 text-amber-500" />
            {fr ? 'Flux véhicules' : 'Vehicle flow'}
          </span>
          <span className="font-mono tabular-nums text-[10.5px] studio-ink-2">
            <span className="font-semibold text-amber-600 dark:text-amber-400">{vehicleSpeed.toFixed(1)}×</span>
            {globalSpeed !== 1 && (
              <span className="studio-ink-muted ml-1">(eff. {vehEff.toFixed(1)}×)</span>
            )}
          </span>
        </div>
        <input
          type="range"
          min={0.1}
          max={4}
          step={0.1}
          value={vehicleSpeed}
          onChange={(e) => onChangeVehicleSpeed(Number(e.target.value))}
          aria-label={fr ? 'Vitesse des flux véhicules' : 'Vehicle flow speed'}
          className="w-full accent-amber-500 cursor-pointer"
        />
      </div>

      {/* PMR */}
      <div className="space-y-0.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium studio-ink">
            <Accessibility className="w-3.5 h-3.5 text-violet-500" />
            {fr ? 'Flux PMR' : 'PMR flow'}
          </span>
          <span className="font-mono tabular-nums text-[10.5px] studio-ink-2">
            <span className="font-semibold text-violet-600 dark:text-violet-400">{pmrSpeed.toFixed(1)}×</span>
            {globalSpeed !== 1 && (
              <span className="studio-ink-muted ml-1">(eff. {pmrEff.toFixed(1)}×)</span>
            )}
          </span>
        </div>
        <input
          type="range"
          min={0.1}
          max={4}
          step={0.1}
          value={pmrSpeed}
          onChange={(e) => onChangePmrSpeed(Number(e.target.value))}
          aria-label={fr ? 'Vitesse des flux PMR' : 'PMR flow speed'}
          className="w-full accent-violet-500 cursor-pointer"
        />
      </div>

      {/* Multiplicateur global */}
      <div className="space-y-0.5 pt-2 border-t studio-border">
        <div className="flex items-center justify-between text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium studio-ink-2">
            <FastForward className="w-3.5 h-3.5 text-indigo-500" />
            {fr ? 'Multiplicateur global' : 'Global multiplier'}
          </span>
          <span className="font-mono tabular-nums text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-400">
            {globalSpeed.toFixed(2).replace(/\.00$/, '.0')}×
          </span>
        </div>
        <input
          type="range"
          min={0.25}
          max={4}
          step={0.25}
          value={globalSpeed}
          onChange={(e) => onChangeGlobalSpeed(Number(e.target.value))}
          aria-label={fr ? 'Multiplicateur global de vitesse' : 'Global speed multiplier'}
          className="w-full accent-indigo-500 cursor-pointer"
        />
      </div>

      {/* Préréglages rapides */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        <span className="text-[10px] studio-ink-muted shrink-0">
          {fr ? 'Préréglages :' : 'Presets:'}
        </span>
        <div className="flex items-center gap-1">
          {PRESETS.map((p) => {
            const active =
              globalSpeed === p.value &&
              paxSpeed === 1 &&
              baggageSpeed === 1 &&
              vehicleSpeed === 1 &&
              pmrSpeed === 1;
            return (
              <button
                key={p.value}
                type="button"
                onClick={() => {
                  onChangeGlobalSpeed(p.value);
                  onChangePaxSpeed(1);
                  onChangeBaggageSpeed(1);
                  onChangeVehicleSpeed(1);
                  onChangePmrSpeed(1);
                }}
                className={`px-2 py-0.5 rounded-md border text-[10.5px] font-mono font-medium cursor-pointer transition-colors ${
                  active
                    ? 'bg-sky-600 border-sky-600 text-white'
                    : 'studio-border studio-surface studio-ink-2 hover:border-sky-500/50'
                }`}
              >
                {fr ? p.fr : p.en}
              </button>
            );
          })}
        </div>
      </div>

      {/* Pulse horaire 24h (charges & goulots) */}
      {pulse && onTogglePulse && onChangePulseHour && (
        <div className="space-y-1.5 pt-2 border-t studio-border">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <label className="inline-flex items-center gap-1.5 font-medium studio-ink cursor-pointer">
              <input
                type="checkbox"
                checked={pulseEnabled}
                onChange={(e) => onTogglePulse(e.target.checked)}
                className="accent-indigo-600 cursor-pointer"
              />
              <Clock className="w-3.5 h-3.5 text-indigo-500" />
              {fr ? 'Pulse horaire (00h–23h)' : 'Hourly pulse (00h–23h)'}
            </label>
            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold">
              <span className="studio-ink">{pulse.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[9.5px] ${
                  pulse.level === 'CRITIQUE'
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                    : pulse.level === 'SOUTENU'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {pulse.loadPct}%
              </span>
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={23.75}
            step={0.25}
            value={pulseHour}
            onChange={(e) => {
              onChangePulseHour(Number(e.target.value));
              if (!pulseEnabled) onTogglePulse(true);
            }}
            aria-label={fr ? 'Heure de la journée' : 'Hour of day'}
            className="w-full accent-indigo-500 cursor-pointer"
          />
          <div className="flex items-center justify-between text-[10px] studio-ink-muted">
            <span className="inline-flex items-center gap-1 truncate">
              <Activity className="w-3 h-3 shrink-0" />
              {fr ? pulse.phaseFr : pulse.phaseEn}
            </span>
            <span className="font-mono shrink-0">
              P×{pulse.multipliers.PASSENGER.toFixed(1)} · B×{pulse.multipliers.BAGGAGE.toFixed(1)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
