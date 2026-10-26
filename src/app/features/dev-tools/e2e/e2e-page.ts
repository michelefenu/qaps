import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { invoke } from '@tauri-apps/api/core';
import { AppError } from '../../../core/errors/app-error';
import { DEFAULT_PROFILE, ProfileInput, ProfilesIpc } from '../../../core/ipc/profiles.ipc';
import { EditorView } from '@codemirror/view';
import { DraftsIpc } from '../../../core/ipc/drafts.ipc';
import { QueryIpc, StreamLimits } from '../../../core/ipc/query.ipc';
import { ExportIpc } from '../../../core/ipc/export.ipc';
import { HistoryIpc } from '../../../core/ipc/history.ipc';
import { CellValue, ColumnInfo } from '../../../core/ipc/cell-value';
import { StreamMessage } from '../../../core/ipc/row-stream';
import { writeCsv } from '../../results-grid/copy-export';
import { buildDiagnostics, contextFrom } from '../../query-workspace/diagnostics';
import {
  NameSource,
  schemaCompletionSource,
} from '../../query-workspace/sql-editor/schema-completion';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { IDLE, QueryEvent, QueryPhase, QueryRun, reduce } from '../../query-workspace/query-state';
import { ExplorerIpc, SessionInfo } from '../../../core/ipc/explorer.ipc';
import { SettingsIpc } from '../../../core/ipc/settings.ipc';

/** Ten rows 0–9; cross joins count without recursive CTEs, on MySQL and MariaDB (D033). */
const DIGITS = `(${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => `SELECT ${d} d`).join(' UNION ALL ')})`;
/** A derived table `n` with `n.i` = 1..2500. */
const ROWS_TO_2500 =
  `(SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 1 AS i ` +
  `FROM ${DIGITS} a, ${DIGITS} b, ${DIGITS} c, ${DIGITS} e) n WHERE n.i <= 2500`;

/** Names the e2e gives its throwaway profiles (`e2e <Date.now()>`, then `… (session)`). */
/** Marks the run-to-file statement, so the history check can find it (B28). */
const FILE_RUN_MARK = '/* e2e run to file */';

const E2E_PROFILE = /^e2e \d{13}( \(session\))?$/;

interface Step {
  name: string;
  ok: boolean;
  detail?: unknown;
}

/**
 * Dev-only end-to-end check of the profile/settings IPC (B10), run by
 * `QAPS_E2E=1` with the `ipc-bench` feature. Uses the real keychain and SQLite.
 */
