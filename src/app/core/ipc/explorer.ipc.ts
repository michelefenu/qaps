import { Injectable } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { toAppError } from '../errors/app-error';
import { TlsMode } from './profiles.ipc';

/** Mirrors `db::connection_manager` / `db::metadata` / `commands::explorer` (D020). */
export interface ServerFacts {
  serverVersion: string;
  currentUser: string;
  connectionId: number;
  tlsMode: TlsMode;
  tlsCipher: string | null;
}

export interface Listing<T> {
  items: T[];
  /** More than the backend limit exist; only the first ones are listed. */
  truncated: boolean;
}

export interface SchemaInfo {
  name: string;
  system: boolean;
}

export type TableKind = 'table' | 'view' | 'system_view';

export interface TableInfo {
  name: string;
  kind: TableKind;
  engine: string | null;
  comment: string;
}

export interface ColumnMeta {
  name: string;
  columnType: string;
  nullable: boolean;
  key: string;
  /** `null` = no default (distinct from a `'NULL'` default expression). */
  default: string | null;
  extra: string;
}

export interface SessionInfo extends ServerFacts {
  sessionId: string;
  profileId: string;
}

async function call<T>(
  command: string,
  args: Record<string, unknown>,
  phase: 'connect' | 'receive',
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (err) {
    throw toAppError(err, phase);
  }
}

/** Typed client for explorer and query-session commands. */
@Injectable({ providedIn: 'root' })
export class ExplorerIpc {
  open(profileId: string, password: string | null = null): Promise<ServerFacts> {
    return call('explorer_open', { profileId, password }, 'connect');
  }

  close(profileId: string): Promise<boolean> {
    return call('explorer_close', { profileId }, 'connect');
  }

  schemas(profileId: string): Promise<Listing<SchemaInfo>> {
    return call('explorer_schemas', { profileId }, 'receive');
  }

  tables(profileId: string, schema: string): Promise<Listing<TableInfo>> {
    return call('explorer_tables', { profileId, schema }, 'receive');
  }

  columns(profileId: string, schema: string, table: string): Promise<Listing<ColumnMeta>> {
    return call('explorer_columns', { profileId, schema, table }, 'receive');
  }

  sessionOpen(profileId: string, password: string | null = null): Promise<SessionInfo> {
    return call('session_open', { profileId, password }, 'connect');
  }

  sessionClose(sessionId: string): Promise<boolean> {
    return call('session_close', { sessionId }, 'connect');
  }
}
