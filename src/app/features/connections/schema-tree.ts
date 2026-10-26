import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { Profile } from '../../core/ipc/profiles.ipc';
import { IconButton } from '../../shared/ui/button';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { AppDialog } from '../../shared/ui/dialog';
import { EnvBadge } from '../../shared/ui/env-badge';
import { Icon, IconName } from '../../shared/ui/icon';
import { ConnectionsStore } from './connections.store';
import { ExplorerStore, Load, schemaKey, tableKey } from './explorer.store';
import { askPassword } from './password-dialog';
import { ProfileDialog, ProfileDialogData } from './profile-dialog';

type RowKind = 'profile' | 'schema' | 'group' | 'table' | 'column' | 'status';

/** One visible row of the flattened tree. */
interface Row {
  key: string;
  parent: string | null;
  level: number;
  kind: RowKind;
  label: string;
  detail?: string;
  /** Tooltip; defaults to label + detail. */
  title?: string;
  icon?: IconName;
  expandable: boolean;
  expanded: boolean;
  muted?: boolean;
  profile: Profile;
  schema?: string;
  table?: string;
  /** Status rows: loading / error / empty / truncated. */
  status?: 'loading' | 'error' | 'empty' | 'truncated';
  error?: AppError;
}

/** A table or view selected from the tree. */
export interface TableRef {
  profileId: string;
  schema: string;
  table: string;
  /** A view's tab has no indexes, keys or edit actions. */
  kind?: 'view';
}

/** Rows shown by a table preview (B29). */
export const PREVIEW_ROWS = 1000;

/** `SELECT * FROM \`schema\`.\`table\` LIMIT 1000`, names quoted with doubled backticks. */
export function previewSql({ schema, table }: Pick<TableRef, 'schema' | 'table'>): string {
  const q = (name: string) => '`' + name.replaceAll('`', '``') + '`';
  return `SELECT * FROM ${q(schema)}.${q(table)} LIMIT ${PREVIEW_ROWS}`;
}

/** Host, port and connect timeout for error wording. */
const target = (p: Profile) => ({ host: p.host, port: p.port, timeoutMs: p.connectTimeoutMs });

/**
 * Connections and schema tree (WAI-ARIA tree, B11). One tab stop; arrows move,
 * Right/Left expand/collapse or go to child/parent, Home/End, Enter activates. A row
 * click selects; its chevron, or a double-click on a row with no other action, expands or
 * collapses. On a table or view, double-click or Enter opens its table tab (D047). A profile connects only from its plug button,
 * Enter or double-click, never on a single click (D046, D048).
 */
