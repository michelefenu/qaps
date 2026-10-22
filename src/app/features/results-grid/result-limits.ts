import { inject, Injectable, signal } from '@angular/core';
import { PreferencesStore } from '../../core/preferences/preferences.store';

/** Choices offered in Settings; the backend clamps any value it receives (D024). */
export const MAX_ROWS_OPTIONS = [10_000, 50_000, 100_000, 250_000, 500_000] as const;
export const MAX_MIB_OPTIONS = [16, 32, 64, 128, 256] as const;
export const DEFAULT_MAX_ROWS = 100_000;
export const DEFAULT_MAX_MIB = 32;

const ROWS_KEY = 'results.maxRows';
const MIB_KEY = 'results.maxMiB';

/**
 * The per-query result cap (B15, D024): rows and serialised megabytes the grid keeps.
 * Past either, the backend reads the rest from the server and drops it.
 */
@Injectable({ providedIn: 'root' })
export class ResultLimitsStore {
  private readonly prefs = inject(PreferencesStore);
  readonly maxRows = signal(pick(this.prefs.get(ROWS_KEY), MAX_ROWS_OPTIONS, DEFAULT_MAX_ROWS));
  readonly maxMiB = signal(pick(this.prefs.get(MIB_KEY), MAX_MIB_OPTIONS, DEFAULT_MAX_MIB));

  setMaxRows(value: number): void {
    this.maxRows.set(pick(value, MAX_ROWS_OPTIONS, DEFAULT_MAX_ROWS));
    this.prefs.set(ROWS_KEY, this.maxRows());
  }

  setMaxMiB(value: number): void {
    this.maxMiB.set(pick(value, MAX_MIB_OPTIONS, DEFAULT_MAX_MIB));
    this.prefs.set(MIB_KEY, this.maxMiB());
  }

  /** As `StreamLimits` fields for `query_start`. */
  streamLimits(): { maxRows: number; maxBytes: number } {
    return { maxRows: this.maxRows(), maxBytes: this.maxMiB() * 1024 * 1024 };
  }
}

function pick(value: unknown, options: readonly number[], fallback: number): number {
  return typeof value === 'number' && options.includes(value) ? value : fallback;
}
