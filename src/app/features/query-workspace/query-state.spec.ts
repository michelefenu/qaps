import { AppError } from '../../core/errors/app-error';
import { Outcome, StreamMessage } from '../../core/ipc/row-stream';
import {
  describeRun,
  formatElapsed,
  IDLE,
  isActive,
  QueryEvent,
  QueryRun,
  reduce,
} from './query-state';

const msg = (message: StreamMessage, at = 0): QueryEvent => ({ type: 'message', message, at });
const ended = (outcome: Extract<StreamMessage, { kind: 'ended' }>['outcome'], extra = {}) =>
  msg({ kind: 'ended', outcome, rows: 0, batches: 0, bytes: 0, elapsedMs: 1500, ...extra });
const run = (...events: QueryEvent[]): QueryRun => events.reduce(reduce, IDLE);
const started = [
  { type: 'connect' },
  { type: 'ready' },
  msg({ kind: 'started', streamId: 1, queryId: 'q1' }, 100),
] as QueryEvent[];
const sqlError: AppError = {
  category: 'sql',
  summary: 'The server rejected the statement',
  phase: 'execute',
  mysqlCode: 1146,
  sqlState: '42S02',
  driverMessage: "Table 'x' doesn't exist",
  retrySafety: 'safe',
};

describe('query state machine', () => {
  it('progresses connecting → ready → running → receiving → succeeded', () => {
    const phases: string[] = [];
    let state = IDLE;
    const events: QueryEvent[] = [
      ...started,
      msg({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 3 }),
      msg({ kind: 'batch', seq: 0, rows: [], rowsTotal: 100 }),
      msg({ kind: 'batch', seq: 1, rows: [], rowsTotal: 150 }),
      msg({ kind: 'resultEnd', resultIndex: 0, affectedRows: 0, warnings: 0, elapsedMs: 9 }),
      ended('succeeded', { rows: 150, elapsedMs: 12 }),
    ];
    for (const e of events) {
      state = reduce(state, e);
      phases.push(state.phase);
    }
    expect(phases).toEqual([
      'connecting',
      'ready',
      'running',
      'receiving',
      'receiving',
      'receiving',
      'receiving',
      'succeeded',
    ]);
    expect(state).toMatchObject({ queryId: 'q1', startedAt: 100, rows: 150, elapsedMs: 12 });
    expect(isActive(state.phase)).toBe(false);
  });

  it('separates the stop request, the backend request and the confirmed outcome', () => {
    let state = run(...started, { type: 'stop' });
    expect(state.phase).toBe('cancellation_requested');
    expect(state.cancel).toEqual({ reason: 'stop', status: 'requested' });
    // Rows still arriving while stopping keep the phase.
    state = reduce(state, msg({ kind: 'batch', seq: 0, rows: [], rowsTotal: 10 }));
    expect(state.phase).toBe('cancellation_requested');
    state = reduce(state, msg({ kind: 'cancelRequested', reason: 'stop', elapsedMs: 300 }));
    state = reduce(
      state,
      ended('cancelled', { cancel: { reason: 'stop', status: 'confirmed', latencyMs: 11 } }),
    );
    expect(state.phase).toBe('cancelled');
    expect(state.cancel).toEqual({ reason: 'stop', status: 'confirmed', latencyMs: 11 });
  });

  it('returns to running when KILL QUERY cannot be delivered', () => {
    const error = {
      category: 'permission',
      summary: 'x',
      phase: 'cancel',
      retrySafety: 'safe',
    } as const;
    const state = run(
      ...started,
      { type: 'stop' },
      msg({ kind: 'cancelFailed', reason: 'stop', error }),
    );
    expect(state.phase).toBe('running');
    expect(state.cancel?.status).toBe('failed');
    expect(isActive(state.phase)).toBe(true);
  });

  it('reaches every terminal state from the ended outcome', () => {
    for (const outcome of [
      'failed',
      'cancelled',
      'timed_out',
      'disconnected',
      'outcome_unknown',
    ] as const) {
      expect(run(...started, ended(outcome)).phase).toBe(outcome);
    }
  });

  it('records a rejected start as failed without a query', () => {
    const state = run({ type: 'connect' }, { type: 'rejected', error: sqlError });
    expect(state).toMatchObject({ phase: 'failed', queryId: null, error: sqlError });
  });

  it('ignores stale messages and repeated starts', () => {
    const done = run(...started, ended('succeeded'));
    expect(reduce(done, msg({ kind: 'batch', seq: 9, rows: [], rowsTotal: 999 }))).toBe(done);
    expect(reduce(done, { type: 'stop' })).toBe(done);
    const busy = run(...started);
    expect(reduce(busy, { type: 'connect' })).toBe(busy);
    expect(reduce(IDLE, msg({ kind: 'started', streamId: 2 }))).toBe(IDLE);
  });

  it('keeps per-result summaries and warnings', () => {
    const state = run(
      ...started,
      msg({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 0 }),
      msg({
        kind: 'resultEnd',
        resultIndex: 0,
        affectedRows: 3,
        warnings: 1,
        lastInsertId: 7,
        elapsedMs: 1,
      }),
      msg({
        kind: 'warnings',
        items: [{ level: 'Warning', code: 1292, message: 'Truncated' }],
        truncated: false,
      }),
    );
    expect(state.results).toEqual([{ columns: [], affectedRows: 3, warnings: 1, lastInsertId: 7 }]);
    expect(state.warnings[0].code).toBe(1292);
  });
});