@Component({
  selector: 'app-e2e-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<main style="padding: 16px; font-family: var(--font-mono); font-size: 12px">
    <h1 style="font-size: 14px">IPC end-to-end</h1>
    @for (s of steps(); track $index) {
      <div>{{ s.ok ? '✓' : '✗' }} {{ s.name }}</div>
    }
  </main>`,
})
export class E2ePage implements OnInit {
  private readonly profiles = inject(ProfilesIpc);
  private readonly settings = inject(SettingsIpc);
  private readonly explorer = inject(ExplorerIpc);
  private readonly drafts = inject(DraftsIpc);
  private readonly queries = inject(QueryIpc);
  private readonly exports = inject(ExportIpc);
  private readonly history = inject(HistoryIpc);
  private readonly route = inject(ActivatedRoute);
  protected readonly steps = signal<Step[]>([]);

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.queryParamMap.get('auto') !== '1') return;
    let report: unknown;
    try {
      report = { page: 'e2e', steps: await this.run() };
    } catch (err) {
      report = { page: 'e2e', steps: this.steps(), error: err };
    }
    await invoke('ipc_bench_report', { report });
  }

  /**
   * Runs `sql` through `query_start`, recording every phase; `stopAfterMs` presses Stop,
   * `confirmed` is the protected-run confirmation, `exportId` runs to that file (B28).
   */
  private async query(
    profileId: string,
    sessionId: string,
    sql: string,
    stopAfterMs?: number,
    confirmed = false,
    exportId?: string,
  ): Promise<{ run: QueryRun; phases: QueryPhase[]; wallMs: number; endedAfterMs: number }> {
    let run = reduce(reduce(IDLE, { type: 'connect' }), { type: 'ready' });
    const phases: QueryPhase[] = [];
    const step = (event: QueryEvent) => {
      run = reduce(run, event);
      if (phases[phases.length - 1] !== run.phase) phases.push(run.phase);
    };
    const t0 = performance.now();
    let endedAt = 0;
    const { started, consumer } = await this.queries.start(
      sessionId,
      profileId,
      sql,
      {
        onMessage: (message) => {
          if (message.kind === 'ended') endedAt = performance.now();
          step({ type: 'message', message, at: performance.now() });
        },
        onBatch: (_rows, seq, rowsTotal) =>
          step({ type: 'message', message: { kind: 'batch', seq, rows: [], rowsTotal }, at: 0 }),
      },
      confirmed,
      undefined,
      exportId,
    );
    if (stopAfterMs !== undefined) {
      await new Promise((r) => setTimeout(r, stopAfterMs));
      step({ type: 'stop' });
      await this.queries.cancel(started.queryId);
    }
    await consumer.done;
    return { run, phases, wallMs: performance.now() - t0, endedAfterMs: endedAt - t0 };
  }

  /** Responsiveness while `work` runs: event-loop lag and typing into CodeMirror. */
  private async whileProbing<T>(work: () => Promise<T>) {
    const editor = new EditorView({ parent: document.body, doc: '' });
    let maxLagMs = 0;
    let typed = 0;
    let maxKeyMs = 0;
    let probing = true;
    const probe = async () => {
      while (probing) {
        const t = performance.now();
        await new Promise((r) => setTimeout(r, 16));
        maxLagMs = Math.max(maxLagMs, performance.now() - t - 16);
        const k = performance.now();
        editor.dispatch({ changes: { from: editor.state.doc.length, insert: 'x' } });
        maxKeyMs = Math.max(maxKeyMs, performance.now() - k);
        typed++;
      }
    };
    const probing$ = probe();
    let result: T;
    try {
      result = await work();
    } finally {
      probing = false;
      await probing$;
      editor.destroy();
    }
    return { result, maxLagMs, maxKeyMs, typed };
  }

  /** B13: the executor end to end in the real app, on the e2e profile's session. */
  private async queryChecks(profileId: string, sessionId: string): Promise<void> {
    const {
      result: sleep,
      maxLagMs,
      maxKeyMs,
      typed,
    } = await this.whileProbing(() => this.query(profileId, sessionId, 'SELECT SLEEP(3)'));
    this.record(
      'SLEEP(3) succeeds; ended only after the server result',
      // 3% slack: the compose MySQL runs in a VM whose clock drifts (~0.2% fast seen).
      sleep.run.phase === 'succeeded' &&
        (sleep.run.elapsedMs ?? 0) >= 2900 &&
        sleep.endedAfterMs >= 2900,
      { elapsedMs: sleep.run.elapsedMs, endedAfterMs: Math.round(sleep.endedAfterMs) },
    );
    this.record(
      'phases running → receiving → succeeded',
      sleep.phases.join(' ') === 'running receiving succeeded',
      sleep.phases,
    );
    this.record('UI responsive during the statement', maxLagMs < 100 && typed > 100, {
      maxLagMs: Math.round(maxLagMs),
      maxKeyMs: Math.round(maxKeyMs * 10) / 10,
      typed,
    });

    const rows = await this.query(
      profileId,
      sessionId,
      `SELECT n.i, REPEAT('x', 40) FROM ${ROWS_TO_2500} ORDER BY n.i`,
    );
    this.record(
      '2,500 rows streamed with acks',
      rows.run.phase === 'succeeded' && rows.run.rows === 2500,
      {
        rows: rows.run.rows,
        wallMs: Math.round(rows.wallMs),
      },
    );

    const stopped = await this.query(profileId, sessionId, 'SELECT SLEEP(20)', 500);
    this.record(
      'Stop on SLEEP(20) → cancelled, confirmed',
      stopped.run.phase === 'cancelled' &&
        stopped.run.cancel?.status === 'confirmed' &&
        stopped.wallMs < 2000 &&
        stopped.phases.includes('cancellation_requested'),
      {
        phases: stopped.phases,
        latencyMs: stopped.run.cancel?.latencyMs,
        wallMs: Math.round(stopped.wallMs),
      },
    );

    const timedOut = await this.query(profileId, sessionId, 'SELECT SLEEP(10)');
    this.record(
      '4 s deadline on SLEEP(10) → timed_out, confirmed',
      timedOut.run.phase === 'timed_out' &&
        timedOut.run.cancel?.status === 'confirmed' &&
        timedOut.wallMs >= 4000 &&
        timedOut.wallMs < 6000,
      { wallMs: Math.round(timedOut.wallMs), latencyMs: timedOut.run.cancel?.latencyMs },
    );

    const failed = await this.query(
      profileId,
      sessionId,
      'SELECT * FROM qaps_test.no_such_table_e2e',
    );
    this.record(
      'SQL error → failed, session still usable',
      failed.run.phase === 'failed' && failed.run.error?.mysqlCode === 1146,
    );
    // B17: diagnostics from a real server error leave out the SQL it quotes.
    const report = buildDiagnostics(
      {
        title: 'e2e',
        at: Date.now(),
        error: failed.run.error ?? undefined,
        context: contextFrom(null, null, failed.run),
        app: null,
        platform: 'e2e',
      },
      { includeTarget: false, includeServerMessage: false },
    );
    this.record(
      'diagnostics of a real SQL error omit the quoted SQL',
      failed.run.error?.driverMessage?.includes('no_such_table_e2e') === true &&
        report.includes('MySQL code: 1146') &&
        !report.includes('no_such_table_e2e'),
    );
    await this.expectError(
      'backend refuses two statements',
      this.queries.start(sessionId, profileId, 'SELECT 1; SELECT 2', { onBatch: () => undefined }),
      (e) => e.category === 'validation' && e.reason === 'multiple_statements',
    );
    const after = await this.query(profileId, sessionId, 'SELECT 1');
    this.record('session usable after cancel, timeout and error', after.run.phase === 'succeeded');
    await this.resultChecks(profileId, sessionId);
    const afterCap = await this.query(profileId, sessionId, 'SELECT 1');
    this.record('session usable after a capped result', afterCap.run.phase === 'succeeded');
  }

  /**
   * B14: a connection lost mid-statement (killed from the tab's second session) is
   * `outcome_unknown`, not retried, and the broken session is never used again.
   */
  private async lossChecks(profileId: string, victim: SessionInfo, other: SessionInfo) {
    const t0 = performance.now();
    const lost = this.query(profileId, victim.sessionId, 'SELECT SLEEP(10)');
    await new Promise((r) => setTimeout(r, 500));
    const kill = await this.query(
      profileId,
      other.sessionId,
      `KILL CONNECTION ${victim.connectionId}`,
    );
    const { run, phases } = await lost;
    this.record(
      'connection killed mid-statement → outcome_unknown, unsafe to retry',
      kill.run.phase === 'succeeded' &&
        run.phase === 'outcome_unknown' &&
        run.error?.category === 'outcome_unknown' &&
        run.error.retrySafety === 'unsafe' &&
        run.cancel === null &&
        performance.now() - t0 < 3000,
      { phases, error: run.error?.reason, wallMs: Math.round(performance.now() - t0) },
    );
    const reused = await this.query(profileId, victim.sessionId, 'SELECT 1');
    this.record(
      'broken session refuses further statements',
      reused.run.phase === 'disconnected' && reused.run.error?.reason === 'session_unusable',
      reused.run.error?.reason,
    );
    const after = await this.query(profileId, other.sessionId, 'SELECT 1');
    this.record('other session unaffected', after.run.phase === 'succeeded');
  }

  /** Runs `sql` and keeps its columns, rows and non-batch messages (small results only). */
  private async collect(
    profileId: string,
    sessionId: string,
    sql: string,
    limits?: Partial<StreamLimits>,
    confirmed = false,
  ) {
    const rows: CellValue[][] = [];
    const messages: StreamMessage[] = [];
    let columns: ColumnInfo[] = [];
    const { consumer } = await this.queries.start(
      sessionId,
      profileId,
      sql,
      {
        onMessage: (m) => messages.push(m),
        onColumns: (_i, c) => (columns = c),
        onBatch: (batch) => void rows.push(...batch),
      },
      confirmed,
      limits,
    );
    const end = await consumer.done;
    return { end, rows, columns, messages };
  }

  /** B15: the result cap drains the rest, and CSV export keeps exact values. */
  private async resultChecks(profileId: string, sessionId: string): Promise<void> {
    const capped = await this.collect(
      profileId,
      sessionId,
      `SELECT n.i FROM ${ROWS_TO_2500} ORDER BY n.i`,
      // Below the backend's 1 MiB floor, so it is clamped up: rows decide here.
      { maxRows: 1000, maxBytes: 1 },
    );
    const truncated = capped.messages.find((m) => m.kind === 'truncated');
    this.record(
      'row cap 1,000 of 2,500: truncated, rest drained, succeeded',
      capped.end.outcome === 'succeeded' &&
        capped.rows.length === 1000 &&
        capped.end.rows === 1000 &&
        capped.end.rowsDiscarded === 1500 &&
        truncated?.kind === 'truncated' &&
        truncated.reason === 'rows' &&
        truncated.maxBytes === 1024 * 1024,
      { rows: capped.rows.length, discarded: capped.end.rowsDiscarded, truncated },
    );

    const codec = await this.collect(
      profileId,
      sessionId,
      'SELECT id, dec_max, dec2, ubig, sbig, dt6, t6, vc, dbl FROM qaps_test.codec_values ORDER BY id',
    );
    const dir = await invoke<string | null>('ipc_bench_env', { name: 'QAPS_E2E_EXPORT_DIR' });
    if (!dir) {
      this.record('CSV export (QAPS_E2E_EXPORT_DIR not set)', false);
      return;
    }
    const started = await this.exports.beginAt(`${dir}/codec.csv`);
    const source = {
      columns: codec.columns,
      count: codec.rows.length,
      rowAt: (i: number) => codec.rows[i],
    };
    const chunks: string[] = [];
    await writeCsv(source, (chunk) => {
      chunks.push(chunk);
      return this.exports.write(started!.exportId, chunk);
    });
    const bytes = await this.exports.finish(started!.exportId, true);
    const expected =
      'id,dec_max,dec2,ubig,sbig,dt6,t6,vc,dbl\r\n' +
      '1,99999999999999999999999999999999999.999999999999999999999999999999,1.10,' +
      '18446744073709551615,-9223372036854775808,2024-02-29 23:59:59.123456,-838:59:59.000000,"",2.718281828459045\r\n' +
      '2,,,,,,,,\r\n' +
      '3,-0.000000000000000000000000000001,0.00,9007199254740991,9007199254740992,' +
      '1000-01-01 00:00:00.000001,00:00:00.500000,Grüße 🪨 日本,1e-300\r\n';
    const csv = chunks.join('');
    this.record(
      'CSV export exact for DECIMAL/BIGINT/NULL/empty/time',
      csv === expected && bytes === new TextEncoder().encode(expected).length,
      { bytes, csv },
    );
    await this.fileChecks(profileId, sessionId, dir, expected);
  }

  /**
   * B28: run to file. The same rows as the loaded-rows export give the same bytes, a
   * million rows go to the file past the result cap with the UI responsive, and Stop
   * leaves no file. (`mysql_query.rs` compares file contents; the WebView can't read them.)
   */
  private async fileChecks(profileId: string, sessionId: string, dir: string, codecCsv: string) {
    const codec = await this.exports.beginAt(`${dir}/codec-run.csv`);
    const run = await this.query(
      profileId,
      sessionId,
      `${FILE_RUN_MARK} SELECT id, dec_max, dec2, ubig, sbig, dt6, t6, vc, dbl FROM qaps_test.codec_values ORDER BY id`,
      undefined,
      false,
      codec!.exportId,
    );
    this.record(
      'run to file: same size as the loaded-rows export',
      run.run.phase === 'succeeded' &&
        run.run.export?.committed === true &&
        run.run.export.rows === 3 &&
        run.run.export.bytes === new TextEncoder().encode(codecCsv).length,
      { export: run.run.export, phases: run.phases },
    );

    // 1M rows: the result cap (100k by default) doesn't apply; exact size computed here.
    const million = await this.exports.beginAt(`${dir}/million.csv`);
    const probed = await this.whileProbing(() =>
      this.query(
        profileId,
        sessionId,
        `SELECT n.i, CAST('99999.000010' AS DECIMAL(20,6)) AS d, 18446744073709551615 AS u, ` +
          `IF(n.i % 2 = 0, NULL, '') AS e, CAST('2024-02-29 23:59:59.123456' AS DATETIME(6)) AS t ` +
          `FROM (SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * f.d + 100000 * g.d + 1 AS i ` +
          `FROM ${DIGITS} a, ${DIGITS} b, ${DIGITS} c, ${DIGITS} e, ${DIGITS} f, ${DIGITS} g) n ORDER BY n.i`,
        undefined,
        false,
        million!.exportId,
      ),
    );
    let bytes = 'i,d,u,e,t\r\n'.length;
    const fixed = ',99999.000010,18446744073709551615,,2024-02-29 23:59:59.123456\r\n'.length;
    for (let i = 1; i <= 1_000_000; i++) bytes += String(i).length + fixed + (i % 2 ? 2 : 0);
    const m = probed.result.run;
    this.record(
      '1M rows to file: every row, exact size, UI responsive',
      m.phase === 'succeeded' &&
        m.export?.committed === true &&
        m.export.rows === 1_000_000 &&
        m.export.bytes === bytes &&
        probed.maxLagMs < 100 &&
        probed.typed > 10,
      {
        export: m.export,
        expectedBytes: bytes,
        elapsedMs: m.elapsedMs,
        maxLagMs: Math.round(probed.maxLagMs),
        typed: probed.typed,
      },
    );

    const stop = await this.exports.beginAt(`${dir}/stopped.csv`);
    const stopped = await this.query(
      profileId,
      sessionId,
      'SELECT SLEEP(20)',
      300,
      false,
      stop!.exportId,
    );
    this.record(
      'Stop on a run to file: cancelled, file removed',
      stopped.run.phase === 'cancelled' && stopped.run.export?.committed === false,
      { export: stopped.run.export },
    );
  }

  /**
   * B16: every statement above was recorded by the backend; SQL retention off leaves
   * no SQL. Runs on the real app database, so it touches only its own entries, refuses
   * to wipe SQL if other entries exist, restores the policy and deletes what it added.
   */
  private async historyChecks(profileId: string, sessionId: string, profileName: string) {
    const marker = `e2e-history-marker-${Date.now()}`;
    await this.query(profileId, sessionId, `SELECT '${marker}'`, undefined, true);
    // The backend records after `ended`; give it a moment.
    await new Promise((r) => setTimeout(r, 300));
    const all = await this.history.list({ limit: 500 });
    const mine = all.filter((e) => e.profileName === profileName || e.profileId === profileId);
    const outcomes = new Set(mine.map((e) => e.outcome));
    this.record(
      'history recorded every outcome with SQL and counts',
      ['succeeded', 'failed', 'cancelled', 'timed_out', 'outcome_unknown'].every((o) =>
        outcomes.has(o as never),
      ) &&
        mine[0]?.sql === `SELECT '${marker}'` &&
        mine.some((e) => e.rows === 1000 && e.rowsDiscarded === 1500) &&
        // B28: a run to file is recorded like any other.
        mine.some((e) => e.sql?.startsWith(FILE_RUN_MARK) && e.rows === 3),
      { entries: mine.length, outcomes: [...outcomes] },
    );
    const found = await this.history.list({ search: marker });
    this.record('history search finds the statement', found.length === 1);

    const before = await this.history.policy();
    // Leftovers of an earlier e2e run (its own profiles) don't count as the owner's.
    const others = all.filter((e) => !mine.includes(e) && !E2E_PROFILE.test(e.profileName));
    if (others.length > 0) {
      this.record('SQL retention off (skipped: other history entries exist)', false, {
        others: others.length,
      });
    } else {
      await this.history.setPolicy({ ...before, retainSql: false });
      const after = await this.history.list({ limit: 500 });
      this.record(
        'SQL retention off wipes the text of existing entries',
        after.length === mine.length && after.every((e) => e.sql === null),
      );
      await this.query(profileId, sessionId, `SELECT '${marker}-2'`, undefined, true);
      await new Promise((r) => setTimeout(r, 300));
      const newest = (await this.history.list({ limit: 1 }))[0];
      this.record(
        'new entries are recorded without SQL',
        newest?.queryId !== mine[0].queryId && newest?.sql === null,
      );
      await this.history.setPolicy(before);
    }
    for (const e of await this.history.list({ limit: 500 })) {
      if (e.profileId === profileId || e.profileName === profileName) {
        await this.history.delete(e.id);
      }
    }
    const left = (await this.history.list({ limit: 500 })).filter((e) => e.profileId === profileId);
    this.record(
      'e2e history entries deleted; policy restored',
      left.length === 0 && JSON.stringify(await this.history.policy()) === JSON.stringify(before),
      { marker },
    );
  }

  /**
   * Deletes every history entry recorded under an e2e profile (`e2e <timestamp>…`),
   * this run's or an interrupted one's. The owner's own entries are never touched.
   */
  private async removeE2eHistory(): Promise<void> {
    const entries = await this.history.list({ search: 'e2e ', limit: 500 }).catch(() => []);
    for (const e of entries) {
      if (E2E_PROFILE.test(e.profileName)) await this.history.delete(e.id).catch(() => false);
    }
  }

  /** B21: a session opened in a schema, switched with USE, and following a typed USE. */
  private async schemaChecks(profileId: string): Promise<void> {
    const s = await this.explorer.sessionOpen(profileId, null, 'information_schema');
    this.record('session opens in the chosen schema', s.schema === 'information_schema', s.schema);
    const now = await this.explorer.sessionUseSchema(s.sessionId, profileId, 'qaps_test');
    const unqualified = await this.collect(
      profileId,
      s.sessionId,
      'SELECT COUNT(*) FROM codec_values',
      undefined,
      true,
    );
    this.record(
      'USE from the toolbar switches; unqualified names resolve there',
      now === 'qaps_test' && unqualified.end.outcome === 'succeeded',
      { now, outcome: unqualified.end.outcome },
    );
    const typed = await this.collect(
      profileId,
      s.sessionId,
      'use information_schema',
      undefined,
      true,
    );
    const changed = typed.messages.find((m) => m.kind === 'schemaChanged');
    this.record(
      'a typed USE reports the new schema',
      changed?.kind === 'schemaChanged' && changed.schema === 'information_schema',
      changed,
    );
    await this.expectError(
      'an unknown schema is refused',
      this.explorer.sessionUseSchema(s.sessionId, profileId, 'no_such_schema_e2e'),
      (e) => e.mysqlCode === 1049 || e.category === 'permission',
    );
    await this.explorer.sessionClose(s.sessionId);

    // B24: one statement, two result sets and the procedure's closing OK packet.
    const s2 = await this.explorer.sessionOpen(profileId, null, 'qaps_test');
    const multi = await this.collect(profileId, s2.sessionId, 'CALL two_sets()', undefined, true);
    const sets = multi.messages.filter((m) => m.kind === 'columns');
    this.record(
      'CALL returns two result sets with their rows',
      multi.end.outcome === 'succeeded' &&
        sets.length === 3 &&
        sets.filter((m) => m.kind === 'columns' && m.columns.length > 0).length === 2 &&
        multi.end.rows === 3,
      { sets: sets.length, rows: multi.end.rows },
    );
    // B26: the transaction state after each statement.
    const tx = async (sql: string) => {
      const r = await this.collect(profileId, s2.sessionId, sql, undefined, true);
      const last = r.messages.filter((m) => m.kind === 'transaction').at(-1);
      return last?.kind === 'transaction' ? last.open : null;
    };
    const states = [
      await tx('BEGIN'),
      await tx('SELECT COUNT(*) FROM codec_values'),
      await tx('SELECT * FROM no_such_table_b26'),
      await tx('ROLLBACK'),
    ];
    this.record(
      'each statement reports the open transaction',
      JSON.stringify(states) === JSON.stringify([true, true, true, false]),
      states,
    );
    await this.explorer.sessionClose(s2.sessionId);

    // B22: completion over the real metadata connection (closed by the profile update).
    await this.explorer.open(profileId);
    const names: NameSource = {
      schema: 'qaps_test',
      schemas: () => ['qaps_test', 'information_schema'],
      tables: async (schema) =>
        (await this.explorer.tables(profileId, schema)).items.map((t) => ({
          name: t.name,
          view: t.kind !== 'table',
        })),
      columns: async (schema, table) =>
        (await this.explorer.columns(profileId, schema, table)).items.map((c) => ({
          name: c.name,
          type: c.columnType,
        })),
      cachedTables: () => [],
      prefetch: async () => undefined,
      foreignKeys: async () => [],
    };
    const complete = async (doc: string) => {
      const pos = doc.indexOf('|');
      const state = EditorState.create({ doc: doc.replace('|', '') });
      const r = await schemaCompletionSource(() => names)(new CompletionContext(state, pos, false));
      return r?.options.map((o) => o.label) ?? [];
    };
    const bare = await complete('SELECT * FROM codec_v|');
    const cols = await complete('SELECT v.| FROM codec_values v');
    this.record(
      'completion lists real tables and an alias’s columns',
      bare.includes('codec_values') && cols.includes('dec_max') && cols.length === 20,
      { tables: bare.length, columns: cols.length },
    );
  }

  /**
   * B18: what a reloaded page finds. An idle session is closed at once; a statement
   * still running is listed (not reported finished), and its session is closed when
   * the statement ends.
   */
  private async reloadChecks(profileId: string): Promise<void> {
    const idle = await this.explorer.sessionOpen(profileId);
    const busy = await this.explorer.sessionOpen(profileId);
    const sleeping = this.query(profileId, busy.sessionId, 'SELECT SLEEP(2)', undefined, true);
    await new Promise((r) => setTimeout(r, 300));
    const running = await this.queries.rendererReset();
    this.record(
      'renderer reset lists the running statement and closes idle sessions',
      running.length === 1 &&
        running[0].sessionId === busy.sessionId &&
        !(await this.explorer.sessionClose(idle.sessionId)),
      running,
    );
    const { run } = await sleeping;
    await new Promise((r) => setTimeout(r, 200));
    this.record(
      'the orphaned session closes when its statement ends',
      run.phase === 'succeeded' &&
        (await this.queries.listRunning()).length === 0 &&
        !(await this.explorer.sessionClose(busy.sessionId)),
    );
  }

  private record(name: string, ok: boolean, detail?: unknown): void {
    this.steps.update((s) => [...s, { name, ok, detail }]);
  }

  private async expectError(
    name: string,
    p: Promise<unknown>,
    check: (e: AppError) => boolean,
  ): Promise<void> {
    try {
      await p;
      this.record(name, false, 'expected an error');
    } catch (err) {
      const e = err as AppError;
      this.record(name, check(e), { category: e.category, reason: e.reason, code: e.mysqlCode });
    }
  }

  /**
   * Angular component styles and CodeMirror arrive as runtime `<style>` elements; a CSP
   * that blocks them leaves the app unstyled (found after B17, D027).
   */
  private styleProbe(): void {
    const style = document.createElement('style');
    style.textContent = '.csp-probe { width: 123px; }';
    const probe = document.createElement('div');
    probe.className = 'csp-probe';
    document.head.appendChild(style);
    document.body.appendChild(probe);
    const width = getComputedStyle(probe).width;
    style.remove();
    probe.remove();
    this.record('runtime <style> elements apply under the CSP', width === '123px', { width });
  }

  private async run(): Promise<Step[]> {
    this.styleProbe();
    const env = (name: string) => invoke<string | null>('ipc_bench_env', { name });
    const [host, port, user, password] = await Promise.all([
      env('QAPS_E2E_HOST'),
      env('QAPS_E2E_PORT'),
      env('QAPS_E2E_USER'),
      env('QAPS_E2E_PASSWORD'),
    ]);
    const input: ProfileInput = {
      ...DEFAULT_PROFILE,
      name: `e2e ${Date.now()}`,
      environment: 'development',
      host: host ?? '127.0.0.1',
      port: Number(port ?? 33306),
      username: user ?? 'qaps_e2e',
      tlsMode: 'required',
      passwordStorage: 'keyring',
      connectTimeoutMs: 5_000,
    };

    const before = await this.profiles.list();
    const created = await this.profiles.create(input, password);
    try {
      await this.lifecycle(input, password, created.id, before.length);
    } finally {
      // Never leave test profiles or their history behind, even when a step throws.
      await this.profiles.delete(created.id).catch(() => undefined);
      await this.removeE2eHistory();
    }
    return this.steps();
  }

  private async lifecycle(
    input: ProfileInput,
    password: string | null,
    id: string,
    countBefore: number,
  ): Promise<void> {
    const created = { ...input, id };
    const listed = await this.profiles.list();
    const mine = listed.find((p) => p.id === id);
    this.record('create (keyring)', mine?.name === input.name, id);
    this.record(
      'profile JSON has no password',
      !JSON.stringify(listed).includes(password ?? '\u0000'),
    );
    this.record('list contains it', listed.length === countBefore + 1 && mine !== undefined);

    const ok = await this.profiles.test(input, null, created.id);
    this.record(
      'test with saved keyring password',
      ok.currentUser.startsWith(`${input.username}@`) && ok.tlsCipher !== null,
      ok,
    );

    await this.expectError(
      'test with wrong typed password',
      this.profiles.test(input, 'wrong', created.id),
      (e) => e.category === 'authentication' && e.mysqlCode === 1045,
    );
    await this.expectError(
      'test refused port',
      this.profiles.test({ ...input, port: 1 }, null, null),
      (e) => e.category === 'connection' && e.reason === 'refused',
    );
    await this.expectError(
      'test verify_identity on self-signed',
      this.profiles.test({ ...input, tlsMode: 'verify_identity' }, null, created.id),
      (e) => e.category === 'tls',
    );
    await this.expectError(
      'create rejects bad host',
      this.profiles.create({ ...input, name: 'bad', host: 'a b' }, null),
      (e) => e.category === 'validation' && e.reason === 'host',
    );
    await this.expectError(
      'duplicate name rejected',
      this.profiles.create(input, null),
      (e) => e.category === 'validation' && e.reason === 'name',
    );

    const moved = await this.profiles.update(
      created.id,
      // A 4 s execution deadline for the B13 query checks.
      {
        ...input,
        name: `${input.name} (session)`,
        passwordStorage: 'session',
        queryTimeoutMs: 4_000,
      },
      null,
    );
    this.record('update moves password to session', moved.passwordStorage === 'session');
    const viaSession = await this.profiles.test(moved, null, created.id);
    this.record(
      'test with session password',
      viaSession.currentUser.startsWith(`${input.username}@`),
    );

    // B11: explorer and sessions on the same profile.
    const facts = await this.explorer.open(id);
    this.record('explorer open', facts.currentUser.startsWith(`${input.username}@`), facts);
    const schemas = await this.explorer.schemas(id);
    this.record(
      'explorer schemas',
      schemas.items.some((s) => s.name === 'qaps_test' && !s.system),
      schemas,
    );
    const tables = await this.explorer.tables(id, 'qaps_test');
    this.record(
      'explorer tables + view',
      tables.items.some((t) => t.name === 'codec_values' && t.kind === 'table') &&
        tables.items.some((t) => t.name === 'codec_ids' && t.kind === 'view'),
      tables,
    );
    const columns = await this.explorer.columns(id, 'qaps_test', 'codec_values');
    this.record(
      'explorer columns',
      columns.items[0]?.name === 'id' &&
        columns.items[0]?.key === 'PRI' &&
        columns.items.length === 20,
    );
    const session = await this.explorer.sessionOpen(id);
    this.record(
      'session open',
      session.sessionId.length === 36 && session.connectionId !== facts.connectionId,
      session.sessionId,
    );
    await this.queryChecks(id, session.sessionId);
    const second = await this.explorer.sessionOpen(id);
    await this.lossChecks(id, session, second);

    // B14: a protected profile runs nothing without the per-run confirmation.
    await this.profiles.update(
      created.id,
      {
        ...input,
        name: moved.name,
        passwordStorage: 'session',
        queryTimeoutMs: 4_000,
        protected: true,
      },
      null,
    );
    await this.expectError(
      'protected profile refuses an unconfirmed run',
      this.queries.start(second.sessionId, id, 'SELECT 1', { onBatch: () => undefined }),
      (e) => e.category === 'validation' && e.reason === 'confirmation_required',
    );
    // B28: an unconfirmed run to file is refused too, before it takes the file over.
    const fileDir = await invoke<string | null>('ipc_bench_env', {
      name: 'QAPS_E2E_EXPORT_DIR',
    });
    if (fileDir) {
      const file = await this.exports.beginAt(`${fileDir}/protected.csv`);
      await this.expectError(
        'protected profile refuses an unconfirmed run to file',
        this.queries.start(
          second.sessionId,
          id,
          'SELECT 1',
          { onBatch: () => undefined },
          false,
          undefined,
          file!.exportId,
        ),
        (e) => e.category === 'validation' && e.reason === 'confirmation_required',
      );
      // Still open: the refused run never took it, so the caller removes it.
      this.record(
        'the refused run left the file to its caller',
        (await this.exports.finish(file!.exportId, false)) === 0,
      );
    }
    const confirmed = await this.query(id, second.sessionId, 'SELECT 1', undefined, true);
    this.record('protected profile runs once confirmed', confirmed.run.phase === 'succeeded');
    await this.historyChecks(id, second.sessionId, moved.name);
    this.record('second session close', await this.explorer.sessionClose(second.sessionId));
    this.record('session close', await this.explorer.sessionClose(session.sessionId));
    this.record(
      'closed session id is gone',
      !(await this.explorer.sessionClose(session.sessionId)),
    );
    await this.schemaChecks(id);
    await this.reloadChecks(id);

    // B12: a draft bound to the profile, unbound when the profile goes.
    const tabId = crypto.randomUUID();
    const sql = "SELECT 'é;' -- ✓\n";
    const draft = { tabId, title: 'query-e2e.sql', profileId: id, sql, position: 99 };
    const saved = await this.drafts.save(draft);
    this.record('draft save', saved.profileId === id && saved.sql === sql);
    await this.expectError(
      'oversized draft rejected',
      this.drafts.save({ ...draft, sql: 'x'.repeat(1024 * 1024 + 1) }),
      (e) => e.category === 'validation' && e.reason === 'sql',
    );

    const outcome = await this.profiles.delete(created.id);
    this.record('delete', outcome.deleted && !outcome.secretError, outcome);
    await this.expectError(
      'explorer closed with the profile',
      this.explorer.schemas(id),
      (e) => e.reason === 'not_connected',
    );
    await this.expectError(
      'password gone after delete',
      this.profiles.test(input, null, created.id),
      (e) => e.category === 'authentication',
    );
    const kept = (await this.drafts.list()).find((d) => d.tabId === tabId);
    this.record(
      'draft kept, unbound after profile delete',
      kept?.sql === sql && kept.profileId === null,
    );
    this.record('draft delete', await this.drafts.delete(tabId));

    const after = await this.profiles.list();
    this.record('list back to previous size', after.length === countBefore);

    await this.settings.set('e2e.check', { at: Date.now() });
    const all = await this.settings.getAll();
    this.record('settings round trip', typeof all['e2e.check'] === 'object');
  }
}
