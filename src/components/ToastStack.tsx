import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { toastBus, type ToastItem, type ToastKind } from '../design/ToastService';

const STYLE: Record<ToastKind, { icon: typeof Info; color: string; bg: string; border: string }> = {
  info: {
    icon: Info,
    color: 'text-sky-600 dark:text-sky-400',
    bg: 'bg-sky-500/10',
    border: 'border-sky-500/30',
  },
  success: {
    icon: CheckCircle2,
    color: 'text-emerald-600 dark:text-emerald-400',
    bg: 'bg-emerald-500/10',
    border: 'border-emerald-500/30',
  },
  warning: {
    icon: AlertTriangle,
    color: 'text-amber-600 dark:text-amber-400',
    bg: 'bg-amber-500/10',
    border: 'border-amber-500/30',
  },
  error: {
    icon: XCircle,
    color: 'text-red-600 dark:text-red-400',
    bg: 'bg-red-500/10',
    border: 'border-red-500/30',
  },
};

export function ToastStack() {
  const [items, setItems] = useState<ToastItem[]>([]);

  useEffect(() => toastBus.subscribe(setItems), []);

  if (items.length === 0) return null;

  return (
    <div
      className="fixed bottom-12 right-4 z-[90] flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {items.map((item) => {
        const s = STYLE[item.kind];
        const Icon = s.icon;
        return (
          <div
            key={item.id}
            className={`pointer-events-auto kjl-toast-in kjl-toast-card kjl-glass rounded-xl border ${s.border} studio-surface shadow-lg px-3.5 py-2.5 flex items-start gap-2.5`}
          >
            <span className={`mt-0.5 shrink-0 p-1 rounded-md ${s.bg} ${s.color}`}>
              <Icon className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold studio-ink leading-snug">{item.title}</div>
              {item.description && (
                <div className="text-[11px] studio-ink-muted mt-0.5 leading-snug">{item.description}</div>
              )}
            </div>
            <button
              type="button"
              onClick={() => toastBus.dismiss(item.id)}
              className="p-0.5 rounded hover:bg-slate-500/10 studio-ink-muted cursor-pointer shrink-0"
              aria-label="Fermer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
