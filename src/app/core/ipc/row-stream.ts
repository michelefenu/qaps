import { Injectable } from '@angular/core';
import { Channel, invoke } from '@tauri-apps/api/core';
import { CellValue, ColumnInfo } from './cell-value';

/** Mirrors `streaming::StreamMessage` in src-tauri. */
export type StreamMessage =
  | { kind: 'started'; streamId: number }
  | { kind: 'columns'; resultIndex: number; columns: ColumnInfo[] }
  | { kind: 'batch'; seq: number; rows: CellValue[][] }
  | { kind: 'resultEnd'; resultIndex: number; affectedRows: number; warnings: number }
  | { kind: 'finished'; rows: number; batches: number; bytes: number; elapsedMs: number }
  | { kind: 'failed'; message: string };

export type StreamSummary = Extract<StreamMessage, { kind: 'finished' }>;

export interface RowStreamHandlers {
  onColumns?(resultIndex: number, columns: ColumnInfo[]): void;
  /** The batch's credit is returned once this resolves, so slow rendering pauses the backend. */
  onBatch(rows: CellValue[][], seq: number): void | Promise<void>;
  onResultEnd?(resultIndex: number, affectedRows: number, warnings: number): void;
}

export type AckFn = (streamId: number, seq: number) => Promise<unknown>;

/**
 * Dispatches stream messages to handlers in order. A batch handler may finish later
 * (e.g. on the next animation frame); its credit is acked when it does, while later
 * batches are already being handed over, so throughput is bounded by the credits and
 * not by one batch per frame. `done` resolves after `finished` and once every batch
 * handler and ack has completed. Transport-free so it can be unit tested.
 */
export class RowStreamConsumer {
  streamId: number | null = null;
  readonly done: Promise<StreamSummary>;

  private readonly inFlight = new Set<Promise<void>>();
  private settled = false;
  private resolveDone!: (summary: StreamSummary) => void;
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
        const task = Promise.resolve(this.handlers.onBatch(message.rows, message.seq))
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
      case 'finished':
        void Promise.all(this.inFlight).then(() => {
          if (!this.settled) {
            this.settled = true;
            this.resolveDone(message);
          }
        });
        return;
      case 'failed':
        this.fail(new Error(message.message));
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
