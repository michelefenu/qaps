import { AppError, canOfferRetry, isAppError, toAppError } from './app-error';

const sample: AppError = {
  category: 'timeout',
  summary: 'The operation took longer than its time limit',
  phase: 'execute',
  reason: 'lock_wait',
  mysqlCode: 1205,
  sqlState: 'HY000',
  driverMessage: 'Lock wait timeout exceeded',
  retrySafety: 'unknown',
};

describe('AppError', () => {
  it('recognises the Rust contract and rejects other shapes', () => {
    expect(isAppError(sample)).toBe(true);
    expect(isAppError({ ...sample, category: 'nope' })).toBe(false);
    expect(isAppError('boom')).toBe(false);
    expect(isAppError(null)).toBe(false);
  });

  it('wraps unknown rejections as internal without promoting their text to the summary', () => {
    const e = toAppError(new Error('command settings_set not found'), 'persist');
    expect(e.category).toBe('internal');
    expect(e.phase).toBe('persist');
    expect(e.summary).not.toContain('settings_set');
    expect(e.driverMessage).toBe('command settings_set not found');
    expect(toAppError(sample)).toBe(sample);
  });

  it('never offers retry for unknown outcomes', () => {
    expect(canOfferRetry({ ...sample, retrySafety: 'safe' })).toBe(true);
    expect(canOfferRetry({ ...sample, category: 'outcome_unknown', retrySafety: 'safe' })).toBe(
      false,
    );
    expect(canOfferRetry(sample)).toBe(false);
  });
});
