import { inject, Injectable, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { AppError } from '../errors/app-error';
import { SettingsIpc } from '../ipc/settings.ipc';

const CACHE_KEY = 'threshold.prefs';
/** Upper bound for waiting on stored settings before the first render. */
export const LOAD_TIMEOUT_MS = 500;

/**
 * UI preferences. The SQLite settings table (via `settings_*` commands) is the source of
 * truth; a `localStorage` copy gives a correct first paint and backs the browser preview.
 * Values must be JSON-serialisable and non-sensitive.
 */
@Injectable({ providedIn: 'root' })
export class PreferencesStore {
  private readonly ipc = inject(SettingsIpc);
  private readonly backend = isTauri();
  private values: Record<string, unknown> = readCache();
  /** Last storage failure, for the UI to surface; preferences still apply in memory. */
  readonly lastError = signal<AppError | null>(null);

  /** Loads stored settings (backend wins over the cache). Never throws. */
  async load(): Promise<void> {
    if (!this.backend) return;
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), LOAD_TIMEOUT_MS));
    try {
      const stored = await Promise.race([this.ipc.getAll(), timeout]);
      if (stored === 'timeout') return;
      this.values = { ...this.values, ...stored };
      writeCache(this.values);
    } catch (err) {
      this.lastError.set(err as AppError);
    }
  }

  get<T>(key: string): T | undefined {
    return this.values[key] as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.values = { ...this.values, [key]: value };
    writeCache(this.values);
    if (this.backend) {
      this.ipc.set(key, value).then(
        () => this.lastError.set(null),
        (err: AppError) => this.lastError.set(err),
      );
    }
  }
}

function readCache(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeCache(values: Record<string, unknown>): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(values));
  } catch {
    // Cache is best-effort; the settings table still has the value.
  }
}
