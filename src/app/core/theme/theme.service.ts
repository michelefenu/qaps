import { DOCUMENT, effect, inject, Injectable, signal } from '@angular/core';
import { PreferencesStore } from '../preferences/preferences.store';

export type ThemeMode = 'system' | 'light' | 'dark';

const PREF_KEY = 'ui.theme';
const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/**
 * Light/Dark/System theme. `system` follows `prefers-color-scheme` through CSS alone
 * (no `data-theme` attribute); light/dark set it explicitly. Persisted through
 * `PreferencesStore` (SQLite settings, D018).
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly prefs = inject(PreferencesStore);
  readonly mode = signal<ThemeMode>(this.restore());

  constructor() {
    effect(() => {
      const mode = this.mode();
      const root = this.document.documentElement;
      if (mode === 'system') root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', mode);
      if (this.prefs.get(PREF_KEY) !== mode) this.prefs.set(PREF_KEY, mode);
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
    const stored = this.prefs.get<ThemeMode>(PREF_KEY);
    return stored && MODES.includes(stored) ? stored : 'system';
  }
}
