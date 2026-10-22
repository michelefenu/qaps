import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { AppError } from '../../core/errors/app-error';
import { HistoryEntry, HistoryIpc, HistoryPolicy } from '../../core/ipc/history.ipc';

/** Entries per page in the panel. */
export const PAGE_SIZE = 100;
/** Search waits for typing to pause. */
const SEARCH_DEBOUNCE_MS = 200;

/**
 * Query history for the sidebar panel (B16, D025). The backend records every finished
 * statement; this store lists, searches, deletes and clears entries, and refreshes
 * when the backend says a new one was recorded.
 */
@Injectable({ providedIn: 'root' })
export class HistoryStore {
  private readonly ipc = inject(HistoryIpc);
  readonly available = isTauri();

  readonly entries = signal<HistoryEntry[]>([]);
  readonly search = signal('');
  readonly loading = signal(false);
  /** More entries exist after the last page loaded. */
  readonly hasMore = signal(false);
  readonly error = signal<AppError | null>(null);
  readonly policy = signal<HistoryPolicy | null>(null);

  private started = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.timer !== null && clearTimeout(this.timer));
  }

  /** First use: loads the policy and the first page, then follows new entries. */
  start(): void {
    if (this.started || !this.available) return;
    this.started = true;
    void this.ipc.onChanged(() => void this.refresh()).catch(() => undefined);
    void this.loadPolicy();
    void this.refresh();
  }

  setSearch(text: string): void {
    this.search.set(text);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), SEARCH_DEBOUNCE_MS);
  }

  /** Reloads the first page for the current search. Stale responses are dropped. */
  async refresh(): Promise<void> {
    if (!this.available) return;
    const generation = ++this.generation;
    this.loading.set(true);
    try {
      const page = await this.ipc.list({ search: this.search(), limit: PAGE_SIZE });
      if (generation !== this.generation) return;
      this.entries.set(page);
      this.hasMore.set(page.length === PAGE_SIZE);
      this.error.set(null);
    } catch (err) {
      if (generation === this.generation) this.error.set(err as AppError);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  async loadMore(): Promise<void> {
    const last = this.entries().at(-1);
    if (!last || !this.hasMore() || this.loading()) return;
    const generation = ++this.generation;
    this.loading.set(true);
    try {
      const page = await this.ipc.list({
        search: this.search(),
        beforeId: last.id,
        limit: PAGE_SIZE,
      });
      if (generation !== this.generation) return;
      this.entries.update((entries) => [...entries, ...page]);
      this.hasMore.set(page.length === PAGE_SIZE);
    } catch (err) {
      if (generation === this.generation) this.error.set(err as AppError);
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  async delete(id: number): Promise<AppError | null> {
    try {
      await this.ipc.delete(id);
      this.entries.update((entries) => entries.filter((e) => e.id !== id));
      return null;
    } catch (err) {
      return err as AppError;
    }
  }

  async clear(): Promise<AppError | null> {
    try {
      await this.ipc.clear();
      this.entries.set([]);
      this.hasMore.set(false);
      return null;
    } catch (err) {
      return err as AppError;
    }
  }

  async loadPolicy(): Promise<void> {
    if (!this.available) return;
    try {
      this.policy.set(await this.ipc.policy());
    } catch (err) {
      this.error.set(err as AppError);
    }
  }

  /** Stores and applies `policy`; the list is reloaded, since entries may be gone. */
  async setPolicy(policy: HistoryPolicy): Promise<AppError | null> {
    try {
      this.policy.set(await this.ipc.setPolicy(policy));
      await this.refresh();
      return null;
    } catch (err) {
      return err as AppError;
    }
  }
}
