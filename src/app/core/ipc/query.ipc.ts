import { Injectable } from '@angular/core';
import { Channel, invoke } from '@tauri-apps/api/core';
import { toAppError } from '../errors/app-error';
import { RowStreamConsumer, RowStreamHandlers, StreamMessage } from './row-stream';

/** Mirrors `commands::query::StartedQuery` (D022). */
export interface StartedQuery {
  queryId: string;
  streamId: number;
}

/** Mirrors `commands::query::RunningQuery` (B18). */
export interface RunningQuery {
  queryId: string;
  sessionId: string;
  profileId: string;
  startedAtMs: number;
}

/** Mirrors `streaming::StreamLimits`; omitted fields take the backend's defaults. */
export interface StreamLimits {
  batchRows: number;
  batchBytes: number;
  credits: number;
  maxRows: number;
  maxBytes: number;
}

/** Typed client for `commands::query`. Rejections are always `AppError`s. */
@Injectable({ providedIn: 'root' })
export class QueryIpc {
  /**
   * Starts one statement on the tab's session. Progress goes to `handlers`; the
   * consumer's `done` resolves with the terminal `ended` message. `confirmed` says the
   * user confirmed this run; a protected profile's statement is refused without it.
   * `limits` overrides `StreamLimits` fields, e.g. the result cap (D024). `exportId`
   * (from `ExportIpc.begin`) writes every row into that file instead of the stream (B28).
   */
  async start(
    sessionId: string,
    profileId: string,
    sql: string,
    handlers: RowStreamHandlers,
    confirmed = false,
    limits?: Partial<StreamLimits>,
    exportId?: string,
  ): Promise<{ started: StartedQuery; consumer: RowStreamConsumer }> {
    const consumer = new RowStreamConsumer(handlers, (streamId, seq) =>
      invoke<boolean>('stream_ack', { streamId, seq }),
    );
    const channel = new Channel<StreamMessage>();
    channel.onmessage = (message) => consumer.handle(message);
    try {
      const started = await invoke<StartedQuery>('query_start', {
        sessionId,
        profileId,
        sql,
        confirmed,
        limits,
        exportId,
        onEvent: channel,
      });
      return { started, consumer };
    } catch (err) {
      throw toAppError(err, 'execute');
    }
  }

  /**
   * A new page started (B18): closes the previous page's idle sessions and lists the
   * statements still running on its other sessions.
   */
  async rendererReset(): Promise<RunningQuery[]> {
    try {
      return await invoke<RunningQuery[]>('renderer_reset');
    } catch (err) {
      throw toAppError(err, 'execute');
    }
  }

  async listRunning(): Promise<RunningQuery[]> {
    try {
      return await invoke<RunningQuery[]>('query_list_running');
    } catch (err) {
      throw toAppError(err, 'execute');
    }
  }

  /** Requests Stop; the outcome arrives on the query's stream. */
  async cancel(queryId: string): Promise<boolean> {
    try {
      return await invoke<boolean>('query_cancel', { queryId });
    } catch (err) {
      throw toAppError(err, 'cancel');
    }
  }
}
