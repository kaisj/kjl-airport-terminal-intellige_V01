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
          <div className="kjl-modal-in max-w-lg w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-2xl">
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
                className="kjl-btn kjl-btn-primary px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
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

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
