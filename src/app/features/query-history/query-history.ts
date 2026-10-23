import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { copyText } from '../../core/clipboard';
import { describeError } from '../../core/errors/error-messages';
import { HistoryEntry } from '../../core/ipc/history.ipc';
import { Button, Input } from '../../shared/ui/button';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { AppDialog } from '../../shared/ui/dialog';
import { EnvBadge } from '../../shared/ui/env-badge';
import { Skeleton } from '../../shared/ui/skeleton';
import { Icon } from '../../shared/ui/icon';
import { ConnectionsStore } from '../connections/connections.store';
import { PHASE_ICONS, PHASE_LABELS } from '../query-workspace/query-state';
import { QueryTabsStore } from '../query-workspace/query-tabs.store';
import { HistoryStore } from './history.store';

/** Outcomes shown in the danger colour (as the toolbar's phase label). */
const PROBLEMS = new Set(['failed', 'timed_out', 'disconnected', 'outcome_unknown']);

/**
 * Query history panel (B16, D025): newest first, searchable. Opening an entry puts its
 * SQL in a new tab bound to the same connection; nothing is ever run from here.
 */
@Component({
  selector: 'app-query-history',
  imports: [Button, Input, Icon, EnvBadge, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label class="search">
      <span class="visually-hidden">Search history</span>
      <app-icon name="search" [size]="16" />
      <input
        appInput
        type="search"
        placeholder="Search SQL or connection"
        [value]="store.search()"
        (input)="store.setSearch($any($event.target).value)"
      />
    </label>
    @if (store.policy(); as p) {
      @if (!p.enabled) {
        <p class="note">History is off. Turn it on in Settings.</p>
      } @else if (!p.retainSql) {
        <p class="note">SQL text is not kept (Settings).</p>
      }
    }
    @if (notice(); as n) {
      <p class="note" [class.error]="n.error" role="status">{{ n.text }}</p>
    }
    <div class="list" aria-busy="{{ store.loading() }}">
      @if (!store.available) {
        <p class="empty">Browser preview: history needs the desktop app.</p>
      } @else if (store.error(); as e) {
        <p class="empty" role="alert">History could not be read: {{ describe(e) }}</p>
      } @else if (store.entries().length === 0 && store.loading()) {
        <p class="visually-hidden">Loading history…</p>
        <app-skeleton class="loading" [lines]="6" />
      } @else if (store.entries().length === 0) {
        <p class="empty">
          {{ store.search() ? 'No entries match.' : 'Statements you run appear here.' }}
        </p>
      } @else {
        <ul class="entries" aria-label="Query history">
          @for (e of store.entries(); track e.id) {
            <li class="entry">
              <div class="meta">
                <span class="outcome" [class.problem]="problem(e)"
                  ><app-icon [name]="icons[e.outcome]" [size]="16" /> {{ labels[e.outcome] }}</span
                >
                <time [attr.datetime]="iso(e.startedAtMs)">{{ when(e.startedAtMs) }}</time>
                <span>{{ duration(e.durationMs) }}</span>
                @if (e.rows > 0) {
                  <span>{{ e.rows.toLocaleString('en-US') }} rows</span>
                }
              </div>
              <div class="target">
                <app-env-badge [env]="e.environment" [name]="e.profileName" />
                @if (!e.profileId) {
                  <span class="gone">deleted</span>
                }
              </div>
              @if (e.sql !== null) {
                <pre class="sql">{{ e.sql }}</pre>
              } @else {
                <p class="no-sql">SQL text not kept</p>
              }
              <div class="actions">
                <button
                  appButton
                  size="sm"
                  [disabled]="e.sql === null"
                  [attr.aria-label]="'Open in a new tab: ' + summary(e)"
                  (click)="open(e)"
                >
                  Open in new tab
                </button>
                <button
                  appButton
                  size="sm"
                  variant="ghost"
                  [disabled]="e.sql === null"
                  [attr.aria-label]="'Copy SQL: ' + summary(e)"
                  (click)="copy(e)"
                >
                  Copy
                </button>
                <button
                  appButton
                  size="sm"
                  variant="ghost"
                  [attr.aria-label]="'Delete history entry: ' + summary(e)"
                  (click)="remove(e)"
                >
                  Delete
                </button>
              </div>
            </li>
          }
        </ul>
        @if (store.hasMore()) {
          <button appButton size="sm" class="more" (click)="store.loadMore()">Show older</button>
        }
      }
    </div>
    <div class="foot">
      <button
        appButton
        variant="ghost"
        [disabled]="!store.available || store.entries().length === 0"
        (click)="clearAll()"
      >
        Clear history…
      </button>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--surface-1);
    }
    .search {
      position: relative;
      display: flex;
      align-items: center;
      margin: var(--space-2) var(--space-3);
      color: var(--text-muted);
      app-icon {
        position: absolute;
        left: 7px;
      }
      input {
        width: 100%;
        padding-left: 26px;
      }
    }
    .note,
    .empty {
      margin: var(--space-1) var(--space-3);
      color: var(--text-muted);
      font-size: var(--font-size-sm);
    }
    .note.error {
      color: var(--danger);
    }
    .list {
      flex: 1;
      overflow: auto;
      min-height: 0;
    }
    .entries {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .entry {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      padding: var(--space-2) var(--space-3);
      border-bottom: 1px solid var(--border);
    }
    .meta {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-2);
      color: var(--text-muted);
      font-size: var(--font-size-xs);
      font-variant-numeric: tabular-nums;
    }
    .outcome {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      color: var(--text);
      font-weight: 600;
    }
    .outcome.problem {
      color: var(--danger);
    }
    .target {
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }
    .gone {
      color: var(--text-muted);
      font-size: var(--font-size-xs);
    }
    .sql {
      display: -webkit-box;
      max-height: 4.5em;
      margin: 0;
      overflow: hidden;
      font-family: var(--font-mono);
      font-size: var(--font-size-xs);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
    }
    .no-sql {
      margin: 0;
      color: var(--text-muted);
      font-size: var(--font-size-xs);
      font-style: italic;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--space-1);
    }
    .loading {
      margin: var(--space-2) var(--space-3);
    }
    .more {
      margin: var(--space-2) var(--space-3);
    }
    .foot {
      padding: var(--space-2);
      border-top: 1px solid var(--border);
    }
  `,
})
export class QueryHistory implements OnInit {
  protected readonly store = inject(HistoryStore);
  private readonly tabs = inject(QueryTabsStore);
  private readonly connections = inject(ConnectionsStore);
  private readonly dialog = inject(AppDialog);
  protected readonly labels = PHASE_LABELS;
  protected readonly icons = PHASE_ICONS;
  protected readonly notice = signal<{ text: string; error?: boolean } | null>(null);

  ngOnInit(): void {
    this.store.start();
  }

  protected problem(e: HistoryEntry): boolean {
    return PROBLEMS.has(e.outcome);
  }

  protected describe(e: Parameters<typeof describeError>[0]): string {
    return describeError(e).title;
  }

  protected iso(ms: number): string {
    return new Date(ms).toISOString();
  }

  /** Time today, otherwise date and time. */
  protected when(ms: number): string {
    const d = new Date(ms);
    const today = new Date().toDateString() === d.toDateString();
    return today
      ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : d.toLocaleString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
  }

  protected duration(ms: number): string {
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
  }

  /** Short accessible description of an entry for its action buttons. */
  protected summary(e: HistoryEntry): string {
    const first = e.sql?.trim().split('\n')[0]?.slice(0, 60) ?? 'SQL not kept';
    return `${first}, ${e.profileName}, ${this.when(e.startedAtMs)}`;
  }

  /** Puts the SQL in a new tab on the same connection (if it still exists). Never runs it. */
  protected open(e: HistoryEntry): void {
    if (e.sql === null) return;
    const exists = this.connections.profiles().some((p) => p.id === e.profileId);
    const tab = this.tabs.openWith(e.sql, exists ? e.profileId : null);
    if (!exists) {
      this.tabs.addMessage(tab.id, {
        severity: 'info',
        title: 'Choose a connection',
        detail: `The statement ran on ${e.profileName}, which no longer exists.`,
      });
    }
    this.notice.set({ text: `Opened in ${tab.title}. It has not been run.` });
  }

  protected async copy(e: HistoryEntry): Promise<void> {
    if (e.sql === null) return;
    const ok = await copyText(e.sql);
    this.notice.set(
      ok ? { text: 'SQL copied.' } : { text: 'The clipboard is not available.', error: true },
    );
  }

  protected async remove(e: HistoryEntry): Promise<void> {
    const error = await this.store.delete(e.id);
    this.notice.set(
      error
        ? { text: `The entry was not deleted: ${describeError(error).title}.`, error: true }
        : { text: 'Entry deleted.' },
    );
  }

  protected async clearAll(): Promise<void> {
    const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
      label: 'Clear query history',
      data: {
        title: 'Clear query history',
        message: 'Every history entry, with its SQL text, is removed from this computer.',
        confirmLabel: 'Clear history',
        danger: true,
      },
    });
    if (!(await firstValueFrom(ref.closed))) return;
    const error = await this.store.clear();
    this.notice.set(
      error
        ? { text: `History was not cleared: ${describeError(error).title}.`, error: true }
        : { text: 'History cleared.' },
    );
  }
}
