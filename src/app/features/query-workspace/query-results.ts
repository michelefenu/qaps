import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
  OnInit,
  viewChild,
} from '@angular/core';
import { ResultsGrid } from '../results-grid/results-grid';
import { QueryRunsStore, ResultSink } from './query-runs.store';
import { isActive } from './query-state';

/**
 * One tab's result view (B13): its grid receives the tab's batches through the run
 * store, and statements without rows show their server summary instead. Every tab
 * keeps its own instance, so switching tabs never stalls or loses a stream. Grid
 * features (row cap, copy, export) are B15.
 */
@Component({
  selector: 'app-query-results',
  imports: [ResultsGrid],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-results-grid class="grid" [class.hidden]="!hasRows()" />
    @if (!hasRows()) {
      <p class="empty" [attr.aria-live]="'polite'">{{ placeholder() }}</p>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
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
  `,
})
export class QueryResults implements OnInit, OnDestroy {
  private readonly runs = inject(QueryRunsStore);
  private readonly grid = viewChild.required(ResultsGrid);
  readonly tabId = input.required<string>();

  private readonly run = computed(() => this.runs.runs()[this.tabId()] ?? null);
  protected readonly hasRows = computed(
    () => this.run()?.results.some((r) => r.columns.length > 0) ?? false,
  );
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

  private readonly sink: ResultSink = {
    setColumns: (columns) => this.grid().setColumns(columns),
    appendRows: (rows) => this.grid().appendRows(rows),
  };

  ngOnInit(): void {
    this.runs.attach(this.tabId(), this.sink);
  }

  ngOnDestroy(): void {
    this.runs.detach(this.tabId(), this.sink);
  }
}
