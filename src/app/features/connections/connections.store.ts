import { inject, Injectable, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { AppError } from '../../core/errors/app-error';
import { DeleteOutcome, Profile, ProfilesIpc } from '../../core/ipc/profiles.ipc';

/** Saved connection profiles for the sidebar and dialogs. */
@Injectable({ providedIn: 'root' })
export class ConnectionsStore {
  private readonly ipc = inject(ProfilesIpc);
  readonly profiles = signal<Profile[]>([]);
  readonly loading = signal(false);
  /** The list has been loaded at least once, so a missing id means a deleted profile. */
  readonly loaded = signal(false);
  readonly error = signal<AppError | null>(null);
  /** `npm start` without Tauri: profiles cannot be stored. */
  readonly available = isTauri();

  async load(): Promise<void> {
    if (!this.available) return;
    this.loading.set(true);
    try {
      this.profiles.set(await this.ipc.list());
      this.loaded.set(true);
      this.error.set(null);
    } catch (err) {
      this.error.set(err as AppError);
    } finally {
      this.loading.set(false);
    }
  }

  /** Inserts or replaces a profile returned by create/update, keeping list order. */
  upsert(profile: Profile): void {
    this.profiles.update((list) => {
      const rest = list.filter((p) => p.id !== profile.id);
      return [...rest, profile].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      );
    });
  }

  async remove(id: string): Promise<DeleteOutcome> {
    const outcome = await this.ipc.delete(id);
    this.profiles.update((list) => list.filter((p) => p.id !== id));
    return outcome;
  }
}
