import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { toAppError } from '../errors/app-error';

/** Mirrors `persistence::drafts` (D021). */
export interface DraftInput {
  tabId: string;
  title: string;
  profileId: string | null;
  sql: string;
  position: number;
}

export interface Draft extends DraftInput {
  updatedAtMs: number;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toAppError(err, 'persist');
  }
}

/** Typed client for `commands::drafts`. Rejections are always `AppError`s. */
@Injectable({ providedIn: 'root' })
export class DraftsIpc {
  list(): Promise<Draft[]> {
    return call('drafts_list');
  }

  save(draft: DraftInput): Promise<Draft> {
    return call('draft_save', { draft });
  }

  delete(tabId: string): Promise<boolean> {
    return call('draft_delete', { tabId });
  }
}
