import { CellValue } from './cell-value';
import { RowStreamConsumer, StreamMessage } from './row-stream';

const row = (n: number): CellValue[] => [{ t: 'int', v: n }];

describe('RowStreamConsumer', () => {
  it('acks each batch only after its handler resolves, in order', async () => {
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
      { kind: 'columns', resultIndex: 0, columns: [] },
      { kind: 'batch', seq: 0, rows: [row(1)] },
      { kind: 'batch', seq: 1, rows: [row(2)] },
      { kind: 'finished', rows: 2, batches: 2, bytes: 10, elapsedMs: 1 },
    ];
    messages.forEach((m) => consumer.handle(m));

    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['render 0']);
    release();
    const summary = await consumer.done;
    expect(summary.rows).toBe(2);
    expect(events).toEqual(['render 0', 'ack 7/0', 'render 1', 'ack 7/1']);
  });

  it('rejects done on a failed message', async () => {
    const consumer = new RowStreamConsumer({ onBatch: () => undefined }, async () => true);
    consumer.handle({ kind: 'started', streamId: 1 });
    consumer.handle({ kind: 'failed', message: 'boom' });
    await expect(consumer.done).rejects.toThrow('boom');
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
    consumer.handle({ kind: 'batch', seq: 0, rows: [] });
    await expect(consumer.done).rejects.toThrow('render failed');
  });
});
