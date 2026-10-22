import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { toAppError } from '../errors/app-error';

/** Mirrors `commands::export::ExportStarted` (D024). */
export interface ExportStarted {
  exportId: string;
  fileName: string;
}

/** Typed client for `commands::export`. Rejections are always `AppError`s. */
@Injectable({ providedIn: 'root' })
export class ExportIpc {
  /** Shows the save dialog (in Rust); `null` when the user cancels it. */
  begin(suggestedName: string): Promise<ExportStarted | null> {
    return call('export_csv_begin', { suggestedName });
  }

  /** Dev-only (`ipc-bench` builds): exports to `path` without a dialog. */
  beginAt(path: string): Promise<ExportStarted | null> {
    return call('export_csv_begin_at', { path });
  }

  write(exportId: string, chunk: string): Promise<number> {
    return call('export_write', { exportId, chunk });
  }

  /** `commit`: move the file into place; otherwise delete what was written. */
  finish(exportId: string, commit: boolean): Promise<number> {
    return call('export_finish', { exportId, commit });
  }
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toAppError(err, 'persist');
  }
}
