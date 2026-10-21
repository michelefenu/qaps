import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';

/** Mirrors `commands::app::AppVersion` in src-tauri. */
export interface AppVersion {
  name: string;
  version: string;
}

/** Typed client for app-level Tauri commands. */
@Injectable({ providedIn: 'root' })
export class AppIpc {
  appVersion(): Promise<AppVersion> {
    return invoke<AppVersion>('app_version');
  }
}
