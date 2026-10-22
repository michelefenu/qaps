import { DEFAULT_PROFILE, Profile } from '../../core/ipc/profiles.ipc';
import { AppError } from '../../core/errors/app-error';
import { buildDiagnostics, contextFrom, DiagnosticInput } from './diagnostics';
import { IDLE, QueryRun } from './query-state';

const profile: Profile = {
  ...DEFAULT_PROFILE,
  id: 'p1',
  name: 'db-prod',
  environment: 'production',
  host: 'db.internal.example',
  username: 'ops_admin',
  protected: true,
  sortOrder: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};
const session = {
  sessionId: 's1',
  profileId: 'p1',
  serverVersion: '8.4.11',
  currentUser: 'ops_admin@10.0.0.%',
  connectionId: 4242,
  tlsMode: 'verify_identity' as const,
  tlsCipher: 'TLS_AES_256_GCM_SHA384',
};
const error: AppError = {
  category: 'sql',
  summary: 'The server rejected the statement',
  phase: 'execute',
  mysqlCode: 1064,
  sqlState: '42000',
  driverMessage: "You have an error in your SQL syntax near 'SECRET_LITERAL' for 'ops_admin'",
  retrySafety: 'safe',
  queryId: 'q-1',
  elapsedMs: 12,
};
const run: QueryRun = {
  ...IDLE,
  phase: 'failed',
  queryId: 'q-1',
  elapsedMs: 12,
  error,
  cancel: { reason: 'stop', status: 'confirmed', latencyMs: 6 },
};
const input: DiagnosticInput = {
  title: 'The server rejected the statement',
  at: Date.UTC(2026, 9, 22, 12, 0, 0),
  error,
  context: contextFrom(profile, session, run),
  app: { name: 'threshold-sql', version: '0.1.0' },
  platform: 'MacIntel',
};

describe('diagnostics', () => {
  it('holds the troubleshooting facts and nothing sensitive by default', () => {
    const text = buildDiagnostics(input, { includeTarget: false, includeServerMessage: false });
    for (const fact of [
      'App: threshold-sql 0.1.0',
      'Time: 2026-10-22T12:00:00.000Z',
      'Category: sql',
      'MySQL code: 1064',
      'SQLSTATE: 42000',
      'Query id: q-1',
      'Cancellation: stop · confirmed · 6 ms',
      'Environment: production',
      'Protected: yes',
      'Server version: 8.4.11',
      'Connection id: 4242',
      'Encrypted: yes',
      'Server message: [not included]',
      'Host: [not included]',
    ]) {
      expect(text).toContain(fact);
    }
    for (const secret of ['SECRET_LITERAL', 'ops_admin', 'db.internal.example', '10.0.0.']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain(
      'Not included: SQL text, passwords and result values, host and user names, server messages.',
    );
  });

  it('adds host, user and the server message only when asked', () => {
    const text = buildDiagnostics(input, { includeTarget: true, includeServerMessage: true });
    expect(text).toContain('Host: db.internal.example:3306');
    expect(text).toContain('User: ops_admin');
    expect(text).toContain('Server account: ops_admin@10.0.0.%');
    expect(text).toContain("near 'SECRET_LITERAL'");
    expect(text).toContain('Not included: SQL text, passwords and result values.');
  });

  it('works without a session or a run', () => {
    const text = buildDiagnostics(
      { ...input, context: contextFrom(profile, null, null), error: undefined },
      { includeTarget: false, includeServerMessage: false },
    );
    expect(text).not.toContain('[Error]');
    expect(text).not.toContain('[Statement]');
    expect(text).toContain('Environment: production');
  });
});
