import { DestroyRef, effect, inject, Injectable, signal } from '@angular/core';
import { AppError } from '../../core/errors/app-error';
import { CellValue, ColumnInfo } from '../../core/ipc/cell-value';
import { SessionInfo } from '../../core/ipc/explorer.ipc';
import { ExportStarted } from '../../core/ipc/export.ipc';
import { QueryIpc } from '../../core/ipc/query.ipc';
import { StreamEnd } from '../../core/ipc/row-stream';
import {
  breaksSession,
  IDLE,
  isActive,
  isStoppable,
  QueryEvent,
  QueryRun,
  reduce,
} from './query-state';
import { QueryTabsStore } from './query-tabs.store';
import { ResultLimitsStore } from '../results-grid/result-limits';

/** Where a tab's rows go (its results grid). Calls are made in stream order. */
export interface ResultSink {
  /** A new run starts: drop the previous run's rows. */
  reset(): Promise<void>;
  setColumns(columns: ColumnInfo[]): Promise<void>;
  /** Resolves once the rows are rendered; the batch's credit is returned then. */
  appendRows(rows: CellValue[][]): Promise<void>;
}

/** Drops rows when a tab has no grid attached, so the stream never stalls on it. */
const NULL_SINK: ResultSink = {
  reset: async () => undefined,
  setColumns: async () => undefined,
  appendRows: async () => undefined,
};

/** Live clock refresh while a statement runs. */
const TICK_MS = 100;

/** Upper bound between row-counter updates when requestAnimationFrame does not fire. */
const COUNTER_FALLBACK_MS = 250;

/**
 * Query execution per tab (B13, D022): the UX_SPEC §3 state machine fed by the stream,
 * Stop, and a clock for the elapsed time. Rows go straight to the tab's grid; this
 * store keeps only counters and summaries.
 */
@Injectable({ providedIn: 'root' })
export class QueryRunsStore {
  private readonly ipc = inject(QueryIpc);
  private readonly tabs = inject(QueryTabsStore);
  private readonly limits = inject(ResultLimitsStore);
  private readonly sinks = new Map<string, ResultSink>();

  readonly runs = signal<Record<string, QueryRun>>({});
  /** `performance.now()`, refreshed while any statement is active. */
  readonly now = signal(performance.now());

  constructor() {
    let timer: ReturnType<typeof setInterval> | null = null;
    effect(() => {
      const active = Object.values(this.runs()).some((r) => isActive(r.phase));
      if (active && timer === null) {
        timer = setInterval(() => this.now.set(performance.now()), TICK_MS);
      } else if (!active && timer !== null) {
        clearInterval(timer);
        timer = null;
        this.now.set(performance.now());
      }
    });
    inject(DestroyRef).onDestroy(() => timer !== null && clearInterval(timer));
  }

  get(tabId: string): QueryRun {
    return this.runs()[tabId] ?? IDLE;
  }

  /** Live while running (UI clock), then Rust's monotonic duration. */
  elapsedMs(tabId: string): number {
    const run = this.get(tabId);
    if (run.elapsedMs !== null) return run.elapsedMs;
    return run.startedAt === null ? 0 : Math.max(0, this.now() - run.startedAt);
  }

  attach(tabId: string, sink: ResultSink): void {
    this.sinks.set(tabId, sink);
  }

  detach(tabId: string, sink: ResultSink): void {
    if (this.sinks.get(tabId) === sink) this.sinks.delete(tabId);
  }

  /** Run pressed: the tab's session is being prepared. `false` if one is already active. */
  begin(tabId: string): boolean {
    if (isActive(this.get(tabId).phase)) return false;
    this.dispatch(tabId, { type: 'connect' });
    return true;
  }

  /** The session could not be opened; nothing ran. */
  reject(tabId: string, error: AppError): void {
    this.dispatch(tabId, { type: 'rejected', error });
  }

