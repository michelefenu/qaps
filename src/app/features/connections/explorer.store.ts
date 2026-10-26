import { computed, inject, Injectable, signal, WritableSignal } from '@angular/core';
import { AppError } from '../../core/errors/app-error';
import {
  ColumnMeta,
  ExplorerIpc,
  Listing,
  SchemaInfo,
  ServerFacts,
  TableDetails,
  TableInfo,
} from '../../core/ipc/explorer.ipc';
import { ConnectionsStore } from './connections.store';

/** Load state of one tree node's children. */
export type Load<T> =
  | { status: 'loading' }
  | { status: 'loaded'; items: T[]; truncated: boolean }
  | { status: 'error'; error: AppError };

export type ConnectionState =
  | { status: 'connecting' }
  | { status: 'connected'; facts: ServerFacts }
  | { status: 'error'; error: AppError };

const SEP = '\u0000';
export const schemaKey = (profileId: string, schema: string) => `${profileId}${SEP}${schema}`;
export const tableKey = (profileId: string, schema: string, table: string) =>
  `${profileId}${SEP}${schema}${SEP}${table}`;

/**
 * Explorer state (B11): per-profile metadata connection, lazily loaded schemas, tables
 * and columns, expansion, and the active profile shown in the header.
 */
@Injectable({ providedIn: 'root' })
export class ExplorerStore {
  private readonly ipc = inject(ExplorerIpc);
  private readonly connections = inject(ConnectionsStore);

  readonly connectionState = signal<Record<string, ConnectionState>>({});
  readonly schemas = signal<Record<string, Load<SchemaInfo>>>({});
  readonly tables = signal<Record<string, Load<TableInfo>>>({});
  readonly columns = signal<Record<string, Load<ColumnMeta>>>({});
  readonly expanded = signal<ReadonlySet<string>>(new Set());
  /** Table details for completion (foreign keys), by `tableKey`; `null` = the read failed. */
  private readonly details = new Map<string, Promise<TableDetails | null>>();
  readonly activeProfileId = signal<string | null>(null);

  readonly activeProfile = computed(() => {
    const id = this.activeProfileId();
    return this.connections.profiles().find((p) => p.id === id) ?? null;
  });
  readonly activeState = computed(() => {
    const id = this.activeProfileId();
    return id ? (this.connectionState()[id] ?? null) : null;
  });

  isExpanded(key: string): boolean {
    return this.expanded().has(key);
  }

  /** Opens the metadata connection and loads schemas. Returns the error, if any. */
  async connect(profileId: string, password: string | null = null): Promise<AppError | null> {
    this.activeProfileId.set(profileId);
    this.setConnection(profileId, { status: 'connecting' });
    try {
      const facts = await this.ipc.open(profileId, password);
      this.setConnection(profileId, { status: 'connected', facts });
      this.setExpanded(profileId, true);
      await this.loadSchemas(profileId);
      return null;
    } catch (err) {
      const error = err as AppError;
      this.setConnection(profileId, { status: 'error', error });
      return error;
    }
  }

  /**
   * The profile's schemas for the toolbar (B21): opens the metadata connection quietly
   * if needed (not selecting the profile in the header) and loads the list once.
   * Failures stay in `schemas()` or `connectionState()`; nothing is thrown. `password`
   * is for a retry after an authentication failure (B31).
   */
  async ensureSchemas(profileId: string, password: string | null = null): Promise<void> {
    // Checked again after the open: another caller may have started the load meanwhile.
    const pending = () => ['loaded', 'loading'].includes(this.schemas()[profileId]?.status ?? '');
    if (pending()) return;
    if ((await this.openQuietly(profileId, password)) && !pending()) {
      await this.loadSchemas(profileId);
    }
  }