describe('describeRun', () => {
  it('words each outcome distinctly', () => {
    const titles = new Set(
      (
        [
          'failed',
          'cancelled',
          'timed_out',
          'disconnected',
          'outcome_unknown',
          'succeeded',
        ] as const
      ).map(
        (o) =>
          describeRun(run(...started, ended(o, o === 'failed' ? { error: sqlError } : {})), 60_000)!
            .title,
      ),
    );
    expect(titles.size).toBe(6);
  });

  it('shows server detail for SQL errors but not as the headline', () => {
    const m = describeRun(run(...started, ended('failed', { error: sqlError })), null)!;
    expect(m.title).not.toContain("doesn't exist");
    expect(m.detail).toContain("MySQL 1146 (42S02): Table 'x' doesn't exist");
  });

  it('summarises rows, affected rows and warnings', () => {
    const select = run(
      ...started,
      msg({ kind: 'columns', resultIndex: 0, columns: [{} as never], elapsedMs: 0 }),
      ended('succeeded', { rows: 1234, elapsedMs: 420 }),
    );
    expect(describeRun(select, null)).toMatchObject({
      severity: 'info',
      title: 'Statement succeeded in 420 ms',
      detail: '1,234 rows received',
    });
    const update = run(
      ...started,
      msg({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 0 }),
      msg({ kind: 'resultEnd', resultIndex: 0, affectedRows: 1, warnings: 2, elapsedMs: 0 }),
      ended('succeeded'),
    );
    expect(describeRun(update, null)!.detail).toBe('1 row affected · 2 warnings');
    expect(describeRun(update, null)!.severity).toBe('error');
  });

  it('names the deadline and the cancellation certainty', () => {
    const confirmed = run(
      ...started,
      ended('timed_out', { cancel: { reason: 'deadline', status: 'confirmed' } }),
    );
    const m = describeRun(confirmed, 60_000)!;
    expect(m.title).toBe('Query exceeded the 60-second execution limit');
    expect(m.detail).toContain('MySQL confirmed the cancellation');
    const unconfirmed = run(
      ...started,
      ended('timed_out', { cancel: { reason: 'deadline', status: 'unconfirmed' } }),
    );
    expect(describeRun(unconfirmed, 60_000)!.detail).toContain('did not confirm');
  });

  it('never offers a retry for an unknown outcome', () => {
    const m = describeRun(run(...started, ended('outcome_unknown')), null)!;
    expect(m.detail).toContain('has not retried it');
    expect(m.actions).toEqual(['reconnect']);
  });

  it('offers Reconnect exactly when the run discarded the session', () => {
    const actions = (o: Outcome, extra = {}) =>
      describeRun(run(...started, ended(o, { error: sqlError, ...extra })), 60_000)!.actions;
    expect(actions('disconnected')).toEqual(['reconnect']);
    expect(actions('outcome_unknown')).toEqual(['reconnect']);
    expect(actions('timed_out', { cancel: { reason: 'deadline', status: 'unconfirmed' } })).toEqual(
      ['reconnect'],
    );
    expect(actions('timed_out', { cancel: { reason: 'deadline', status: 'confirmed' } })).toBe(
      undefined,
    );
    // The server was unreachable for KILL: the backend abandoned the statement.
    expect(actions('timed_out', { cancel: { reason: 'deadline', status: 'failed' } })).toEqual([
      'reconnect',
    ]);
    expect(actions('cancelled', { cancel: { reason: 'stop', status: 'confirmed' } })).toBe(
      undefined,
    );
    expect(actions('failed')).toBe(undefined);
    expect(actions('succeeded')).toBe(undefined);
  });
});