  /**
   * Sends the statement once and follows it to its end. Resolves with the final state;
   * never rejects (failures are states) and never re-sends, whatever the outcome.
   * `confirmed`: the user confirmed this run of a protected profile. `file`: run to
   * file (B28), every row goes into that export and the grid stays empty.
   */
  async start(
    tabId: string,
    session: SessionInfo,
    sql: string,
    confirmed = false,
    file?: ExportStarted,
  ): Promise<QueryRun> {
    this.dispatch(tabId, { type: 'ready', toFile: file?.fileName });
    const grid = this.sinks.get(tabId) ?? NULL_SINK;
    const sink = file ? NULL_SINK : grid;
    // One chain per run keeps grid calls in stream order (columns before their rows).
    let chain: Promise<void> = grid.reset();
    const serial = (task: () => Promise<void>) => (chain = chain.then(task));
    // The row counter enters state once per frame, not per batch: every `runs()` reader
    // (tab badges, status, toolbar) recomputes on each update. Any other message flushes
    // it first, so state order and the final count stay exact.
    let counter: { seq: number; rowsTotal: number } | null = null;
    let frame: number | null = null;
    let fallback: ReturnType<typeof setTimeout> | null = null;
    const flushCounter = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (fallback !== null) clearTimeout(fallback);
      frame = fallback = null;
      if (!counter) return;
      const { seq, rowsTotal } = counter;
      counter = null;
      this.dispatch(tabId, {
        type: 'message',
        message: { kind: 'batch', seq, rows: [], rowsTotal },
        at: performance.now(),
      });
    };
    let end: StreamEnd;
    try {
      const { consumer } = await this.ipc.start(
        session.sessionId,
        session.profileId,
        sql,
        {
          onMessage: (message) => {
            flushCounter();
            if (message.kind === 'schemaChanged') this.tabs.noteSchema(tabId, message.schema);
            if (message.kind === 'transaction') this.tabs.noteTransaction(tabId, message.open);
            this.dispatch(tabId, { type: 'message', message, at: performance.now() });
          },
          onColumns: (_index, columns) => void serial(() => sink.setColumns(columns)),
          onBatch: (rows, seq, rowsTotal) => {
            // Only the counter enters state; the rows themselves go to the grid.
            counter = { seq, rowsTotal };
            if (frame === null) {
              frame = requestAnimationFrame(flushCounter);
              // Frames stop in a hidden window; the counter still moves.
              fallback = setTimeout(flushCounter, COUNTER_FALLBACK_MS);
            }
            return serial(() => sink.appendRows(rows));
          },
        },
        confirmed,
        this.limits.streamLimits(),
        file?.exportId,
      );
      end = await consumer.done;
    } catch (err) {
      flushCounter();
      const run = this.get(tabId);
      if (run.phase === 'ready') {
        // query_start refused (validation, busy or stale session): nothing ran.
        this.reject(tabId, err as AppError);
      } else {
        // The stream broke on our side after the statement was sent.
        this.dispatch(tabId, {
          type: 'message',
          at: performance.now(),
          message: {
            kind: 'ended',
            outcome: 'outcome_unknown',
            rows: run.rows,
            batches: 0,
            bytes: 0,
            elapsedMs: Math.round(performance.now() - (run.startedAt ?? performance.now())),
            error: err as AppError,
          },
        });
      }
      return this.get(tabId);
    }
    if (breaksSession({ phase: end.outcome, cancel: end.cancel ?? null })) {
      this.tabs.discardSession(tabId, end.error ?? (this.get(tabId).error as AppError));
    }
    return this.get(tabId);
  }

  /** Stop: shows `cancellation_requested` at once; the outcome comes from the backend. */
  async stop(tabId: string): Promise<void> {
    const run = this.get(tabId);
    if (!isStoppable(run.phase) || !run.queryId) return;
    this.dispatch(tabId, { type: 'stop' });
    // A `false` means the query already ended; its `ended` message settles the state.
    await this.ipc.cancel(run.queryId).catch(() => false);
  }

  /** Tab closed: stop what runs there and drop its state. */
  forget(tabId: string): void {
    void this.stop(tabId);
    this.sinks.delete(tabId);
    this.runs.update((runs) => {
      const rest = { ...runs };
      delete rest[tabId];
      return rest;
    });
  }

  private dispatch(tabId: string, event: QueryEvent): void {
    // Late messages for a closed tab are dropped.
    if (!this.tabs.tabs().some((t) => t.id === tabId)) return;
    this.runs.update((runs) => ({ ...runs, [tabId]: reduce(runs[tabId] ?? IDLE, event) }));
  }
}
