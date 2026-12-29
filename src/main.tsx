import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { clearSavedProject } from './engines/storage';

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[AppErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6">
          <div className="kjl-modal-in kjl-glass-card max-w-lg w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-2xl">
            <h1 className="text-base font-bold text-rose-400">Erreur d’affichage détectée</h1>
            <p className="text-xs text-slate-300 leading-relaxed">
              Une erreur empêche l’interface de se charger. Vous pouvez recharger la page ou réinitialiser le projet local enregistré dans le navigateur.
            </p>
            <pre className="text-[11px] font-mono bg-slate-950 border border-slate-800 rounded-lg p-3 overflow-auto max-h-40 text-rose-300 whitespace-pre-wrap">
              {this.state.error.message || String(this.state.error)}
            </pre>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="kjl-btn kjl-btn-primary kjl-btn-3d px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
              >
                Recharger
              </button>
              <button
                type="button"
                onClick={() => {
                  clearSavedProject();
                  window.location.reload();
                }}
                className="kjl-btn kjl-btn-secondary px-4 py-2.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs font-medium text-slate-200 cursor-pointer"
              >
                Réinitialiser le cache local
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Premium tactile ripple on .kjl-btn hosts (primary/secondary CTAs). */
function installKjlRipple(): void {
  if (typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  document.addEventListener('pointerdown', (e) => {
    const host = (e.target as HTMLElement | null)?.closest?.('.kjl-btn') as HTMLElement | null;
    if (!host || host.hasAttribute('disabled')) return;
    const rect = host.getBoundingClientRect();
    if (rect.width === 0) return;
    const size = Math.max(rect.width, rect.height) * 2.1;
    const ripple = document.createElement('span');
    ripple.className = 'kjl-ripple';
    ripple.style.width = ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left}px`;
    ripple.style.top = `${e.clientY - rect.top}px`;
    host.appendChild(ripple);
    window.setTimeout(() => ripple.remove(), 680);
  });
}
installKjlRipple();

/** Léger tilt 3D au survol des cartes [data-kjl-tilt] (souris uniquement, retour spring). */
function installKjlTilt(): void {
  if (typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  let current: HTMLElement | null = null;
  const clear = (el: HTMLElement) => {
    el.style.transition = 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.transform = '';
  };
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const el = (e.target as HTMLElement | null)?.closest?.('[data-kjl-tilt]') as HTMLElement | null;
    if (current && current !== el) {
      clear(current);
      current = null;
    }
    if (!el) return;
    current = el;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    el.style.transition = 'transform 120ms ease-out';
    el.style.transform =
      `perspective(900px) rotateX(${(-py * 7).toFixed(2)}deg) rotateY(${(px * 7).toFixed(2)}deg) translateY(-2px)`;
  });
  document.addEventListener('pointerdown', () => {
    if (current) {
      clear(current);
      current = null;
    }
  });
}
installKjlTilt();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
