import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  OnDestroy,
  OnInit,
  signal,
  viewChildren,
} from '@angular/core';
import { copyText } from '../../core/clipboard';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { ExportIpc } from '../../core/ipc/export.ipc';
import { Button } from '../../shared/ui/button';
import { Skeleton } from '../../shared/ui/skeleton';
import { ColumnInfo } from '../../core/ipc/cell-value';
import { cellRaw } from '../results-grid/cell-display';
import { countPartial, toTsv, writeCsv } from '../results-grid/copy-export';
import { ResultsGrid } from '../results-grid/results-grid';
import { QueryRunsStore, ResultSink } from './query-runs.store';
import { describeTruncation, isActive } from './query-state';

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * One tab's result view (B13, B15): its grid receives the tab's batches through the
 * run store, and statements without rows show their server summary instead. Every tab
 * keeps its own instance, so switching tabs never stalls or loses a stream. Copy and
 * CSV export use the raw values of the loaded rows; a capped result says so in a
 * banner that stays until the next run (UX_SPEC §5, D024).
 */
@Component({
  selector: 'app-query-results',
  imports: [ResultsGrid, Button, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(keydown)': 'onKeydown($event)' },
  template: `
    @if (hasRows()) {
      <div class="bar" role="toolbar" aria-label="Result actions">
        @if (sets().length > 1) {
          <!-- B24: one grid per result set; arrows move between them (ARIA tabs). -->
          <div class="sets" role="tablist" aria-label="Result sets">
            @for (set of sets(); track set.index; let i = $index) {
              <button
                type="button"
                role="tab"
                class="set"
                [class.selected]="i === shown()"
                [attr.aria-selected]="i === shown()"
                [tabindex]="i === shown() ? 0 : -1"
                (click)="show(i)"
                (keydown)="onSetKeydown($event, i)"
              >
                Result {{ i + 1 }}
              </button>
            }
          </div>
        }
        <span class="loaded">{{ loadedLabel() }}</span>
        <button appButton size="sm" [disabled]="!grid()?.focused()" (click)="copyCell()">
          Copy cell
        </button>
        <button appButton size="sm" [disabled]="!grid()?.focused()" (click)="copyRow()">
          Copy row
        </button>
        <button
          appButton
          size="sm"
          [disabled]="(grid()?.selectedCount() ?? 0) === 0"
          [title]="'Copy the selected rows (' + modKey + '+C)'"
          (click)="copySelected()"
        >
          Copy selected ({{ (grid()?.selectedCount() ?? 0).toLocaleString('en-US') }})
        </button>
        <span class="spacer"></span>
        <button
          appButton
          size="sm"
          [disabled]="active() || exporting()"
          title="Save the loaded rows as a CSV file"
          (click)="exportCsv()"
        >
          {{ exporting() ? 'Exporting…' : 'Export loaded rows (CSV)…' }}
        </button>
      </div>
      @if (truncation(); as t) {
        <div class="banner" role="status">
          <strong>Results truncated:</strong> {{ truncationText() }}. Copy and CSV export cover the
          loaded rows only. Change the limits in Settings.
        </div>
      }
    }
    @for (set of sets(); track set.index; let i = $index) {
      <app-results-grid
        class="grid"
        [class.hidden]="i !== shown()"
        [selectable]="true"
        [attr.aria-label]="sets().length > 1 ? 'Result ' + (i + 1) : null"
      />
    }
    @if (!hasRows()) {
      <p class="empty">{{ placeholder() }}</p>
      @if (active()) {
        <app-skeleton class="waiting" [lines]="5" />
      }
    }
    @if (hasRows()) {
      <p class="feedback" aria-live="polite" [class.error]="feedback()?.error">
        {{ feedback()?.text ?? '' }}
      </p>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2);
      padding: var(--space-1) var(--space-2);
      border-bottom: 1px solid var(--border);
      background: var(--surface-2);
    }
    .loaded {
      margin-right: var(--space-2);
      color: var(--text-muted);
      font-size: var(--font-size-sm);
      font-variant-numeric: tabular-nums;
    }
    .spacer {
      flex: 1;
    }
    .banner {
      min-width: 0;
      overflow-wrap: anywhere;
      padding: var(--space-2) var(--space-3);
      border-bottom: 1px solid var(--border);
      border-left: 3px solid var(--danger);
      font-size: var(--font-size-sm);
    }
    .banner.subtle {
      border-left-color: var(--accent);
      color: var(--text-muted);
    }
    .grid {
      flex: 1;
    }
    .sets {
      display: inline-flex;
      gap: 2px;
      margin-right: var(--space-2);
    }
    .set {
      padding: 2px var(--space-2);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface-1);
      color: var(--text);
      font: inherit;
      font-size: var(--font-size-sm);
      cursor: pointer;
    }
    .set.selected {
      border-color: var(--accent);
      background: var(--accent-soft);
    }
    .hidden {
      display: none;
    }
    .empty {
      margin: var(--space-4);
      color: var(--text-muted);
    }
    .waiting {
      margin: 0 var(--space-4);
      max-width: 640px;
    }
    .feedback {
      min-height: 1.5em;
      margin: 0;
      padding: 2px var(--space-2);
      border-top: 1px solid var(--border);
      color: var(--text-muted);
      font-size: var(--font-size-xs);
    }
    .feedback.error {
      color: var(--danger);
    }
  `,
})
export class QueryResults implements OnInit, OnDestroy {
  private readonly runs = inject(QueryRunsStore);
  private readonly exports = inject(ExportIpc);
  private readonly grids = viewChildren(ResultsGrid);
  /** Result sets with columns, in arrival order (B24); each has its own grid. */
  protected readonly sets = signal<{ index: number; columns: ColumnInfo[] }[]>([]);
  /** The set on screen; the newest one while a statement streams. */
  protected readonly shown = signal(0);
  protected readonly grid = computed(() => this.grids()[this.shown()] ?? null);
  /** The grid receiving rows (the newest set). */
  private current: ResultsGrid | null = null;
  private nextSet = 0;
  private gridWaiters: (() => void)[] = [];
  readonly tabId = input.required<string>();
  /** Base for the export file name, e.g. the tab title. */
  readonly exportName = input('results');

  protected readonly modKey = isMac() ? '⌘' : 'Ctrl';
  private readonly run = computed(() => this.runs.runs()[this.tabId()] ?? null);
  protected readonly active = computed(() => isActive(this.run()?.phase ?? 'idle'));
  protected readonly hasRows = computed(() => this.sets().length > 0);
  protected readonly truncation = computed(() => this.run()?.truncation ?? null);
  protected readonly truncationText = computed(() => {
    const t = this.truncation();
    if (!t) return '';
    const text = describeTruncation(t);
    return (
      text.charAt(0).toUpperCase() +
      text.slice(1) +
      (this.active() ? ' (still reading the rest of the result)' : '')
    );
  });
  protected readonly loadedLabel = computed(() => {
    const n = this.grid()?.loaded() ?? 0;
    const label = `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'} loaded`;
    return this.sets().length > 1 ? `${label} in result ${this.shown() + 1}` : label;
  });
  protected readonly placeholder = computed(() => {
    const run = this.run();
    if (!run || run.phase === 'idle') return 'Run a query to see results here.';
    if (run.toFile) {
      return isActive(run.phase)
        ? `Writing rows to ${run.toFile}… ${run.rows.toLocaleString('en-US')} so far.`
        : 'The rows went to a file. See Messages for details.';
    }
    if (isActive(run.phase)) return 'Waiting for the server…';
    if (run.phase === 'succeeded') {
      const last = run.results[run.results.length - 1];
      const n = last?.affectedRows ?? 0;
      return `The statement returned no rows · ${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'} affected.`;
    }
    return 'No results. See Messages for details.';
  });
  protected readonly exporting = signal(false);
  protected readonly feedback = signal<{ text: string; error?: boolean } | null>(null);

  private readonly sink: ResultSink = {
    reset: async () => {
      this.feedback.set(null);
      this.sets.set([]);
      this.shown.set(0);
      this.current = null;
    },
    // A result set without columns (an OK packet, e.g. the end of a CALL) adds nothing.
    setColumns: async (columns) => {
      if (columns.length === 0) return;
      const position = this.sets().length;
      this.sets.update((sets) => [...sets, { index: this.nextSet++, columns }]);
      this.shown.set(position);
      const grid = await this.gridAt(position);
      this.current = grid;
      await grid.setColumns(columns);
    },
    appendRows: async (rows) => {
      await this.current?.appendRows(rows);
    },
  };

  constructor() {
    // Grids are created by the template after a set is added; wake whoever waits.
    effect(() => {
      this.grids();
      const waiters = this.gridWaiters;
      this.gridWaiters = [];
      waiters.forEach((wake) => wake());
    });
  }

  /** The grid for set `position`, once the template has rendered it. */
  private async gridAt(position: number): Promise<ResultsGrid> {
    while (!this.grids()[position]) {
      await new Promise<void>((wake) => this.gridWaiters.push(wake));
    }
    return this.grids()[position];
  }

  protected show(position: number): void {
    if (position >= 0 && position < this.sets().length) this.shown.set(position);
  }

  /** Left/Right/Home/End move between result sets (automatic activation). */
  protected onSetKeydown(event: KeyboardEvent, position: number): void {
    const last = this.sets().length - 1;
    const next =
      event.key === 'ArrowRight'
        ? Math.min(last, position + 1)
        : event.key === 'ArrowLeft'
          ? Math.max(0, position - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    this.show(next);
    const tabs = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll('button');
    (tabs?.[next] as HTMLElement | undefined)?.focus();
  }

  ngOnInit(): void {
    this.runs.attach(this.tabId(), this.sink);
  }

  ngOnDestroy(): void {
    this.runs.detach(this.tabId(), this.sink);
  }

  /** Ctrl/Cmd+C in the grid: the selected rows, else the focused cell. */
  protected onKeydown(event: KeyboardEvent): void {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    if (!mod || event.key.toLowerCase() !== 'c' || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('app-results-grid')) return;
    event.preventDefault();
    if (event.shiftKey) void this.copyRow();
    else if ((this.grid()?.selectedCount() ?? 0) > 0) void this.copySelected();
    else void this.copyCell();
  }

  protected async copyCell(): Promise<void> {
    const focused = this.grid()?.focusedCell();
    if (!focused) return;
    const cell = focused.row[focused.column];
    // A single cell is copied bare: its raw value, or `NULL`.
    await this.copy(cellRaw(cell) ?? 'NULL', 'cell', countPartial([[cell]]));
  }

  protected async copyRow(): Promise<void> {
    const focused = this.grid()?.focusedCell();
    if (focused) await this.copy(toTsv([focused.row]), 'row', countPartial([focused.row]));
  }

  protected async copySelected(): Promise<void> {
    const rows = this.grid()?.selectedRows() ?? [];
    if (rows.length === 0) return;
    const what = rows.length === 1 ? 'row' : `${rows.length.toLocaleString('en-US')} rows`;
    await this.copy(toTsv(rows), what, countPartial(rows));
  }

  /** Exports the loaded rows through the save dialog; nothing is written on cancel. */
  protected async exportCsv(): Promise<void> {
    if (this.exporting() || this.active()) return;
    this.exporting.set(true);
    let exportId: string | null = null;
    try {
      const started = await this.exports.begin(this.exportName().replace(/\.sql$/i, ''));
      if (!started) return;
      exportId = started.exportId;
      const id = exportId;
      const grid = this.grid();
      if (!grid) return;
      const source = grid.source();
      const { rows, partialCells } = await writeCsv(
        source,
        (chunk) => this.exports.write(id, chunk),
        (done) => this.feedback.set({ text: `Exporting… ${done.toLocaleString('en-US')} rows` }),
      );
      const bytes = await this.exports.finish(id, true);
      exportId = null;
      const notes = [
        this.truncation()
          ? 'The result was truncated, so the file holds only the loaded rows.'
          : '',
        partialCells > 0
          ? `${partialCells.toLocaleString('en-US')} cells hold only their preview (binary data or text over 8 KiB).`
          : '',
      ].filter(Boolean);
      this.feedback.set({
        text:
          `Exported ${rows.toLocaleString('en-US')} loaded rows to ${started.fileName} (${formatBytes(bytes)}). ` +
          notes.join(' '),
      });
    } catch (err) {
      if (exportId) await this.exports.finish(exportId, false).catch(() => 0);
      this.feedback.set({
        text: `Export failed: ${describeError(err as AppError).title}. No file was written.`,
        error: true,
      });
    } finally {
      this.exporting.set(false);
    }
  }

  private async copy(text: string, what: string, partialCells: number): Promise<void> {
    const ok = await copyText(text);
    this.feedback.set(
      ok
        ? {
            text:
              `Copied ${what}.` +
              (partialCells > 0
                ? ` ${partialCells.toLocaleString('en-US')} ${partialCells === 1 ? 'cell holds' : 'cells hold'} only a preview (binary data or text over 8 KiB).`
                : ''),
          }
        : { text: 'The clipboard is not available.', error: true },
    );
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}
