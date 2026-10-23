import { AppError } from '../../core/errors/app-error';
import { IconName } from '../../shared/ui/icon';
import { describeError } from '../../core/errors/error-messages';
import { ColumnInfo } from '../../core/ipc/cell-value';
import {
  CancelReason,
  CancelSummary,
  CapReason,
  ExportOutcome,
  ServerWarning,
  StreamMessage,
} from '../../core/ipc/row-stream';

/**
 * A query tab's execution state (UX_SPEC §3, D022): an explicit state machine, never
 * derived from a spinner. Final state and cancellation certainty are separate fields.
 */
export type QueryPhase =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'running'
  | 'receiving'
  | 'cancellation_requested'
  | 'cancelled'
  | 'timed_out'
  | 'succeeded'
  | 'failed'
  | 'disconnected'
  | 'outcome_unknown';

/** One result set: its columns, then its server summary once it ends. */
export interface ResultSummary {
  columns: ColumnInfo[];
  affectedRows?: number;
  warnings?: number;
  lastInsertId?: number;
}

export interface CancelState {
  reason: CancelReason;
  /** `requested`: KILL QUERY sent or about to be; the statement may still run. */
  status: 'requested' | CancelSummary['status'];
  latencyMs?: number;
  error?: AppError;
}

/** The result cap was reached (D024): only the first rows are kept. */
export interface Truncation {
  reason: CapReason;
  rowsRetained: number;
  maxRows: number;
  maxBytes: number;
  /** Read from the server and dropped so far; final once the run ended. */
  rowsDiscarded: number;
}

export interface QueryRun {
  phase: QueryPhase;
  queryId: string | null;
  /** `performance.now()` when the statement was sent, for the live clock. */
  startedAt: number | null;
  /** Rust's monotonic duration, set on `ended`. */
  elapsedMs: number | null;
  /** Rows received so far (Rust's counter). */
  rows: number;
  results: ResultSummary[];
  warnings: ServerWarning[];
  warningsTruncated: boolean;
  error: AppError | null;
  cancel: CancelState | null;
  truncation: Truncation | null;
  /** Run to file (B28): the chosen file's name; rows go there, not to the grid. */
  toFile: string | null;
  /** Run to file: what became of the file, set on `ended`. */
  export: ExportOutcome | null;
}

export type QueryEvent =
  /** Run pressed; the tab's session is being opened. */
  | { type: 'connect' }
  /** The session is open; the statement is about to be sent. */
  | { type: 'ready'; toFile?: string }
  /** Opening the session or `query_start` failed; nothing ran. */
  | { type: 'rejected'; error: AppError }
  /** Stop pressed (before the backend confirms KILL QUERY was sent). */
  | { type: 'stop' }
  | { type: 'message'; message: StreamMessage; at: number };

export const IDLE: QueryRun = {
  phase: 'idle',
  queryId: null,
  startedAt: null,
  elapsedMs: null,
  rows: 0,
  results: [],
  warnings: [],
  warningsTruncated: false,
  error: null,
  cancel: null,
  truncation: null,
  toFile: null,
  export: null,
};

const ACTIVE: readonly QueryPhase[] = [
  'connecting',
  'running',
  'receiving',
  'cancellation_requested',
];

/** A statement is being prepared or is in flight: Run shows as Stop. */
export const isActive = (phase: QueryPhase) => ACTIVE.includes(phase);

/** The statement was sent and has not ended: Stop can reach it. */
export const isStoppable = (phase: QueryPhase) =>
  phase === 'running' || phase === 'receiving' || phase === 'cancellation_requested';

export function reduce(run: QueryRun, event: QueryEvent): QueryRun {
  switch (event.type) {
    case 'connect':
      return isActive(run.phase) ? run : { ...IDLE, phase: 'connecting' };
    case 'ready':
      return run.phase === 'connecting'
        ? { ...run, phase: 'ready', toFile: event.toFile ?? null }
        : run;
    case 'rejected':
      return run.phase === 'connecting' || run.phase === 'ready'
        ? { ...IDLE, phase: 'failed', error: event.error }
        : run;
    case 'stop':
      return run.phase === 'running' || run.phase === 'receiving'
        ? {
            ...run,
            phase: 'cancellation_requested',
            cancel: { reason: 'stop', status: 'requested' },
          }
        : run;
    case 'message':
      return onMessage(run, event.message, event.at);
  }
}