@Component({
  selector: 'app-schema-tree',
  imports: [IconButton, Icon, EnvBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './schema-tree.html',
  styleUrl: './schema-tree.scss',
})
export class SchemaTree {
  protected readonly connections = inject(ConnectionsStore);
  protected readonly explorer = inject(ExplorerStore);
  private readonly dialog = inject(AppDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Filters profiles by name/host/user and loaded table or view names. */
  readonly filter = input('');
  /** Double-click or Enter on a table or view. */
  readonly openTable = output<TableRef>();
  protected readonly focusedKey = signal<string | null>(null);
  /** Tables/Views groups are open by default; this records the closed ones. */
  private readonly closedGroups = signal<ReadonlySet<string>>(new Set());
  protected readonly notice = signal<string | null>(null);

  private readonly loadTableSearch = effect(() => {
    if (!this.filter().trim()) return;
    const states = this.explorer.connectionState();
    for (const p of this.connections.profiles()) {
      if (states[p.id]?.status === 'connected') void this.explorer.searchTables(p.id);
    }
  });

  protected readonly rows = computed<Row[]>(() => {
    const q = this.filter().trim().toLowerCase();
    const out: Row[] = [];
    const states = this.explorer.connectionState();
    for (const p of this.connections.profiles()) {
      const state = states[p.id];
      const profileMatches = !q || `${p.name} ${p.host} ${p.username}`.toLowerCase().includes(q);
      const matchingSchemas = q ? this.matchingSchemas(p.id, q) : new Set<string>();
      if (!profileMatches && matchingSchemas.size === 0) continue;
      const expanded = this.explorer.isExpanded(p.id) || matchingSchemas.size > 0;
      out.push({
        key: p.id,
        parent: null,
        level: 1,
        kind: 'profile',
        label: p.name,
        title: `${p.name} - ${p.username}@${p.host}:${p.port}`,
        icon: 'database',
        // D046: only a live connection has children; a click never connects.
        expandable: state?.status === 'connected',
        expanded,
        profile: p,
      });
      if (!expanded && state?.status !== 'connecting' && state?.status !== 'error') continue;
      if (state?.status === 'connecting')
        out.push(this.status(p, p.id, 2, 'loading', 'Connecting…'));
      else if (state?.status === 'error')
        out.push(
          this.status(
            p,
            p.id,
            2,
            'error',
            describeError(state.error, target(p)).title,
            state.error,
          ),
        );
      else if (state?.status === 'connected')
        this.schemaRows(out, p, q, profileMatches, matchingSchemas);
    }
    return out;
  });

  protected readonly tabStop = computed(() => {
    const rows = this.rows();
    const key = this.focusedKey();
    return rows.some((r) => r.key === key) ? key : (rows[0]?.key ?? null);
  });

  private matchingSchemas(profileId: string, q: string): ReadonlySet<string> {
    const schemas = this.explorer.schemas()[profileId];
    if (schemas?.status !== 'loaded') return new Set();
    return new Set(
      schemas.items.flatMap((schema) => {
        const tables = this.explorer.tables()[schemaKey(profileId, schema.name)];
        const matches =
          schema.name.toLowerCase().includes(q) ||
          (tables?.status === 'loaded' &&
            tables.items.some((table) => table.name.toLowerCase().includes(q)));
        return matches ? [schema.name] : [];
      }),
    );
  }

  private schemaRows(
    out: Row[],
    p: Profile,
    q: string,
    profileMatches: boolean,
    matchingSchemas: ReadonlySet<string>,
  ): void {
    const load = this.explorer.schemas()[p.id];
    if (!this.statusRow(out, p, p.id, 2, load, 'No schemas visible to this account.')) return;
    if (load?.status !== 'loaded') return;
    for (const s of load.items) {
      if (!profileMatches && !matchingSchemas.has(s.name)) continue;
      const key = schemaKey(p.id, s.name);
      const expanded = this.explorer.isExpanded(key) || matchingSchemas.has(s.name);
      out.push({
        key,
        parent: p.id,
        level: 2,
        kind: 'schema',
        label: s.name,
        detail: s.system ? 'system' : undefined,
        icon: 'database',
        expandable: true,
        expanded,
        muted: s.system,
        profile: p,
        schema: s.name,
      });
      if (expanded) this.tableRows(out, p, s.name, key, profileMatches ? '' : q);
    }
    if (load.truncated)
      out.push(this.status(p, p.id, 2, 'truncated', 'Only the first 5,000 schemas are listed.'));
  }

  private tableRows(out: Row[], p: Profile, schema: string, parent: string, q = ''): void {
    const load = this.explorer.tables()[parent];
    if (!this.statusRow(out, p, parent, 3, load, 'No tables or views.')) return;
    if (load?.status !== 'loaded') return;
    const visible = q
      ? load.items.filter((table) => table.name.toLowerCase().includes(q))
      : load.items;
    const groups: [string, string, typeof load.items][] = [
      ['tables', 'Tables', visible.filter((t) => t.kind === 'table')],
      ['views', 'Views', visible.filter((t) => t.kind !== 'table')],
    ];
    for (const [id, label, items] of groups) {
      if (items.length === 0) continue;
      const key = `${parent}\u0000#${id}`;
      const expanded = q !== '' || !this.closedGroups().has(key);
      out.push({
        key,
        parent,
        level: 3,
        kind: 'group',
        label,
        detail: String(items.length),
        expandable: true,
        expanded,
        profile: p,
        schema,
      });
      if (!expanded) continue;
      for (const t of items) {
        const tkey = tableKey(p.id, schema, t.name);
        const texpanded = this.explorer.isExpanded(tkey);
        out.push({
          key: tkey,
          parent: key,
          level: 4,
          kind: 'table',
          label: t.name,
          detail: t.kind === 'table' ? undefined : 'view',
          icon: 'table',
          expandable: true,
          expanded: texpanded,
          profile: p,
          schema,
          table: t.name,
        });
        if (texpanded) this.columnRows(out, p, schema, t.name, tkey);
      }
    }
    if (load.truncated)
      out.push(this.status(p, parent, 3, 'truncated', 'Only the first 5,000 tables are listed.'));
  }

  private columnRows(out: Row[], p: Profile, schema: string, table: string, parent: string): void {
    const load = this.explorer.columns()[parent];
    if (!this.statusRow(out, p, parent, 5, load, 'No columns.')) return;
    if (load?.status !== 'loaded') return;
    for (const c of load.items) {
      const flags = [
        c.key === 'PRI' ? 'PK' : c.key === 'UNI' ? 'unique' : '',
        c.nullable ? '' : 'not null',
      ]
        .filter(Boolean)
        .join(', ');
      out.push({
        key: `${parent}\u0000${c.name}`,
        parent,
        level: 5,
        kind: 'column',
        label: c.name,
        detail: `${c.columnType}${flags ? ` · ${flags}` : ''}`,
        expandable: false,
        expanded: false,
        profile: p,
        schema,
        table,
      });
    }
  }

  /** Adds a loading/error/empty row; returns whether children can be rendered. */
  private statusRow<T>(
    out: Row[],
    p: Profile,
    parent: string,
    level: number,
    load: Load<T> | undefined,
    empty: string,
  ): boolean {
    if (!load || load.status === 'loading') {
      out.push(this.status(p, parent, level, 'loading', 'Loading…'));
      return false;
    }
    if (load.status === 'error') {
      out.push(
        this.status(
          p,
          parent,
          level,
          'error',
          describeError(load.error, target(p)).title,
          load.error,
        ),
      );
      return false;
    }
    if (load.items.length === 0) {
      out.push(this.status(p, parent, level, 'empty', empty));
      return false;
    }
    return true;
  }

  private status(
    p: Profile,
    parent: string,
    level: number,
    status: Row['status'],
    label: string,
    error?: AppError,
  ): Row {
    return {
      key: `${parent}\u0000@${status}`,
      parent,
      level,
      kind: 'status',
      label,
      expandable: false,
      expanded: false,
      profile: p,
      status,
      error,
      muted: true,
    };
  }

  // ---- actions -----------------------------------------------------------------

  /** A row name click only moves the tree selection. */
  protected select(row: Row): void {
    this.focusedKey.set(row.key);
  }

  /** The chevron action, also used by tree keyboard navigation. */
  protected async toggle(row: Row): Promise<void> {
    switch (row.kind) {
      case 'profile':
        return this.toggleProfile(row.profile);
      case 'schema':
        return this.explorer.toggleSchema(row.profile.id, row.schema!);
      case 'group':
        this.toggleGroup(row.key);
        return;
      case 'table':
        return this.explorer.toggleTable(row.profile.id, row.schema!, row.table!);
      case 'status':
        if (row.status === 'error') return this.retry(row);
    }
  }

  protected open(row: Row): void {
    // Like Enter, double-click connects a disconnected profile; it never disconnects (D048).
    if (row.kind === 'profile' && !this.connected(row.profile) && !this.connecting(row.profile))
      void this.connect(row.profile);
    // Rows without an action of their own (schema, group, connected profile) expand or collapse.
    else if (row.kind !== 'table' && row.expandable) void this.toggle(row);
    if (row.kind !== 'table') return;
    this.openTable.emit({
      profileId: row.profile.id,
      schema: row.schema!,
      table: row.table!,
      ...(row.detail === 'view' ? { kind: 'view' as const } : {}),
    });
  }

  /** Expands or collapses a connected profile; a disconnected one stays as it is (D046). */
  private toggleProfile(p: Profile): void {
    if (!this.connected(p)) return;
    this.explorer.activeProfileId.set(p.id);
    this.explorer.expanded.update((s) => {
      const next = new Set(s);
      if (next.has(p.id)) next.delete(p.id);
      else next.add(p.id);
      return next;
    });
  }

  /** The row's connect/disconnect button, and Enter on a disconnected profile. */
  protected toggleConnection(p: Profile): Promise<void> {
    return this.connected(p) ? this.explorer.disconnect(p.id) : this.connect(p);
  }

  /** Connects; asks for a password when the server rejects the saved (or missing) one. */
  async connect(p: Profile): Promise<void> {
    const error = await this.explorer.connect(p.id);
    if (error?.category !== 'authentication' || p.passwordStorage === 'none') return;
    const password = await askPassword(this.dialog, p);
    if (password) await this.explorer.connect(p.id, password);
  }

  protected async retry(row: Row): Promise<void> {
    const p = row.profile;
    if (row.parent === p.id && !row.schema) return this.explorer.refreshConnection(p.id);
    if (row.table) return this.explorer.refreshTable(p.id, row.schema!, row.table);
    if (row.schema) return this.explorer.refreshSchema(p.id, row.schema);
    return this.explorer.refreshConnection(p.id);
  }

  protected refresh(row: Row): Promise<void> {
    const p = row.profile;
    if (row.kind === 'table') return this.explorer.refreshTable(p.id, row.schema!, row.table!);
    if (row.kind === 'schema') return this.explorer.refreshSchema(p.id, row.schema!);
    return this.explorer.refreshConnection(p.id);
  }

  protected connected(p: Profile): boolean {
    return this.explorer.connectionState()[p.id]?.status === 'connected';
  }

  protected connecting(p: Profile): boolean {
    return this.explorer.connectionState()[p.id]?.status === 'connecting';
  }

  protected edit(p: Profile): void {
    this.dialog.open<ProfileDialog, ProfileDialogData>(ProfileDialog, {
      label: 'Edit connection',
      data: { profile: p },
    });
  }

  protected async remove(p: Profile): Promise<void> {
    const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
      label: 'Delete connection',
      data: {
        title: 'Delete connection',
        message: `Delete “${p.name}”? Its saved password is removed from the system keychain too, and its open sessions are closed.`,
        confirmLabel: 'Delete',
        danger: true,
      },
    });
    if (!(await firstValueFrom(ref.closed))) return;
    try {
      const outcome = await this.connections.remove(p.id);
      await this.explorer.disconnect(p.id);
      this.notice.set(
        outcome.secretError
          ? `“${p.name}” was deleted, but its saved password could not be removed: ${describeError(outcome.secretError).title}.`
          : null,
      );
    } catch (err) {
      this.notice.set(describeError(err as AppError).title);
    }
  }

  private toggleGroup(key: string): void {
    this.closedGroups.update((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // ---- keyboard ------------------------------------------------------------------

  protected onKeydown(event: KeyboardEvent): void {
    const rows = this.rows();
    // The row that received the key, falling back to the remembered tab stop.
    const current = (event.currentTarget as HTMLElement | null)?.dataset['key'] ?? this.tabStop();
    const index = rows.findIndex((r) => r.key === current);
    if (index < 0) return;
    const row = rows[index];
    const move = (i: number) => {
      const target = rows[Math.max(0, Math.min(rows.length - 1, i))];
      this.focus(target.key);
    };
    switch (event.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(rows.length - 1);
        break;
      case 'ArrowRight':
        if (row.expandable && !row.expanded) void this.toggle(row);
        else if (row.expanded && rows[index + 1]?.parent === row.key) move(index + 1);
        break;
      case 'ArrowLeft':
        if (row.expandable && row.expanded) void this.toggle(row);
        else if (row.parent) this.focus(row.parent);
        break;
      case 'Enter':
        if (row.kind === 'table') this.open(row);
        else if (row.kind === 'profile' && !this.connected(row.profile))
          void this.toggleConnection(row.profile);
        else void this.toggle(row);
        break;
      case ' ':
        void this.toggle(row);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  private focus(key: string): void {
    this.focusedKey.set(key);
    queueMicrotask(() => {
      // Keys contain NUL separators: compare attributes instead of building a selector.
      const rows = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-key]');
      Array.from(rows)
        .find((el) => el.dataset['key'] === key)
        ?.focus();
    });
  }
}
