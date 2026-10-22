import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { toAppError } from '../errors/app-error';

/** Typed client for `commands::settings`. Rejections are always `AppError`s. */
@Injectable({ providedIn: 'root' })
export class SettingsIpc {
  async getAll(): Promise<Record<string, unknown>> {
    try {
      return await invoke<Record<string, unknown>>('settings_get_all');
    } catch (err) {
      throw toAppError(err, 'persist');
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    try {
      await invoke('settings_set', { key, value });
    } catch (err) {
      throw toAppError(err, 'persist');
    }
  }
}
