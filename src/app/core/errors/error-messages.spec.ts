import { AppError } from './app-error';
import { describeError } from './error-messages';

const base = (over: Partial<AppError>): AppError => ({
  category: 'connection',
  summary: 'fallback',
  phase: 'connect',
  retrySafety: 'safe',
  ...over,
});

describe('describeError', () => {
  it('gives distinct titles for the connection-test outcomes', () => {
    const target = { host: 'db.example', port: 3306, timeoutMs: 10_000 };
    const titles = [
      base({ category: 'authentication', phase: 'authenticate', mysqlCode: 1045 }),
      base({ reason: 'refused' }),
      base({ reason: 'dns_or_io' }),
      base({ reason: 'unreachable' }),
      base({ category: 'timeout', reason: 'connect_timeout' }),
      base({ category: 'tls', reason: 'certificate' }),
      base({ category: 'tls', reason: 'server_requires_tls' }),
    ].map((e) => describeError(e, target).title);
    expect(new Set(titles).size).toBe(titles.length);
    expect(describeError(base({ reason: 'refused' }), target).detail).toContain('db.example:3306');
    expect(describeError(base({ category: 'timeout' }), target).detail).toContain('10 s');
  });

  it('offers the self-signed hint only for local hosts', () => {
    const tls = base({ category: 'tls', reason: 'certificate' });
    expect(describeError(tls, { host: '127.0.0.1' }).hint).toContain('self-signed');
    expect(describeError(tls, { host: 'localhost' }).hint).toContain('self-signed');
    expect(describeError(tls, { host: 'db.example' }).hint).toBeUndefined();
  });

  it('never uses driver text as the headline', () => {
    const e = base({
      category: 'sql',
      summary: 'MySQL reported an error',
      driverMessage: "You have an error near 'x'",
    });
    expect(describeError(e).title).not.toContain('near');
  });
});
