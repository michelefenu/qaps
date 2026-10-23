import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionInfo } from '../../core/ipc/explorer.ipc';
import { QueryIpc } from '../../core/ipc/query.ipc';
import { RowStreamConsumer, RowStreamHandlers, StreamMessage } from '../../core/ipc/row-stream';
import { QueryRunsStore } from './query-runs.store';
import { QueryTabsStore } from './query-tabs.store';

const session = { sessionId: 's1', profileId: 'p1' } as SessionInfo;

function setup() {
  let emit!: (m: StreamMessage) => void;
  const start = vi.fn(async (_s: string, _p: string, _sql: string, h: RowStreamHandlers) => {
    const consumer = new RowStreamConsumer(h, async () => true);
    emit = (m) => consumer.handle(m);
    emit({ kind: 'started', streamId: 1, queryId: 'q1' });
    return { started: { queryId: 'q1', streamId: 1 }, consumer };
  });
  const cancel = vi.fn(async () => true);
  const discardSession = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: QueryIpc, useValue: { start, cancel } },
      { provide: QueryTabsStore, useValue: { tabs: signal([{ id: 't1' }]), discardSession } },
    ],
  });
  const store = TestBed.inject(QueryRunsStore);
  return { store, start, cancel, discardSession, emit: (m: StreamMessage) => emit(m) };
}

const ended = (outcome: Extract<StreamMessage, { kind: 'ended' }>['outcome'], extra = {}) =>
  ({ kind: 'ended', outcome, rows: 0, batches: 0, bytes: 0, elapsedMs: 5, ...extra }) as const;

describe('QueryRunsStore', () => {
  it('discards the session when the outcome is unknown, keeps it after an SQL error', async () => {
    const t = setup();
    expect(t.store.begin('t1')).toBe(true);
    expect(t.store.begin('t1')).toBe(false);
    const lost = { category: 'outcome_unknown', summary: 'x', phase: 'execute' } as never;
    const running = t.store.start('t1', session, 'UPDATE t SET a = 1');
    await Promise.resolve();
    t.emit(ended('outcome_unknown', { error: lost }));
    expect((await running).phase).toBe('outcome_unknown');
    expect(t.discardSession).toHaveBeenCalledWith('t1', lost);

    t.store.begin('t1');
    const failing = t.store.start('t1', session, 'SELECT * FROM nope');
    await Promise.resolve();
    t.emit(ended('failed', { error: { category: 'sql' } }));
    expect((await failing).phase).toBe('failed');
    expect(t.discardSession).toHaveBeenCalledTimes(1);
  });

  it('stops only a statement in flight', async () => {
    const t = setup();
    await t.store.stop('t1');
    expect(t.cancel).not.toHaveBeenCalled();
    t.store.begin('t1');
    const running = t.store.start('t1', session, 'SELECT SLEEP(9)');
    await Promise.resolve();
    await t.store.stop('t1');
    expect(t.cancel).toHaveBeenCalledWith('q1');
    expect(t.store.get('t1').phase).toBe('cancellation_requested');
    t.emit(ended('cancelled', { cancel: { reason: 'stop', status: 'confirmed' } }));
    expect((await running).phase).toBe('cancelled');
  });

  it('updates the row counter once per frame, not per batch, and keeps it exact', async () => {
    const t = setup();
    t.store.begin('t1');
    const running = t.store.start('t1', session, 'SELECT * FROM big');
    await Promise.resolve();
    t.emit({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 1 });
    const updates = vi.spyOn(t.store.runs, 'update');
    for (let seq = 0; seq < 50; seq++) {
      t.emit({ kind: 'batch', seq, rows: [], rowsTotal: (seq + 1) * 100 });
    }
    expect(updates).not.toHaveBeenCalled();
    // A frame (or the 250 ms fallback) applies only the latest count.
    await vi.waitFor(() => expect(t.store.get('t1').rows).toBe(5000), { timeout: 1000 });
    expect(updates).toHaveBeenCalledTimes(1);

    // Any other message applies a pending count first, so state order holds.
    t.emit({ kind: 'batch', seq: 50, rows: [], rowsTotal: 5100 });
    t.emit({ kind: 'resultEnd', resultIndex: 0, affectedRows: 0, warnings: 0, elapsedMs: 9 });
    await vi.waitFor(() => expect(t.store.get('t1').results[0].affectedRows).toBe(0));
    expect(t.store.get('t1').rows).toBe(5100);
    t.emit(ended('succeeded', { rows: 5100 }));
    expect((await running).rows).toBe(5100);
  });

  it('ignores messages for a closed tab', async () => {
    const t = setup();
    t.store.begin('t1');
    const running = t.store.start('t1', session, 'SELECT 1');
    await Promise.resolve();
    t.store.forget('t1');
    expect(t.cancel).toHaveBeenCalledWith('q1');
    // The tab store no longer lists it.
    (TestBed.inject(QueryTabsStore).tabs as ReturnType<typeof signal>).set([]);
    t.emit(ended('cancelled'));
    await running;
    expect(t.store.runs()['t1']).toBeUndefined();
  });
});
