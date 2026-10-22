import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { AppError, toAppError } from '../errors/app-error';

/** Mirrors `persistence::profiles` and `commands::profiles` in src-tauri (D018, D019). */
export type Environment = 'local' | 'development' | 'staging' | 'production';
export type TlsMode = 'verify_identity' | 'verify_ca' | 'required' | 'disabled';
export type PasswordStorage = 'keyring' | 'session' | 'none';

export interface ProfileInput {
  name: string;
  environment: Environment;
  host: string;
  port: number;
  username: string;
  defaultSchema: string | null;
  tlsMode: TlsMode;
  protected: boolean;
  passwordStorage: PasswordStorage;
  connectTimeoutMs: number;
  /** `null` = no execution deadline. */
  queryTimeoutMs: number | null;
}

export interface Profile extends ProfileInput {
  id: string;
  sortOrder: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface TestConnectionResult {
  elapsedMs: number;
  serverVersion: string;
  currentUser: string;
  connectionId: number;
  tlsMode: TlsMode;
  /** `null` = the session is not encrypted. */
  tlsCipher: string | null;
}

export interface DeleteOutcome {
  deleted: boolean;
  secretError?: AppError;
}

export const DEFAULT_PROFILE: ProfileInput = {
  name: '',
  environment: 'local',
  host: '127.0.0.1',
  port: 3306,
  username: '',
  defaultSchema: null,
  tlsMode: 'verify_identity',
  protected: false,
  passwordStorage: 'keyring',
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 60_000,
};

/**
 * Only the editable fields. The backend rejects unknown fields (`deny_unknown_fields`),
 * so passing a full `Profile` (with id/timestamps) must go through this first.
 */
export function toProfileInput(p: ProfileInput): ProfileInput {
  return {
    name: p.name,
    environment: p.environment,
    host: p.host,
    port: p.port,
    username: p.username,
    defaultSchema: p.defaultSchema,
    tlsMode: p.tlsMode,
    protected: p.protected,
    passwordStorage: p.passwordStorage,
    connectTimeoutMs: p.connectTimeoutMs,
    queryTimeoutMs: p.queryTimeoutMs,
  };
}

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  phase: 'persist' | 'connect',
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toAppError(err, phase);
  }
}

/**
 * Typed client for profile commands. `password` is sent only when the user typed one
 * (`null` keeps the saved password); it is never returned by the backend.
 */
@Injectable({ providedIn: 'root' })
export class ProfilesIpc {
  list(): Promise<Profile[]> {
    return call('profiles_list', {}, 'persist');
  }

  create(input: ProfileInput, password: string | null): Promise<Profile> {
    return call('profile_create', { input: toProfileInput(input), password }, 'persist');
  }

  update(id: string, input: ProfileInput, password: string | null): Promise<Profile> {
    return call('profile_update', { id, input: toProfileInput(input), password }, 'persist');
  }

  delete(id: string): Promise<DeleteOutcome> {
    return call('profile_delete', { id }, 'persist');
  }

  test(
    input: ProfileInput,
    password: string | null,
    profileId: string | null,
  ): Promise<TestConnectionResult> {
    return call('profile_test', { input: toProfileInput(input), password, profileId }, 'connect');
  }
}
