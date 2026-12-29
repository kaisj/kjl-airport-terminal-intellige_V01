import { useEffect, useRef, useState } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { BUILTIN_THEMES, getThemeById } from '../design/ThemeRegistry';
import type { AppLanguage } from '../schema/types';

interface ThemePopoverProps {
  themeId: string;
  onSelectTheme: (id: string) => void;
  lang: AppLanguage;
}

export function ThemePopover({ themeId, onSelectTheme, lang }: ThemePopoverProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const active = getThemeById(themeId);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={lang === 'fr' ? `Thème : ${active.name}` : `Theme: ${active.name}`}
        className="kjl-lift kjl-bevel-btn inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border studio-border studio-surface-alt studio-ink hover:border-[var(--accent)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
        <span className="hidden xl:inline text-[11px] font-medium">{active.name}</span>
      </button>

      {open && (
        <div className="kjl-popover-in kjl-bevel absolute right-0 mt-2 w-72 rounded-2xl border studio-border studio-surface shadow-2xl p-2 z-[70]">
          <div className="flex items-center justify-between px-2 py-1.5 border-b studio-border mb-1.5">
            <span className="text-[11px] font-semibold studio-ink">
              {lang === 'fr' ? 'Thèmes d’atelier' : 'Studio themes'}
            </span>
            <span className="text-[10px] studio-ink-muted inline-flex items-center gap-1">
              {active.mode === 'dark' ? <Moon className="w-3 h-3" /> : <Sun className="w-3 h-3" />}
              {active.mode === 'dark' ? (lang === 'fr' ? 'Sombre' : 'Dark') : (lang === 'fr' ? 'Clair' : 'Light')}
            </span>
          </div>
          <div className="space-y-1">
            {BUILTIN_THEMES.map((t) => {
              const selected = t.id === active.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    onSelectTheme(t.id);
                    setOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--accent-soft)] studio-ink'
                      : 'hover:bg-slate-500/10 studio-ink-2'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold flex items-center gap-1.5">
                      <span>{t.name}</span>
                      <span className="text-[10px] font-normal studio-ink-muted">
                        · {t.mode === 'dark' ? (lang === 'fr' ? 'Sombre' : 'Dark') : (lang === 'fr' ? 'Clair' : 'Light')}
                      </span>
                    </div>
                    <div className="text-[10.5px] studio-ink-muted truncate">{t.tagline}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="flex -space-x-0.5">
                      {t.swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="w-3 h-3 rounded-full border border-black/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                    {selected && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
