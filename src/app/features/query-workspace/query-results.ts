import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { copyText } from '../../core/clipboard';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { ExportIpc } from '../../core/ipc/export.ipc';
import { Button } from '../../shared/ui/button';
import { Skeleton } from '../../shared/ui/skeleton';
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
        <span class="loaded">{{ loadedLabel() }}</span>
        <button appButton size="sm" [disabled]="!grid().focused()" (click)="copyCell()">
          Copy cell
        </button>
        <button appButton size="sm" [disabled]="!grid().focused()" (click)="copyRow()">
          Copy row
        </button>
        <button
          appButton
          size="sm"
          [disabled]="grid().selectedCount() === 0"
          [title]="'Copy the selected rows (' + modKey + '+C)'"
          (click)="copySelected()"
        >
          Copy selected ({{ grid().selectedCount().toLocaleString('en-US') }})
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
      @if (rowSets() > 1) {
        <div class="banner subtle" role="status">
          This statement returned {{ rowSets() }} result sets with rows; the grid shows the last one
          (result set {{ shownSet() }}). Query info lists them all.
        </div>
      }
    }
    <app-results-grid class="grid" [class.hidden]="!hasRows()" [selectable]="true" />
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
  protected readonly grid = viewChild.required(ResultsGrid);
  readonly tabId = input.required<string>();
  /** Base for the export file name, e.g. the tab title. */
  readonly exportName = input('results');

  protected readonly modKey = isMac() ? '⌘' : 'Ctrl';
  private readonly run = computed(() => this.runs.runs()[this.tabId()] ?? null);
  protected readonly active = computed(() => isActive(this.run()?.phase ?? 'idle'));
  /** Result sets that had columns; the grid shows the last of them. */
  protected readonly rowSets = computed(
    () => this.run()?.results.filter((r) => r.columns.length > 0).length ?? 0,
  );
  protected readonly shownSet = computed(() => {
    const results = this.run()?.results ?? [];
    for (let i = results.length - 1; i >= 0; i--) if (results[i].columns.length > 0) return i + 1;
    return 0;
  });
  protected readonly hasRows = computed(() => this.rowSets() > 0);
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
    const n = this.run()?.rows ?? 0;
    return `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'} loaded`;
  });
  protected readonly placeholder = computed(() => {
    const run = this.run();
    if (!run || run.phase === 'idle') return 'Run a query to see results here.';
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
    reset: () => {
      this.feedback.set(null);
      return this.grid().setColumns([]);
    },
    // A result set without columns (an OK packet, e.g. the end of a CALL) keeps the
    // rows already shown.
    setColumns: (columns) =>
      columns.length > 0 ? this.grid().setColumns(columns) : Promise.resolve(),
    appendRows: (rows) => this.grid().appendRows(rows),
  };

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
    else if (this.grid().selectedCount() > 0) void this.copySelected();
    else void this.copyCell();
  }

  protected async copyCell(): Promise<void> {
    const focused = this.grid().focusedCell();
    if (!focused) return;
    const cell = focused.row[focused.column];
    // A single cell is copied bare: its raw value, or `NULL`.
    await this.copy(cellRaw(cell) ?? 'NULL', 'cell', countPartial([[cell]]));
  }

  protected async copyRow(): Promise<void> {
    const focused = this.grid().focusedCell();
    if (focused) await this.copy(toTsv([focused.row]), 'row', countPartial([focused.row]));
  }

  protected async copySelected(): Promise<void> {
    const rows = this.grid().selectedRows();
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
      const source = this.grid().source();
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
