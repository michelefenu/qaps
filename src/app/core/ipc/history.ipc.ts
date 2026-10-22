import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { ErrorCategory, toAppError } from '../errors/app-error';
import { Environment } from './profiles.ipc';
import { Outcome } from './row-stream';

/** Mirrors `persistence::history` (B16, D025). */
export interface HistoryEntry {
  id: number;
  /** `null` once the profile was deleted; `profileName` still names it. */
  profileId: string | null;
  profileName: string;
  environment: Environment;
  queryId: string;
  startedAtMs: number;
  durationMs: number;
  outcome: Outcome;
  rows: number;
  rowsDiscarded: number;
  errorCategory: ErrorCategory | null;
  /** `null` when SQL retention was off. */
  sql: string | null;
}

export interface HistoryPolicy {
  enabled: boolean;
  retainSql: boolean;
  maxEntries: number;
  /** `null` = no age limit. */
  maxAgeDays: number | null;
}

export interface HistoryQuery {
  search?: string;
  beforeId?: number;
  limit?: number;
}

/** Typed client for `commands::history`. Rejections are always `AppError`s. */
@Injectable({ providedIn: 'root' })
export class HistoryIpc {
  list(query: HistoryQuery = {}): Promise<HistoryEntry[]> {
    return call('history_list', { query });
  }

  delete(id: number): Promise<boolean> {
    return call('history_delete', { id });
  }

  clear(): Promise<number> {
    return call('history_clear', {});
  }

  policy(): Promise<HistoryPolicy> {
    return call('history_policy_get', {});
  }

  /** Applies at once: prunes to the bounds and wipes SQL text when retention is off. */
  setPolicy(policy: HistoryPolicy): Promise<HistoryPolicy> {
    return call('history_policy_set', { policy });
  }

  /** Called after the backend recorded a statement (`history-changed`). */
  onChanged(handler: () => void): Promise<UnlistenFn> {
    return listen('history-changed', () => handler());
  }
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toAppError(err, 'persist');
  }
}
