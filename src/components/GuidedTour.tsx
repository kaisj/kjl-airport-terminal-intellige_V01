import { useState } from 'react';
import { ArrowLeft, ArrowRight, Compass, X } from 'lucide-react';
import type { AppLanguage, ModuleId } from '../schema/types';

interface TourStep {
  titleFr: string;
  titleEn: string;
  bodyFr: string;
  bodyEn: string;
  targetModule?: ModuleId;
}

const TOUR_STEPS: TourStep[] = [
  {
    titleFr: 'Tableau de bord & Vue Exécutive',
    titleEn: 'Executive Dashboard & Overview',
    bodyFr: 'Suivez en temps réel les flux passagers, la charge des équipements BHS, les surfaces par domaine et l’avancement pondéré des travaux.',
    bodyEn: 'Track live passenger flows, BHS equipment utilization, domain floor areas, and weighted construction progress.',
    targetModule: 'overview',
  },
  {
    titleFr: 'Bridge AutoCAD temps réel',
    titleEn: 'Real-Time AutoCAD Bridge',
    bodyFr: 'Cliquez sur le sélecteur CAD en haut à droite pour scanner les variantes AutoCAD (2015–2027), lancer une instance depuis l’interface ou tester le mode DEMO SIMULATION.',
    bodyEn: 'Open the top-right CAD switcher to scan AutoCAD variants (2015–2027), launch an instance directly, or test DEMO SIMULATION mode.',
    targetModule: 'plans',
  },
  {
    titleFr: 'Zonage Fonctionnel & Plan SVG',
    titleEn: 'Functional Zoning & SVG Plan',
    bodyFr: 'Organisez vos espaces sans jamais dupliquer la géométrie DWG. Fusionnez, séparez et classifiez vos zones librement sur plusieurs niveaux.',
    bodyEn: 'Organize spaces without duplicating DWG geometry. Merge, split, and classify zones freely across multiple floor levels.',
    targetModule: 'zoning',
  },
  {
    titleFr: 'Système BHS & Flux Animés',
    titleEn: 'BHS System & Animated Flows',
    bodyFr: 'Implantez des équipements bagages (19 types) et visualisez des flux animés distinguant clairement l’animation graphique de la simulation quantitative.',
    bodyEn: 'Place baggage equipment (19 types) and inspect animated flows while keeping visual animation distinct from quantitative simulation.',
    targetModule: 'bhs',
  },
  {
    titleFr: 'Analytics Temps Réel & Graphiques',
    titleEn: 'Real-Time Analytics & Charts',
    bodyFr: 'Explorez des graphiques dynamiques (Recharts) avec flux en direct, seuils de congestion et hypothèses explicites documentées.',
    bodyEn: 'Explore live Recharts telemetry curves, congestion thresholds, and documented engineering assumptions.',
    targetModule: 'analytics',
  },
  {
    titleFr: 'Thèmes Modernes & Centre d’aide',
    titleEn: 'Modern Themes & Help Center',
    bodyFr: 'Changez instantanément entre 6 thèmes professionnels (3 clairs, 3 sombres) et ouvrez l’aide contextuelle à tout moment depuis la barre supérieure.',
    bodyEn: 'Switch instantly between 6 precision themes (3 light, 3 dark) and open contextual guidance anytime from the header.',
  },
];

interface GuidedTourProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (module: ModuleId) => void;
  lang: AppLanguage;
}

export function GuidedTour({ open, onClose, onNavigate, lang }: GuidedTourProps) {
  const [idx, setIdx] = useState(0);

  if (!open) return null;

  const step = TOUR_STEPS[idx];
  const isFirst = idx === 0;
  const isLast = idx === TOUR_STEPS.length - 1;

  const go = (nextIdx: number) => {
    setIdx(nextIdx);
    const mod = TOUR_STEPS[nextIdx]?.targetModule;
    if (mod) onNavigate(mod);
  };

  return (
    <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-[88] w-[420px] max-w-[calc(100vw-2rem)]">
      <div className="kjl-popover-in rounded-2xl border studio-border studio-surface shadow-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white shrink-0"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              <Compass className="w-4 h-4" />
            </span>
            <div>
              <div className="text-[10.5px] font-mono studio-ink-muted tabular-nums">
                {lang === 'fr' ? `Étape ${idx + 1} sur ${TOUR_STEPS.length}` : `Step ${idx + 1} of ${TOUR_STEPS.length}`}
              </div>
              <h3 className="font-display text-sm font-bold studio-ink">
                {lang === 'fr' ? step.titleFr : step.titleEn}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md hover:bg-slate-500/10 studio-ink-muted cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <p className="text-xs studio-ink-2 leading-relaxed">
          {lang === 'fr' ? step.bodyFr : step.bodyEn}
        </p>

        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-1">
            {TOUR_STEPS.map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => go(i)}
                className="h-1.5 rounded-full transition-all cursor-pointer"
                style={{
                  width: i === idx ? '18px' : '6px',
                  backgroundColor: i === idx ? 'var(--accent)' : 'var(--border-strong)',
                }}
                aria-label={`Étape ${i + 1}`}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {!isFirst && (
              <button
                type="button"
                onClick={() => go(idx - 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border studio-border text-[11px] font-medium studio-ink hover:bg-slate-500/10 cursor-pointer"
              >
                <ArrowLeft className="w-3 h-3" />
                {lang === 'fr' ? 'Précédent' : 'Back'}
              </button>
            )}
            <button
              type="button"
              onClick={() => (isLast ? onClose() : go(idx + 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white cursor-pointer hover:opacity-90"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              {isLast ? (lang === 'fr' ? 'Terminer' : 'Finish') : (lang === 'fr' ? 'Suivant' : 'Next')}
              {!isLast && <ArrowRight className="w-3 h-3" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
