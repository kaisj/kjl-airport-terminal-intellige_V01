import { useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';

interface HelpTipProps {
  title: string;
  body: string;
  position?: 'top' | 'bottom' | 'left' | 'right';
}

export function HelpTip({ title, body, position = 'bottom' }: HelpTipProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  const posClass =
    position === 'top'
      ? 'bottom-full left-1/2 -translate-x-1/2 mb-2'
      : position === 'left'
        ? 'right-full top-1/2 -translate-y-1/2 mr-2'
        : position === 'right'
          ? 'left-full top-1/2 -translate-y-1/2 ml-2'
          : 'top-full left-1/2 -translate-x-1/2 mt-2';

  return (
    <div ref={ref} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="p-0.5 rounded-full studio-ink-muted hover:studio-ink transition-colors cursor-pointer"
        aria-label={title}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div
          className={`kjl-popover-in absolute ${posClass} z-[80] w-64 rounded-xl border studio-border studio-surface shadow-xl p-3 text-left`}
        >
          <div className="text-xs font-semibold studio-ink">{title}</div>
          <p className="text-[11px] studio-ink-2 mt-1 leading-relaxed">{body}</p>
        </div>
      )}
    </div>
  );
}
