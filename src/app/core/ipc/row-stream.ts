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
 * Applies stream messages strictly in order and acks each batch after its handler
 * finished. Transport-free so it can be unit tested.
 */
export class RowStreamConsumer {
  streamId: number | null = null;
  readonly done: Promise<StreamSummary>;

  private chain: Promise<void> = Promise.resolve();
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
    this.chain = this.chain
      .then(() => this.process(message))
      .catch((err: unknown) =>
        this.rejectDone(err instanceof Error ? err : new Error(String(err))),
      );
  }

  private async process(message: StreamMessage): Promise<void> {
    switch (message.kind) {
      case 'started':
        this.streamId = message.streamId;
        return;
      case 'columns':
        this.handlers.onColumns?.(message.resultIndex, message.columns);
        return;
      case 'batch':
        await this.handlers.onBatch(message.rows, message.seq);
        if (this.streamId === null) throw new Error('batch before started');
        await this.ack(this.streamId, message.seq);
        return;
      case 'resultEnd':
        this.handlers.onResultEnd?.(message.resultIndex, message.affectedRows, message.warnings);
        return;
      case 'finished':
        this.resolveDone(message);
        return;
      case 'failed':
        this.rejectDone(new Error(message.message));
        return;
    }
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
