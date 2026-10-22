import { AppError } from '../../core/errors/app-error';
import { SessionInfo } from '../../core/ipc/explorer.ipc';
import { Profile } from '../../core/ipc/profiles.ipc';
import { QueryRun } from './query-state';

/**
 * What a message knew when it was added, for Copy diagnostics (B17, D026). It never
 * holds SQL text or credentials; host, user and server messages are kept here but only
 * appear in the report when the user opts in.
 */
export interface DiagnosticContext {
  profile?: Pick<
    Profile,
    'environment' | 'host' | 'port' | 'username' | 'tlsMode' | 'protected' | 'queryTimeoutMs'
  >;
  server?: Pick<SessionInfo, 'serverVersion' | 'connectionId' | 'currentUser' | 'tlsMode'> & {
    encrypted: boolean;
  };
  run?: Pick<QueryRun, 'phase' | 'queryId' | 'elapsedMs' | 'rows' | 'cancel'> & {
    rowsDiscarded?: number;
    resultSets: number;
    warnings: number;
  };
}

export interface DiagnosticOptions {
  /** Host, port, user name and the server's account string. */
  includeTarget: boolean;
  /** The server's or driver's own message text: it can quote SQL and account names. */
  includeServerMessage: boolean;
}

export interface DiagnosticInput {
  title: string;
  at: number;
  error?: AppError;
  context?: DiagnosticContext;
  app: { name: string; version: string } | null;
  platform: string;
}

const REDACTED = '[not included]';

export function contextFrom(
  profile: Profile | null,
  session: SessionInfo | null,
  run: QueryRun | null,
): DiagnosticContext {
  return {
    profile: profile
      ? {
          environment: profile.environment,
          host: profile.host,
          port: profile.port,
          username: profile.username,
          tlsMode: profile.tlsMode,
          protected: profile.protected,
          queryTimeoutMs: profile.queryTimeoutMs,
        }
      : undefined,
    server: session
      ? {
          serverVersion: session.serverVersion,
          connectionId: session.connectionId,
          currentUser: session.currentUser,
          tlsMode: session.tlsMode,
          encrypted: session.tlsCipher !== null,
        }
      : undefined,
    run:
      run && run.phase !== 'idle'
        ? {
            phase: run.phase,
            queryId: run.queryId,
            elapsedMs: run.elapsedMs,
            rows: run.rows,
            cancel: run.cancel,
            rowsDiscarded: run.truncation?.rowsDiscarded,
            resultSets: run.results.length,
            warnings: run.results.reduce((n, r) => n + (r.warnings ?? 0), 0),
          }
        : undefined,
  };
}

/**
 * Plain-text diagnostics for a message (TECHNICAL_ARCHITECTURE §9). Only facts needed
 * to troubleshoot: categories, codes, phases, ids, timings and versions. SQL text is
 * never part of it; host/user and server messages only when opted in.
 */
export function buildDiagnostics(input: DiagnosticInput, options: DiagnosticOptions): string {
  const lines: string[] = ['Threshold SQL diagnostics'];
  const add = (label: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== '') lines.push(`${label}: ${value}`);
  };
  add('App', input.app ? `${input.app.name} ${input.app.version}` : 'unknown');
  add('Platform', input.platform);
  add('Time', new Date(input.at).toISOString());
  add('Message', input.title);

  const e = input.error;
  if (e) {
    lines.push('', '[Error]');
    add('Category', e.category);
    add('Phase', e.phase);
    add('Reason', e.reason);
    add('MySQL code', e.mysqlCode);
    add('SQLSTATE', e.sqlState);
    add('Retry safety', e.retrySafety);
    add('Elapsed', e.elapsedMs !== undefined ? `${e.elapsedMs} ms` : undefined);
    add('Query id', e.queryId);
    if (e.driverMessage) {
      add('Server message', options.includeServerMessage ? oneLine(e.driverMessage) : REDACTED);
    }
  }

  const run = input.context?.run;
  if (run) {
    lines.push('', '[Statement]');
    add('State', run.phase);
    add('Query id', run.queryId);
    add('Elapsed', run.elapsedMs !== null ? `${run.elapsedMs} ms` : undefined);
    add('Rows received', run.rows);
    add('Rows discarded (result limit)', run.rowsDiscarded);
    add('Result sets', run.resultSets);
    add('Warnings', run.warnings || undefined);
    if (run.cancel) {
      add(
        'Cancellation',
        `${run.cancel.reason} · ${run.cancel.status}` +
          (run.cancel.latencyMs !== undefined ? ` · ${run.cancel.latencyMs} ms` : ''),
      );
      if (run.cancel.error) add('Cancellation error', `${run.cancel.error.category}`);
    }
  }

  const p = input.context?.profile;
  const s = input.context?.server;
  if (p || s) {
    lines.push('', '[Connection]');
    add('Environment', p?.environment);
    add('Protected', p ? (p.protected ? 'yes' : 'no') : undefined);
    add('Host', p ? (options.includeTarget ? `${p.host}:${p.port}` : REDACTED) : undefined);
    add('User', p ? (options.includeTarget ? p.username : REDACTED) : undefined);
    add('TLS policy', p?.tlsMode);
    add(
      'Execution limit',
      p ? (p.queryTimeoutMs === null ? 'none' : `${p.queryTimeoutMs} ms`) : undefined,
    );
    add('Server version', s?.serverVersion);
    add('Connection id', s?.connectionId);
    add('Server account', s ? (options.includeTarget ? s.currentUser : REDACTED) : undefined);
    add('Encrypted', s ? (s.encrypted ? 'yes' : 'no') : undefined);
  }

  lines.push(
    '',
    'Not included: SQL text, passwords and result values' +
      (options.includeTarget ? '' : ', host and user names') +
      (options.includeServerMessage ? '' : ', server messages') +
      '.',
  );
  return lines.join('\n');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
