import { Injectable } from '@angular/core';
import { Channel, invoke } from '@tauri-apps/api/core';
import { AppError } from '../errors/app-error';
import { CellValue, ColumnInfo } from './cell-value';

/** Mirrors `streaming::Outcome` (UX_SPEC §3 terminal states, D022). */
export type Outcome =
  'succeeded' | 'failed' | 'cancelled' | 'timed_out' | 'disconnected' | 'outcome_unknown';

export type CancelReason = 'stop' | 'deadline';

/** Which result cap was reached (`streaming::CapReason`, D024). */
export type CapReason = 'rows' | 'bytes';

export interface CancelSummary {
  reason: CancelReason;
  status: 'confirmed' | 'unconfirmed' | 'failed';
  latencyMs?: number;
  error?: AppError;
}

/** Where a run-to-file result went (`streaming::ExportOutcome`, B28). */
export interface ExportOutcome {
  fileName: string;
  rows: number;
  bytes: number;
  /** Moved into place: only after the statement succeeded. */
  committed: boolean;
  /** Writing the file failed (disk full, permissions…). */
  error?: AppError;
}

export interface ServerWarning {
  level: string;
  code: number;
  message: string;
}

/** Mirrors `streaming::StreamMessage` in src-tauri (D009, D022). */
export type StreamMessage =
  | { kind: 'started'; streamId: number; queryId?: string }
  | { kind: 'columns'; resultIndex: number; columns: ColumnInfo[]; elapsedMs: number }
  | { kind: 'batch'; seq: number; rows: CellValue[][]; rowsTotal: number }
  | {
      kind: 'resultEnd';
      resultIndex: number;
      affectedRows: number;
      warnings: number;
      lastInsertId?: number;
      elapsedMs: number;
    }
  | { kind: 'warnings'; items: ServerWarning[]; truncated: boolean }
  | {
      kind: 'truncated';
      reason: CapReason;
      rowsRetained: number;
      bytesRetained: number;
      maxRows: number;
      maxBytes: number;
    }
  | { kind: 'discarding'; rowsDiscarded: number }
  /** Run to file (B28): rows written so far. */
  | { kind: 'exportProgress'; rows: number; bytes: number }
  /** After each statement: whether the session holds an open transaction (B26). */
  | { kind: 'transaction'; open: boolean }
  /** After a typed `USE`: the session's schema now (B21). */
  | { kind: 'schemaChanged'; schema: string | null }
  | { kind: 'cancelRequested'; reason: CancelReason; elapsedMs: number }
  | { kind: 'cancelFailed'; reason: CancelReason; error: AppError }
  | {
      kind: 'ended';
      outcome: Outcome;
      rows: number;
      /** Rows read past the result cap and dropped (D024); absent from older streams. */
      rowsDiscarded?: number;
      batches: number;
      bytes: number;
      elapsedMs: number;
      error?: AppError;
      cancel?: CancelSummary;
      /** Run to file (B28): what became of the file. */
      export?: ExportOutcome;
    };

export type StreamEnd = Extract<StreamMessage, { kind: 'ended' }>;

/** For streams that must succeed (benchmarks): throws on any other outcome. */
export function expectSucceeded(end: StreamEnd): StreamEnd {
  if (end.outcome !== 'succeeded') {
    throw new Error(`stream ended ${end.outcome}: ${end.error?.summary ?? ''}`);
  }
  return end;
}

export interface RowStreamHandlers {
  /** Every message except batches, in order (state machines listen here). */
  onMessage?(message: Exclude<StreamMessage, { kind: 'batch' }>): void;
  onColumns?(resultIndex: number, columns: ColumnInfo[]): void;
  /** The batch's credit is returned once this resolves, so slow rendering pauses the backend. */
  onBatch(rows: CellValue[][], seq: number, rowsTotal: number): void | Promise<void>;
  onResultEnd?(resultIndex: number, affectedRows: number, warnings: number): void;
}

export type AckFn = (streamId: number, seq: number) => Promise<unknown>;

/**
 * Dispatches stream messages to handlers in order. A batch handler may finish later
 * (e.g. on the next animation frame); its credit is acked when it does, while later
 * batches are already being handed over, so throughput is bounded by the credits and
 * not by one batch per frame. `done` resolves with the `ended` message, whatever its
 * outcome, once every batch handler and ack has completed; it rejects only when the
 * stream itself breaks (a handler throws). Transport-free so it can be unit tested.
 */
export class RowStreamConsumer {
  streamId: number | null = null;
  readonly done: Promise<StreamEnd>;

  private readonly inFlight = new Set<Promise<void>>();
  private settled = false;
  private resolveDone!: (end: StreamEnd) => void;
  private rejectDone!: (error: Error) => void;

  constructor(
    private readonly handlers: RowStreamHandlers,
    private readonly ack: AckFn,
  ) {
    this.done = new Promise((resolve, reject) => {
      this.resolveDone = resolve;
      this.rejectDone = reject;
    });
  }

  handle(message: StreamMessage): void {
    if (this.settled) return;
    try {
      this.process(message);
    } catch (err) {
      this.fail(err);
    }
  }

  private process(message: StreamMessage): void {
    if (message.kind !== 'batch' && message.kind !== 'ended') this.handlers.onMessage?.(message);
    switch (message.kind) {
      case 'started':
        this.streamId = message.streamId;
        return;
      case 'columns':
        this.handlers.onColumns?.(message.resultIndex, message.columns);
        return;
      case 'batch': {
        const streamId = this.streamId;
        if (streamId === null) throw new Error('batch before started');
        const task = Promise.resolve(
          this.handlers.onBatch(message.rows, message.seq, message.rowsTotal),
        )
          .then(() => this.ack(streamId, message.seq))
          .then(
            () => void this.inFlight.delete(task),
            (err: unknown) => this.fail(err),
          );
        this.inFlight.add(task);
        return;
      }
      case 'resultEnd':
        this.handlers.onResultEnd?.(message.resultIndex, message.affectedRows, message.warnings);
        return;
      case 'ended':
        // Deliver `ended` only after every row before it was rendered and acked.
        void Promise.all(this.inFlight).then(() => {
          if (this.settled) return;
          this.settled = true;
          this.handlers.onMessage?.(message);
          this.resolveDone(message);
        });
        return;
      default:
        return;
    }
  }

  private fail(err: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.rejectDone(err instanceof Error ? err : new Error(String(err)));
  }
}

/** Typed client for row-stream commands. */
@Injectable({ providedIn: 'root' })
export class RowStreamIpc {
  /** Creates a channel wired to a consumer; pass `channel` as the command's `onEvent`. */
  open(handlers: RowStreamHandlers): {
    channel: Channel<StreamMessage>;
    consumer: RowStreamConsumer;
  } {
    const consumer = new RowStreamConsumer(handlers, (streamId, seq) =>
      invoke<boolean>('stream_ack', { streamId, seq }),
    );
    const channel = new Channel<StreamMessage>();
    channel.onmessage = (message) => consumer.handle(message);
    return { channel, consumer };
  }

  cancel(streamId: number): Promise<boolean> {
    return invoke<boolean>('stream_cancel', { streamId });
  }
}
