/**
 * Mirrors `errors::AppError` in src-tauri (TECHNICAL_ARCHITECTURE §7, D018).
 * Rust classifies; the UI owns wording. Never show `driverMessage` as the headline.
 */
export type ErrorCategory =
  | 'connection'
  | 'authentication'
  | 'tls'
  | 'timeout'
  | 'cancelled'
  | 'sql'
  | 'permission'
  | 'protocol'
  | 'storage'
  | 'internal'
  | 'outcome_unknown'
  | 'validation';

export type ErrorPhase = 'connect' | 'authenticate' | 'execute' | 'receive' | 'cancel' | 'persist';

export type RetrySafety = 'safe' | 'unsafe' | 'unknown';

export interface AppError {
  category: ErrorCategory;
  summary: string;
  phase: ErrorPhase;
  /** Machine-readable sub-cause, e.g. `refused`, `dns_or_io`, `keyring_unavailable`, or the invalid field. */
  reason?: string;
  mysqlCode?: number;
  sqlState?: string;
  driverMessage?: string;
  retrySafety: RetrySafety;
  queryId?: string;
  elapsedMs?: number;
  suggestion?: string;
}

const CATEGORIES: readonly ErrorCategory[] = [
  'connection',
  'authentication',
  'tls',
  'timeout',
  'cancelled',
  'sql',
  'permission',
  'protocol',
  'storage',
  'internal',
  'outcome_unknown',
  'validation',
];

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<AppError>;
  return (
    typeof v.category === 'string' &&
    CATEGORIES.includes(v.category) &&
    typeof v.summary === 'string' &&
    typeof v.phase === 'string' &&
    typeof v.retrySafety === 'string'
  );
}

/**
 * Normalises a rejected `invoke` (or any thrown value) into an AppError. Non-contract
 * values become `internal` with the original text as the driver message, never as the
 * summary.
 */
export function toAppError(error: unknown, phase: ErrorPhase = 'execute'): AppError {
  if (isAppError(error)) return error;
  const text = error instanceof Error ? error.message : String(error);
  return {
    category: 'internal',
    summary: 'Something went wrong inside Threshold SQL',
    phase,
    driverMessage: text,
    retrySafety: 'unknown',
  };
}

/** Whether the UI may offer a Retry action (never automatic). */
export function canOfferRetry(error: AppError): boolean {
  return error.retrySafety === 'safe' && error.category !== 'outcome_unknown';
}