function onMessage(run: QueryRun, m: StreamMessage, at: number): QueryRun {
  if (m.kind === 'started') {
    return run.phase === 'ready' || run.phase === 'connecting'
      ? {
          ...IDLE,
          phase: 'running',
          queryId: m.queryId ?? null,
          startedAt: at,
          toFile: run.toFile,
        }
      : run;
  }
  // Anything else belongs to the statement in flight; late messages are ignored.
  if (!isStoppable(run.phase)) return run;
  const receiving = run.phase === 'cancellation_requested' ? run.phase : 'receiving';
  switch (m.kind) {
    case 'columns':
      return {
        ...run,
        phase: receiving,
        results: [...run.results, { columns: m.columns }],
      };
    case 'batch':
      return { ...run, phase: receiving, rows: m.rowsTotal };
    case 'exportProgress':
      return { ...run, phase: receiving, rows: m.rows };
    case 'resultEnd': {
      const results = run.results.slice();
      results[m.resultIndex] = {
        ...(results[m.resultIndex] ?? { columns: [] }),
        affectedRows: m.affectedRows,
        warnings: m.warnings,
        lastInsertId: m.lastInsertId,
      };
      return { ...run, results };
    }
    case 'warnings':
      return { ...run, warnings: m.items, warningsTruncated: m.truncated };
    case 'truncated':
      return {
        ...run,
        truncation: {
          reason: m.reason,
          rowsRetained: m.rowsRetained,
          maxRows: m.maxRows,
          maxBytes: m.maxBytes,
          rowsDiscarded: 0,
        },
      };
    case 'transaction':
    case 'schemaChanged':
      // Tab state, not run state: QueryTabsStore records it.
      return run;
    case 'discarding':
      return run.truncation
        ? { ...run, truncation: { ...run.truncation, rowsDiscarded: m.rowsDiscarded } }
        : run;
    case 'cancelRequested':
      return {
        ...run,
        phase: 'cancellation_requested',
        cancel: { reason: m.reason, status: 'requested' },
      };
    case 'cancelFailed':
      // KILL was not delivered: the statement is still running.
      return {
        ...run,
        phase: run.results.length > 0 ? 'receiving' : 'running',
        cancel: { reason: m.reason, status: 'failed', error: m.error },
      };
    case 'ended':
      return {
        ...run,
        phase: m.outcome,
        rows: m.rows,
        elapsedMs: m.elapsedMs,
        error: m.error ?? null,
        cancel: m.cancel ?? (run.cancel?.status === 'requested' ? null : run.cancel),
        export: m.export ?? null,
        truncation: run.truncation && {
          ...run.truncation,
          rowsDiscarded: m.rowsDiscarded ?? run.truncation.rowsDiscarded,
        },
      };
  }
}

/** Short state label for the status bar and tab badge. */
export const PHASE_LABELS: Record<QueryPhase, string> = {
  idle: 'Idle',
  connecting: 'Connecting…',
  ready: 'Ready',
  running: 'Running…',
  receiving: 'Receiving rows…',
  cancellation_requested: 'Stopping…',
  cancelled: 'Cancelled',
  timed_out: 'Timed out',
  succeeded: 'Succeeded',
  failed: 'Failed',
  disconnected: 'Disconnected',
  outcome_unknown: 'Outcome unknown',
};

/** One line for the result cap, e.g. "only the first 100,000 rows kept (row limit) · 4,200 more discarded". */
export function describeTruncation(t: Truncation): string {
  const limit =
    t.reason === 'rows'
      ? `row limit ${t.maxRows.toLocaleString('en-US')}`
      : `memory limit ${Math.round(t.maxBytes / (1024 * 1024))} MiB`;
  return (
    `only the first ${plural(t.rowsRetained, 'row')} kept (${limit})` +
    (t.rowsDiscarded > 0
      ? ` · ${t.rowsDiscarded.toLocaleString('en-US')} more read and discarded`
      : '')
  );
}

/** Icon for each state, shown with its label: never colour alone (UX_SPEC §8). */
export const PHASE_ICONS: Record<QueryPhase, IconName> = {
  idle: 'dots',
  connecting: 'refresh',
  ready: 'dots',
  running: 'play',
  receiving: 'play',
  cancellation_requested: 'stop',
  cancelled: 'stop',
  timed_out: 'clock',
  succeeded: 'check',
  failed: 'alert',
  disconnected: 'power',
  outcome_unknown: 'question',
};