describe('formatElapsed', () => {
  it('formats mm:ss.cc', () => {
    expect(formatElapsed(0)).toBe('00:00.00');
    expect(formatElapsed(420)).toBe('00:00.42');
    expect(formatElapsed(61_239)).toBe('01:01.23');
  });
});

describe('result cap', () => {
  it('records the truncation, its progress and the final discarded count', () => {
    const r = run(
      ...started,
      msg({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 1 }),
      msg({ kind: 'batch', seq: 0, rows: [], rowsTotal: 100_000 }),
      msg({
        kind: 'truncated',
        reason: 'rows',
        rowsRetained: 100_000,
        bytesRetained: 5_000_000,
        maxRows: 100_000,
        maxBytes: 32 * 1024 * 1024,
      }),
      msg({ kind: 'discarding', rowsDiscarded: 10_000 }),
    );
    expect(r.phase).toBe('receiving');
    expect(r.truncation).toMatchObject({
      reason: 'rows',
      rowsRetained: 100_000,
      rowsDiscarded: 10_000,
    });
    const done = reduce(r, ended('succeeded', { rows: 100_000, rowsDiscarded: 12_345 }));
    expect(done.truncation?.rowsDiscarded).toBe(12_345);
    expect(describeRun(done, null)!.detail).toContain(
      'only the first 100,000 rows kept (row limit 100,000) · 12,345 more read and discarded',
    );
    expect(run(...started, ended('succeeded')).truncation).toBeNull();
  });
});

describe('run to file (B28)', () => {
  const toFile = [
    { type: 'connect' },
    { type: 'ready', toFile: 'big.csv' },
    msg({ kind: 'started', streamId: 1, queryId: 'q1' }, 100),
    msg({ kind: 'columns', resultIndex: 0, columns: [], elapsedMs: 1 }),
  ] as QueryEvent[];

  it('keeps the target, counts written rows and says where they went', () => {
    const r = run(...toFile, msg({ kind: 'exportProgress', rows: 10_000, bytes: 400_000 }));
    expect(r).toMatchObject({ phase: 'receiving', rows: 10_000, toFile: 'big.csv' });
    const file = { fileName: 'big.csv', rows: 12_000, bytes: 480_000, committed: true };
    const done = reduce(r, ended('succeeded', { rows: 12_000, export: file }));
    expect(done.export).toEqual(file);
    expect(describeRun(done, null)).toMatchObject({
      severity: 'info',
      detail: '12,000 rows written to big.csv',
    });
  });

  it('says the file was removed, and a write failure is an error', () => {
    const file = { fileName: 'big.csv', rows: 5, bytes: 50, committed: false };
    const writeError: AppError = {
      category: 'storage',
      summary: 'The export file could not be written',
      phase: 'persist',
      driverMessage: 'No space left on device',
      retrySafety: 'safe',
    };
    const failed = describeRun(
      run(...toFile, ended('succeeded', { rows: 5, export: { ...file, error: writeError } })),
      null,
    )!;
    expect(failed.severity).toBe('error');
    expect(failed.detail).toContain('No file was saved: the partial big.csv was removed.');
    expect(failed.detail).toContain('(No space left on device)');
    const stopped = describeRun(
      run(
        ...toFile,
        ended('cancelled', { export: file, cancel: { reason: 'stop', status: 'confirmed' } }),
      ),
      null,
    )!;
    expect(stopped.severity).toBe('info');
    expect(stopped.detail).toContain('No file was saved');
  });
});
