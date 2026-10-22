import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'threshold.layout';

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

/** Workspace layout preferences (per WebView until the B09 preferences store). */
@Injectable({ providedIn: 'root' })
export class LayoutPrefsService {
  readonly prefs = signal<LayoutPrefs>(this.restore());

  update(change: Partial<LayoutPrefs>): void {
    this.prefs.update((p) => sanitize({ ...p, ...change }));
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.prefs()));
    } catch {
      // Not persisted; the layout still applies for this session.
    }
  }

  private restore(): LayoutPrefs {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? sanitize({ ...DEFAULTS, ...JSON.parse(raw) }) : DEFAULTS;
    } catch {
      return DEFAULTS;
    }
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
