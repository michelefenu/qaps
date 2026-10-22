import { CellValue } from './cell-value';
import { RowStreamConsumer, StreamMessage } from './row-stream';

const row = (n: number): CellValue[] => [{ t: 'int', v: n }];

describe('RowStreamConsumer', () => {
  it('acks each batch after its handler resolves without blocking later batches', async () => {
    const events: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const consumer = new RowStreamConsumer(
      {
        onBatch: async (_rows, seq) => {
          events.push(`render ${seq}`);
          if (seq === 0) await slow;
        },
      },
      async (streamId, seq) => {
        events.push(`ack ${streamId}/${seq}`);
      },
    );

    const messages: StreamMessage[] = [
      { kind: 'started', streamId: 7 },
      { kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 0 },
      { kind: 'batch', seq: 0, rows: [row(1)], rowsTotal: 1 },
      { kind: 'batch', seq: 1, rows: [row(2)], rowsTotal: 2 },
      { kind: 'ended', outcome: 'succeeded', rows: 2, batches: 2, bytes: 10, elapsedMs: 1 },
    ];
    messages.forEach((m) => consumer.handle(m));

    await new Promise((r) => setTimeout(r, 0));
    // Batch 1 was handed over and acked while batch 0 is still rendering; done waits.
    expect(events).toEqual(['render 0', 'render 1', 'ack 7/1']);
    let finished = false;
    void consumer.done.then(() => (finished = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(finished).toBe(false);
    release();
    const summary = await consumer.done;
    expect(summary.rows).toBe(2);
    expect(events).toEqual(['render 0', 'render 1', 'ack 7/1', 'ack 7/0']);
  });

  it('resolves done with a failed ended message and reports messages in order', async () => {
    const seen: string[] = [];
    const consumer = new RowStreamConsumer(
      { onBatch: () => undefined, onMessage: (m) => seen.push(m.kind) },
      async () => true,
    );
    const error = { category: 'sql', summary: 's', phase: 'execute', retrySafety: 'safe' } as const;
    consumer.handle({ kind: 'started', streamId: 1, queryId: 'q' });
    consumer.handle({ kind: 'cancelRequested', reason: 'stop', elapsedMs: 3 });
    consumer.handle({
      kind: 'ended',
      outcome: 'failed',
      rows: 0,
      batches: 0,
      bytes: 0,
      elapsedMs: 5,
      error,
    });
    const end = await consumer.done;
    expect(end.outcome).toBe('failed');
    expect(end.error).toBe(error);
    expect(seen).toEqual(['started', 'cancelRequested', 'ended']);
    consumer.handle({ kind: 'started', streamId: 2 });
    expect(seen.length).toBe(3);
  });

  it('rejects done when a batch handler throws', async () => {
    const consumer = new RowStreamConsumer(
      {
        onBatch: () => {
          throw new Error('render failed');
        },
      },
      async () => true,
    );
    consumer.handle({ kind: 'started', streamId: 1 });
    consumer.handle({ kind: 'batch', seq: 0, rows: [], rowsTotal: 0 });
    await expect(consumer.done).rejects.toThrow('render failed');
  });
});