  /**
   * Tables of `schema` for completion (B22): cached once loaded, `[]` when the
   * metadata connection or the read fails. Never throws.
   */
  async tableNames(profileId: string, schema: string): Promise<TableInfo[]> {
    const key = schemaKey(profileId, schema);
    if (this.tables()[key]?.status !== 'loaded' && (await this.openQuietly(profileId))) {
      if (this.tables()[key]?.status !== 'loading') await this.loadTables(profileId, schema);
    }
    const load = this.tables()[key];
    return load?.status === 'loaded' ? load.items : [];
  }

  /** Tables of every loaded non-system schema, for completion without a schema (D049); no I/O. */
  cachedTables(profileId: string): (TableInfo & { schema: string })[] {
    const schemas = this.schemas()[profileId];
    if (schemas?.status !== 'loaded') return [];
    return schemas.items
      .filter((s) => !s.system)
      .flatMap((s) => {
        const load = this.tables()[schemaKey(profileId, s.name)];
        return load?.status === 'loaded' ? load.items.map((t) => ({ ...t, schema: s.name })) : [];
      });
  }

  /** Loads table and view names for every known schema, for the explorer filter. */
  async searchTables(profileId: string): Promise<void> {
    const schemas = this.schemas()[profileId];
    if (schemas?.status !== 'loaded') return;
    await Promise.all(
      schemas.items.map((schema) => {
        const key = schemaKey(profileId, schema.name);
        return this.tables()[key] ? Promise.resolve() : this.loadTables(profileId, schema.name);
      }),
    );
  }

  /** Columns of `schema.table` for completion (B22); same rules as `tableNames`. */
  async columnNames(profileId: string, schema: string, table: string): Promise<ColumnMeta[]> {
    const key = tableKey(profileId, schema, table);
    if (this.columns()[key]?.status !== 'loaded' && (await this.openQuietly(profileId))) {
      if (this.columns()[key]?.status !== 'loading')
        await this.loadColumns(profileId, schema, table);
    }
    const load = this.columns()[key];
    return load?.status === 'loaded' ? load.items : [];
  }

  /**
   * A table's details for completion (D050): read once and kept until a DDL or a
   * disconnect; `null` when it can't be read. Never throws.
   */
  tableDetails(profileId: string, schema: string, table: string): Promise<TableDetails | null> {
    const key = tableKey(profileId, schema, table);
    let details = this.details.get(key);
    if (!details) {
      details = this.openQuietly(profileId).then((open) =>
        open ? this.ipc.tableDetails(profileId, schema, table).catch(() => null) : null,
      );
      this.details.set(key, details);
    }
    return details;
  }

  /**
   * After a DDL ran (D050): forgets the profile's cached tables, columns and details, so
   * completion reads them again when next needed; the tree's open nodes reload now.
   */
  async invalidate(profileId: string): Promise<void> {
    this.forgetChildren(profileId);
    if (this.connectionState()[profileId]?.status === 'connected')
      await this.refreshConnection(profileId);
  }

  /** The schema names already known for `profileId` (no I/O). */
  knownSchemas(profileId: string): string[] {
    const load = this.schemas()[profileId];
    return load?.status === 'loaded' ? load.items.map((s) => s.name) : [];
  }

  /** Opens the metadata connection without selecting the profile; `true` when open. */
  private async openQuietly(profileId: string, password: string | null = null): Promise<boolean> {
    const state = this.connectionState()[profileId]?.status;
    if (state === 'connected') return true;
    if (state === 'connecting') return false;
    this.setConnection(profileId, { status: 'connecting' });
    try {
      const facts = await this.ipc.open(profileId, password);
      this.setConnection(profileId, { status: 'connected', facts });
      return true;
    } catch (err) {
      this.setConnection(profileId, { status: 'error', error: err as AppError });
      return false;
    }
  }

  async disconnect(profileId: string): Promise<void> {
    // The tree collapses at once; the server-side close may wait on a running metadata read.
    const closed = this.ipc.close(profileId).catch(() => false);
    this.connectionState.update((m) => {
      const rest = { ...m };
      delete rest[profileId];
      return rest;
    });
    this.forget(profileId);
    this.setExpanded(profileId, false);
    if (this.activeProfileId() === profileId) this.activeProfileId.set(null);
    await closed;
  }

