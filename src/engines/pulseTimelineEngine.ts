/**
 * Pulse Timeline Engine — 24h hourly demand profile for visual flow animation
 * and congestion/bottleneck awareness on the terminal plan.
 * Pure TypeScript — zero UI dependencies.
 */
import type { AnimatedTrack } from './animationEngine';

export type PulseCongestionLevel = 'FLUIDE' | 'SOUTENU' | 'CRITIQUE';

export interface HourlyPulseState {
  /** Hour of day (0..23, supports fractional scrubber position). */
  hour: number;
  label: string;
  /** Demand multipliers per flow category (0.15..1.6). */
  multipliers: Record<AnimatedTrack['kind'], number>;
  /** Overall normalized load index (0..100). */
  loadPct: number;
  level: PulseCongestionLevel;
  phaseFr: string;
  phaseEn: string;
}

// Realistic hourly airport wave profile (00h..23h)
const HOURLY_PAX = [
  0.22, 0.16, 0.14, 0.18, 0.36, 0.68, 1.05, 1.38,
  1.45, 1.22, 0.96, 1.08, 1.26, 1.18, 0.94, 1.02,
  1.24, 1.48, 1.52, 1.34, 1.06, 0.78, 0.52, 0.34,
];

const HOURLY_BAG = [
  0.24, 0.18, 0.16, 0.25, 0.52, 0.88, 1.22, 1.42,
  1.36, 1.12, 0.92, 1.06, 1.24, 1.14, 0.92, 1.04,
  1.30, 1.46, 1.42, 1.22, 0.96, 0.72, 0.46, 0.30,
];

const HOURLY_VEH = [
  0.32, 0.28, 0.26, 0.30, 0.48, 0.74, 0.98, 1.18,
  1.22, 1.08, 0.96, 1.04, 1.12, 1.06, 0.94, 1.00,
  1.16, 1.26, 1.24, 1.12, 0.90, 0.68, 0.50, 0.38,
];

const HOURLY_PMR = [
  0.20, 0.15, 0.15, 0.18, 0.30, 0.58, 0.88, 1.14,
  1.28, 1.16, 1.02, 1.08, 1.18, 1.12, 0.98, 1.02,
  1.14, 1.24, 1.20, 1.04, 0.84, 0.62, 0.42, 0.28,
];

function sampleCyclic(arr: number[], hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  const i0 = Math.floor(h);
  const i1 = (i0 + 1) % 24;
  const frac = h - i0;
  return Number((arr[i0] * (1 - frac) + arr[i1] * frac).toFixed(2));
}

export function evaluateHourlyPulse(hourInput: number): HourlyPulseState {
  const hour = ((hourInput % 24) + 24) % 24;
  const hh = Math.floor(hour);
  const mm = Math.round((hour - hh) * 60);
  const dispH = mm === 60 ? (hh + 1) % 24 : hh;
  const dispM = mm === 60 ? 0 : mm;
  const label = `${String(dispH).padStart(2, '0')}:${String(dispM).padStart(2, '0')}`;

  const pax = sampleCyclic(HOURLY_PAX, hour);
  const bag = sampleCyclic(HOURLY_BAG, hour);
  const veh = sampleCyclic(HOURLY_VEH, hour);
  const pmr = sampleCyclic(HOURLY_PMR, hour);

  const avg = pax * 0.45 + bag * 0.25 + veh * 0.18 + pmr * 0.12;
  const loadPct = Math.min(100, Math.max(8, Math.round((avg / 1.48) * 100)));

  let level: PulseCongestionLevel = 'FLUIDE';
  if (loadPct >= 82) level = 'CRITIQUE';
  else if (loadPct >= 58) level = 'SOUTENU';

  let phaseFr = 'Creux nocturne';
  let phaseEn = 'Night lull';
  if (hour >= 5 && hour < 10) {
    phaseFr = 'Vague départ matin';
    phaseEn = 'Morning departure wave';
  } else if (hour >= 10 && hour < 15) {
    phaseFr = 'Flux méridien / correspondances';
    phaseEn = 'Midday / transfer wave';
  } else if (hour >= 15 && hour < 21) {
    phaseFr = 'Pic du soir';
    phaseEn = 'Evening peak';
  } else if (hour >= 21) {
    phaseFr = 'Retombée tardive';
    phaseEn = 'Late wind-down';
  }

  return {
    hour,
    label,
    multipliers: {
      PASSENGER: pax,
      BAGGAGE: bag,
      VEHICLE: veh,
      PMR: pmr,
    },
    loadPct,
    level,
    phaseFr,
    phaseEn,
  };
}
