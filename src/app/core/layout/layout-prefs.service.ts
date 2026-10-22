import { inject, Injectable, signal } from '@angular/core';
import { PreferencesStore } from '../preferences/preferences.store';

const PREF_KEY = 'ui.layout';

export interface LayoutPrefs {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  /** Share of the workspace height given to the editor (0–1). */
  editorFraction: number;
}

export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 480;
export const EDITOR_FRACTION_MIN = 0.15;
export const EDITOR_FRACTION_MAX = 0.85;

const DEFAULTS: LayoutPrefs = { sidebarWidth: 260, sidebarCollapsed: false, editorFraction: 0.45 };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Workspace layout preferences, persisted through `PreferencesStore` (D018). */
@Injectable({ providedIn: 'root' })
export class LayoutPrefsService {
  private readonly store = inject(PreferencesStore);
  readonly prefs = signal<LayoutPrefs>(this.restore());

  update(change: Partial<LayoutPrefs>): void {
    this.prefs.update((p) => sanitize({ ...p, ...change }));
    this.store.set(PREF_KEY, this.prefs());
  }

  private restore(): LayoutPrefs {
    const stored = this.store.get<Partial<LayoutPrefs>>(PREF_KEY);
    return stored && typeof stored === 'object' ? sanitize({ ...DEFAULTS, ...stored }) : DEFAULTS;
  }
}

function sanitize(p: LayoutPrefs): LayoutPrefs {
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    sidebarWidth: clamp(num(p.sidebarWidth, DEFAULTS.sidebarWidth), SIDEBAR_MIN, SIDEBAR_MAX),
    sidebarCollapsed: p.sidebarCollapsed === true,
    editorFraction: clamp(
      num(p.editorFraction, DEFAULTS.editorFraction),
      EDITOR_FRACTION_MIN,
      EDITOR_FRACTION_MAX,
    ),
  };
}