  async toggleSchema(profileId: string, schema: string): Promise<void> {
    const key = schemaKey(profileId, schema);
    const open = !this.isExpanded(key);
    this.setExpanded(key, open);
    if (open && this.tables()[key]?.status !== 'loaded') await this.loadTables(profileId, schema);
  }

  async toggleTable(profileId: string, schema: string, table: string): Promise<void> {
    const key = tableKey(profileId, schema, table);
    const open = !this.isExpanded(key);
    this.setExpanded(key, open);
    if (open && this.columns()[key]?.status !== 'loaded')
      await this.loadColumns(profileId, schema, table);
  }

  /** Reloads a connection's schemas; expanded schemas/tables reload as well. */
  async refreshConnection(profileId: string): Promise<void> {
    if (this.connectionState()[profileId]?.status !== 'connected') {
      await this.connect(profileId);
      return;
    }
    await this.loadSchemas(profileId);
    const prefix = `${profileId}${SEP}`;
    const reloads: Promise<void>[] = [];
    for (const key of this.expanded()) {
      if (!key.startsWith(prefix)) continue;
      const [, schema, table] = key.split(SEP);
      reloads.push(
        table === undefined
          ? this.loadTables(profileId, schema)
          : this.loadColumns(profileId, schema, table),
      );
    }
    await Promise.all(reloads);
  }

  refreshSchema(profileId: string, schema: string): Promise<void> {
    return this.loadTables(profileId, schema);
  }

  refreshTable(profileId: string, schema: string, table: string): Promise<void> {
    return this.loadColumns(profileId, schema, table);
  }

  private async loadSchemas(profileId: string): Promise<void> {
    await this.load(this.schemas, profileId, () => this.ipc.schemas(profileId));
  }

  private loadTables(profileId: string, schema: string): Promise<void> {
    return this.load(this.tables, schemaKey(profileId, schema), () =>
      this.ipc.tables(profileId, schema),
    );
  }

  private loadColumns(profileId: string, schema: string, table: string): Promise<void> {
    return this.load(this.columns, tableKey(profileId, schema, table), () =>
      this.ipc.columns(profileId, schema, table),
    );
  }

  private async load<T>(
    target: WritableSignal<Record<string, Load<T>>>,
    key: string,
    fetch: () => Promise<Listing<T>>,
  ): Promise<void> {
    target.update((m) => ({ ...m, [key]: { status: 'loading' } }));
    try {
      const { items, truncated } = await fetch();
      target.update((m) => ({ ...m, [key]: { status: 'loaded', items, truncated } }));
    } catch (err) {
      target.update((m) => ({ ...m, [key]: { status: 'error', error: err as AppError } }));
    }
  }

  private setConnection(profileId: string, state: ConnectionState): void {
    this.connectionState.update((m) => ({ ...m, [profileId]: state }));
  }

  private setExpanded(key: string, open: boolean): void {
    this.expanded.update((s) => {
      const next = new Set(s);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  /** Drops cached children of a profile (disconnect). */
  private forget(profileId: string): void {
    const prefix = `${profileId}${SEP}`;
    this.schemas.update((m) =>
      Object.fromEntries(Object.entries(m).filter(([k]) => k !== profileId)),
    );
    this.forgetChildren(profileId);
    this.expanded.update(
      (s) => new Set([...s].filter((k) => k !== profileId && !k.startsWith(prefix))),
    );
  }

  /** Drops a profile's cached tables, columns and details; its schema list stays. */
  private forgetChildren(profileId: string): void {
    const prefix = `${profileId}${SEP}`;
    const drop = <T>(m: Record<string, Load<T>>) =>
      Object.fromEntries(Object.entries(m).filter(([k]) => !k.startsWith(prefix)));
    this.tables.update(drop);
    this.columns.update(drop);
    for (const key of [...this.details.keys()])
      if (key.startsWith(prefix)) this.details.delete(key);
  }
}