/** `mm:ss.cc`, as in the toolbar mock-up (UX_SPEC §2). */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 10));
  const cs = total % 100;
  const s = Math.floor(total / 100) % 60;
  const m = Math.floor(total / 6000);
  return `${pad(m)}:${pad(s)}.${pad(cs)}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export interface RunMessage {
  severity: 'error' | 'info';
  title: string;
  detail: string;
  /** Reconnect when the run discarded the session. Never a Retry. */
  actions?: 'reconnect'[];
}

/**
 * The run left the tab's session unusable (D022): it is discarded and needs Reconnect.
 * A timed-out run whose KILL could not be delivered was abandoned by the backend
 * (server unreachable, D029); with a confirmed cancel the session is fine.
 */
export const breaksSession = (run: Pick<QueryRun, 'phase' | 'cancel'>) =>
  run.phase === 'disconnected' ||
  run.phase === 'outcome_unknown' ||
  run.cancel?.status === 'unconfirmed' ||
  (run.phase === 'timed_out' && run.cancel?.status === 'failed');

/**
 * Messages-panel wording for a finished run (UX_SPEC §4). Driver text appears only
 * as detail, never as the headline. A run that discarded the session offers Reconnect.
 */
export function describeRun(run: QueryRun, deadlineMs: number | null): RunMessage | null {
  let message = describeOutcome(run, deadlineMs);
  if (message && run.export && !run.export.committed) message = withFileLost(message, run.export);
  return message && breaksSession(run) ? { ...message, actions: ['reconnect'] } : message;
}

/** Run to file (B28): no file was saved; a write failure makes it an error. */
function withFileLost(message: RunMessage, file: ExportOutcome): RunMessage {
  const why = file.error
    ? ` ${describeError(file.error).title}${file.error.driverMessage ? ` (${file.error.driverMessage})` : ''}.`
    : '';
  return {
    ...message,
    severity: file.error ? 'error' : message.severity,
    detail: `${message.detail}\nNo file was saved: the partial ${file.fileName} was removed.${why}`,
  };
}

function describeOutcome(run: QueryRun, deadlineMs: number | null): RunMessage | null {
  const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;
  // Under a second, milliseconds: "in 0 s" read as nothing happened (B25 review).
  const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : seconds(ms));
  const took = run.elapsedMs === null ? '' : ` in ${duration(run.elapsedMs)}`;
  const cancelNote = (): string => {
    const c = run.cancel;
    if (!c) return '';
    switch (c.status) {
      case 'confirmed':
        return ' MySQL confirmed the cancellation.';
      case 'unconfirmed':
        return ' MySQL did not confirm the cancellation within 5 s, so the connection was discarded. Reconnect before running more statements.';
      case 'failed': {
        const why = c.error ? ` (${describeError(c.error).title.toLowerCase()})` : '';
        // Only an unreachable server ends a run as timed_out with a failed cancel (D029).
        return run.phase === 'timed_out'
          ? ` The server could not be reached to cancel it${why}, so Threshold SQL stopped waiting and discarded the connection. Reconnect before running more statements.`
          : ` The cancellation request could not be delivered${why}.`;
      }
      default:
        return '';
    }
  };
  switch (run.phase) {
    case 'succeeded': {
      const last = run.results[run.results.length - 1];
      const hasRows = run.results.some((r) => r.columns.length > 0);
      const warnings = run.results.reduce((n, r) => n + (r.warnings ?? 0), 0);
      const parts = [
        run.export?.committed
          ? `${plural(run.rows, 'row')} written to ${run.export.fileName}`
          : hasRows
            ? plural(run.rows, 'row') + ' received'
            : plural(last?.affectedRows ?? 0, 'row') + ' affected',
      ];
      if (run.truncation) parts.push(describeTruncation(run.truncation));
      if (!hasRows && last?.lastInsertId !== undefined)
        parts.push(`last insert id ${last.lastInsertId}`);
      if (warnings > 0) parts.push(plural(warnings, 'warning'));
      const deadlineMissed =
        run.cancel?.reason === 'deadline' && run.cancel.status === 'failed'
          ? ` The execution deadline passed but the cancellation could not be delivered, so the statement ran to the end.`
          : '';
      return {
        severity: warnings > 0 || deadlineMissed ? 'error' : 'info',
        title: `Statement succeeded${took}`,
        detail:
          parts.join(' · ') +
          (run.warnings.length > 0
            ? '\n' + run.warnings.map((w) => `${w.level} ${w.code}: ${w.message}`).join('\n')
            : '') +
          deadlineMissed,
      };
    }
    case 'failed': {
      const e = run.error;
      if (!e) return null;
      const m = describeError(e);
      const code = e.mysqlCode
        ? `MySQL ${e.mysqlCode}${e.sqlState ? ` (${e.sqlState})` : ''}: ${e.driverMessage ?? ''}`
        : (e.driverMessage ?? '');
      return {
        severity: 'error',
        title: m.title,
        detail: [m.detail, code, m.hint].filter(Boolean).join('\n') + cancelNote(),
      };
    }
    case 'cancelled':
      return {
        severity: 'info',
        title: 'Query cancelled by MySQL',
        detail: `Stopped after ${seconds(run.elapsedMs ?? 0)}; ${plural(run.rows, 'row')} had been received.${cancelNote()}`,
      };
    case 'timed_out': {
      const limit =
        deadlineMs === null ? 'its' : `the ${seconds(deadlineMs).replace(' s', '-second')}`;
      return {
        severity: 'error',
        title: `Query exceeded ${limit} execution limit`,
        detail:
          'Threshold SQL requested cancellation.' +
          cancelNote() +
          ' A timed-out write or DDL statement is not guaranteed to have rolled back.',
      };
    }
    case 'outcome_unknown':
      return {
        severity: 'error',
        title: 'Connection lost before the operation could be confirmed',
        detail:
          'The database may have completed some or all of the operation. Threshold SQL has not retried it. Reconnect and inspect the affected data before running it again.' +
          cancelNote(),
      };
    case 'disconnected': {
      const m = run.error ? describeError(run.error) : null;
      return {
        severity: 'error',
        title: m?.title ?? 'The connection is no longer usable',
        detail:
          (m?.detail ? m.detail + ' ' : '') +
          'Threshold SQL has not retried the statement. Reconnect to open a new connection for this tab.',
      };
    }
    default:
      return null;
  }
}
