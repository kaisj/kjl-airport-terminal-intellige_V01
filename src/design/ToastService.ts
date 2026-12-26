export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  description?: string;
  durationMs: number;
}

type Listener = (items: ToastItem[]) => void;

class ToastBus {
  private items: ToastItem[] = [];
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.items);
    return () => {
      this.listeners.delete(fn);
    };
  }

  push(kind: ToastKind, title: string, description?: string, durationMs = 3600) {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const next: ToastItem = { id, kind, title, description, durationMs };
    this.items = [next, ...this.items].slice(0, 5);
    this.emit();
    if (durationMs > 0) {
      window.setTimeout(() => this.dismiss(id), durationMs);
    }
    return id;
  }

  dismiss(id: string) {
    const filtered = this.items.filter((x) => x.id !== id);
    if (filtered.length !== this.items.length) {
      this.items = filtered;
      this.emit();
    }
  }

  private emit() {
    for (const fn of this.listeners) fn(this.items);
  }
}

export const toastBus = new ToastBus();
