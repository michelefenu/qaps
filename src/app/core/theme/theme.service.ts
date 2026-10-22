import { DOCUMENT, effect, inject, Injectable, signal } from '@angular/core';

export type ThemeMode = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'threshold.theme';
const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/**
 * Light/Dark/System theme. `system` follows `prefers-color-scheme` through CSS alone
 * (no `data-theme` attribute); light/dark set it explicitly. Stored per WebView for now;
 * moves to the preferences store with B09.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly mode = signal<ThemeMode>(this.restore());

  constructor() {
    effect(() => {
      const mode = this.mode();
      const root = this.document.documentElement;
      if (mode === 'system') root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', mode);
      try {
        localStorage.setItem(STORAGE_KEY, mode);
      } catch {
        // Storage may be unavailable; the theme still applies for this session.
      }
    });
  }

  set(mode: ThemeMode): void {
    this.mode.set(mode);
  }

  /** The theme actually shown, resolving `system`. */
  effective(): 'light' | 'dark' {
    const mode = this.mode();
    if (mode !== 'system') return mode;
    return this.document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  private restore(): ThemeMode {
    try {
      const stored = localStorage.getItem(STORAGE_KEY) as ThemeMode | null;
      return stored && MODES.includes(stored) ? stored : 'system';
    } catch {
      return 'system';
    }
  }
}
