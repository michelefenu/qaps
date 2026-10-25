import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { isTauri } from '@tauri-apps/api/core';
import { AppError } from '../../core/errors/app-error';
import { DraftsIpc } from '../../core/ipc/drafts.ipc';
import { ExplorerIpc, SessionInfo } from '../../core/ipc/explorer.ipc';
import { ConnectionsStore } from '../connections/connections.store';
import { ExplorerStore } from '../connections/explorer.store';
import { DiagnosticContext } from './diagnostics';

/**
 * The tab's own MySQL session (D020); opened on first use, never shared. `discarded`:
 * a statement broke it, and only an explicit Reconnect opens the next one (B14).
 */
export type TabSession =
  | { status: 'none' }
  | { status: 'opening' }
  | { status: 'open'; info: SessionInfo }
  | { status: 'error'; error: AppError }
  | { status: 'discarded'; error: AppError };

/**
 * Recovery actions a message can offer (B14, B17). There is deliberately no Retry
 * (UX_SPEC §4).
 */
export type MessageAction = 'reconnect' | 'test';

/** A notice for the tab's Messages panel. */
export interface TabMessage {
  severity: 'error' | 'info';
  title: string;
  detail: string;
  actions?: MessageAction[];
  /** What happened since, e.g. the result of Reconnect. */
  note?: string;
  /** The error behind the message, for the details view and diagnostics. */
  error?: AppError;
  /** What was known when it happened, for Copy diagnostics (never SQL). */
  context?: DiagnosticContext;
}

/** A message in the tab's log, newest last. */
export interface LoggedMessage extends TabMessage {
  id: number;
  /** `Date.now()` when added. */
  at: number;
}

/** Messages kept per tab; the oldest go first (B17). */
export const MAX_MESSAGES = 100;

export interface QueryTab {
  id: string;
  title: string;
  /** The profile Run uses; `null` = unbound. */
  profileId: string | null;
  /** Current editor text, saved or not. */
  text: string;
  /** What the last Ctrl/Cmd+S stored; `null` = never saved. */
  saved: { text: string; profileId: string | null } | null;
  session: TabSession;
  /** The tab's schema (B21): the session's current one once open; `null` = the profile default. */
  schema: string | null;
  /** The session holds an open transaction, as the server last reported (B26). */
  inTransaction: boolean;
  /** Every notice since the tab opened or was cleared, oldest first (B17). */
  messages: LoggedMessage[];
  /** Set on a table tab (D047): no editor; it shows the table's rows or its structure. */
  table?: TableTabState;
}

export interface TableTabState {
  schema: string;
  table: string;
  view: boolean;
  mode: 'data' | 'structure';
}

const TITLE = /^query-(\d+)\.sql$/;

/**
 * Unsaved editor text kept across a renderer reload (B18, UX_SPEC §8). `sessionStorage`
 * lives as long as the window, not across app restarts, so it is not a second draft
 * store: drafts are still saved only on Ctrl/Cmd+S.
 */
const RECOVERY_KEY = 'qaps.recovery';
const RECOVERY_DEBOUNCE_MS = 300;

interface Recovery {
  tabs: Pick<QueryTab, 'id' | 'title' | 'profileId' | 'text' | 'saved' | 'schema'>[];
  selectedId: string | null;
}

/**
 * Query tabs (B12, D021): each tab is bound to a profile and owns one query session,
 * separate from the explorer's metadata connection. Drafts are written to the local DB
 * only on an explicit save and restored at startup.
 */
@Injectable({ providedIn: 'root' })
export class QueryTabsStore {
  private readonly drafts = inject(DraftsIpc);
  private readonly sessions = inject(ExplorerIpc);
  private readonly connections = inject(ConnectionsStore);
  private readonly explorer = inject(ExplorerStore);
  /** `npm start` without Tauri: tabs work in memory, nothing is stored. */
  readonly persistent = isTauri();

  readonly tabs = signal<QueryTab[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly current = computed(() => this.tabs().find((t) => t.id === this.selectedId()) ?? null);
  /** Last storage failure (restore, save or delete). */
  readonly storageError = signal<AppError | null>(null);

  private nextMessageId = 0;
  private restored = false;

  /** Tabs came back from a renderer reload's recovery copy (shown once by the shell). */
  readonly recovered = signal(false);

  /** In-flight opens by tab id and profile id. */
  private readonly opening = new Map<string, Promise<SessionInfo | AppError>>();

  constructor() {
    // Mirror tabs for a reload (debounced); only after restore, so it never overwrites
    // the copy being restored.
    let timer: ReturnType<typeof setTimeout> | null = null;
    effect(() => {
      const tabs = this.tabs();
      const selectedId = this.selectedId();
      if (!this.restored) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(
        () => writeRecovery({ tabs: tabs.filter((t) => !t.table).map(recoverable), selectedId }),
        RECOVERY_DEBOUNCE_MS,
      );
    });

    // A deleted profile closes its sessions in the backend; unbind its tabs here.
    effect(() => {
      if (!this.connections.loaded()) return;
      const ids = new Set(this.connections.profiles().map((p) => p.id));
      const stale = this.tabs().filter((t) => t.profileId !== null && !ids.has(t.profileId));
      // A table tab means nothing without its profile: close it.
      for (const tab of stale) {
        if (tab.table) void this.close(tab.id);
        else this.bind(tab.id, null);
      }
    });
  }

  isDirty(tab: QueryTab): boolean {
    if (tab.table) return false;
    if (!tab.saved) return tab.text !== '';
    return tab.text !== tab.saved.text || tab.profileId !== tab.saved.profileId;
  }

  /**
   * After a renderer reload, the tabs as they were (unsaved text included); otherwise
   * the saved drafts, or one empty tab.
   */
  async restore(): Promise<void> {
    let tabs: QueryTab[] = [];
    const recovery = readRecovery();
    if (recovery && recovery.tabs.length > 0) {
      tabs = recovery.tabs.map((t) => ({ ...emptyTab(t.id, t.title, t.profileId), ...t }));
      this.recovered.set(tabs.some((t) => this.isDirty(t)));
      this.tabs.update((open) => [...tabs, ...open]);
      this.selectedId.set(
        tabs.some((t) => t.id === recovery.selectedId) ? recovery.selectedId : tabs[0].id,
      );
      this.restored = true;
      return;
    }
    if (this.persistent) {
      try {
        tabs = (await this.drafts.list()).map((d) => ({
          ...emptyTab(d.tabId, d.title, d.profileId),
          schema: d.schema ?? null,
          text: d.sql,
          saved: { text: d.sql, profileId: d.profileId },
        }));
      } catch (err) {
        this.storageError.set(err as AppError);
      }
    }
    // Tabs opened while the drafts were loading stay, after the restored ones.
    this.tabs.update((open) => [...tabs, ...open]);
    if (this.tabs().length === 0) this.add();
    else if (!this.current()) this.selectedId.set(this.tabs()[0].id);
    this.restored = true;
  }

  /**
   * Opens a tab bound to `profileId` and selects it. Default (B31): the active profile,
   * else the current tab's, else the only profile there is.
   */
  add(profileId: string | null = this.defaultProfileId()): QueryTab {
    const numbers = this.tabs().map((t) => Number(TITLE.exec(t.title)?.[1] ?? 0));
    const tab = emptyTab(
      crypto.randomUUID(),
      `query-${Math.max(0, ...numbers) + 1}.sql`,
      profileId,
    );
    this.tabs.update((tabs) => [...tabs, tab]);
    this.selectedId.set(tab.id);
    return tab;
  }

  private defaultProfileId(): string | null {
    const profiles = this.connections.profiles();
    return (
      this.explorer.activeProfileId() ??
      this.current()?.profileId ??
      (profiles.length === 1 ? profiles[0].id : null)
    );
  }

  /** Opens a new, unsaved tab holding `text` (e.g. from history) and selects it. Never runs. */
  openWith(text: string, profileId: string | null): QueryTab {
    const tab = this.add(profileId);
    this.setText(tab.id, text);
    return { ...tab, text };
  }

  /**
   * Selects the table's tab, opening it on Data when there is none (D047). `created`
   * tells the caller to load its rows. Table tabs are never drafts.
   */
  openTable(
    profileId: string,
    schema: string,
    table: string,
    view = false,
  ): { tab: QueryTab; created: boolean } {
    const open = this.tabs().find(
      (t) => t.profileId === profileId && t.table?.schema === schema && t.table.table === table,
    );
    if (open) {
      this.selectedId.set(open.id);
      return { tab: open, created: false };
    }
    const tab = emptyTab(crypto.randomUUID(), table, profileId);
    tab.schema = schema;
    tab.table = { schema, table, view, mode: 'data' };
    this.tabs.update((tabs) => [...tabs, tab]);
    this.selectedId.set(tab.id);
    return { tab, created: true };
  }

  setTableMode(id: string, mode: TableTabState['mode']): void {
    const table = this.find(id)?.table;
    if (table) this.patch(id, { table: { ...table, mode } });
  }

  select(id: string): void {
    if (this.find(id)) this.selectedId.set(id);
  }

  /** Closes the tab, its session and its saved draft. Confirming unsaved text is the caller's job. */
  async close(id: string): Promise<void> {
    const tabs = this.tabs();
    const index = tabs.findIndex((t) => t.id === id);
    if (index === -1) return;
    const tab = tabs[index];
    const rest = tabs.filter((t) => t.id !== id);
    this.tabs.set(rest);
    if (this.selectedId() === id) {
      this.selectedId.set(rest.length > 0 ? rest[Math.min(index, rest.length - 1)].id : null);
    }
    this.closeSession(tab);
    if (tab.saved && this.persistent) {
      await this.drafts.delete(id).then(
        () => this.storageError.set(null),
        (err: AppError) => this.storageError.set(err),
      );
    }
  }

  setText(id: string, text: string): void {
    this.patch(id, { text });
  }

  /** Appends a message to the tab's log; returns its id. */
  addMessage(id: string, message: TabMessage): number {
    const logged = { ...message, id: ++this.nextMessageId, at: Date.now() };
    const tab = this.find(id);
    if (tab) this.patch(id, { messages: [...tab.messages, logged].slice(-MAX_MESSAGES) });
    return logged.id;
  }

  /** Changes one logged message (e.g. a Reconnect note). */
  updateMessage(id: string, messageId: number, changes: Partial<TabMessage>): void {
    const tab = this.find(id);
    if (!tab) return;
    this.patch(id, {
      messages: tab.messages.map((m) => (m.id === messageId ? { ...m, ...changes } : m)),
    });
  }

  clearMessages(id: string): void {
    this.patch(id, { messages: [] });
  }

  /** The newest message, if any. */
  lastMessage(id: string): LoggedMessage | null {
    return this.find(id)?.messages.at(-1) ?? null;
  }

  /** Stores the tab's text and binding (Ctrl/Cmd+S). Returns the error, if any. */
  async save(id: string): Promise<AppError | null> {
    const tab = this.find(id);
    if (!tab) return null;
    if (tab.table) return null;
    const snapshot = { text: tab.text, profileId: tab.profileId };
    if (!this.persistent) {
      this.patch(id, { saved: snapshot });
      return null;
    }
    try {
      const draft = await this.drafts.save({
        tabId: id,
        title: tab.title,
        profileId: snapshot.profileId,
        sql: snapshot.text,
        position: this.tabs().indexOf(tab),
        schema: tab.schema,
      });
      this.storageError.set(null);
      // The backend unbinds a profile deleted meanwhile; edits made since stay dirty.
      this.patch(id, { saved: { text: draft.sql, profileId: draft.profileId } });
      return null;
    } catch (err) {
      this.storageError.set(err as AppError);
      return err as AppError;
    }
  }

  /** Binds the tab to another profile (or none); its current session is closed. */
  bind(id: string, profileId: string | null): void {
    const tab = this.find(id);
    if (!tab || tab.profileId === profileId) return;
    this.closeSession(tab);
    this.patch(id, { profileId, session: { status: 'none' }, schema: null, inTransaction: false });
  }

  /**
   * Chooses the tab's schema (B21). With an open session it runs `USE` there, between
   * statements, and keeps the server's answer; otherwise the next session opens in it.
   * Returns the error, if any; the tab keeps its previous schema then.
   */
  async setSchema(id: string, schema: string): Promise<AppError | null> {
    const tab = this.find(id);
    if (!tab?.profileId) return unbound('Choose a connection for this tab first');
    if (tab.session.status !== 'open') {
      this.patch(id, { schema });
      return null;
    }
    try {
      const now = await this.sessions.sessionUseSchema(
        tab.session.info.sessionId,
        tab.profileId,
        schema,
      );
      this.patch(id, { schema: now });
      return null;
    } catch (err) {
      return err as AppError;
    }
  }

  /** The session reported its transaction state after a statement (B26). */
  noteTransaction(id: string, open: boolean): void {
    const tab = this.find(id);
    if (tab && tab.inTransaction !== open) this.patch(id, { inTransaction: open });
  }

  /** The session reported its schema (a typed `USE`, B21). */
  noteSchema(id: string, schema: string | null): void {
    if (this.find(id)) this.patch(id, { schema });
  }

  /**
   * The tab's open session, opening one if needed. Returns an `AppError` instead of
   * throwing; `password` is a typed password after an authentication failure. A
   * discarded session is not replaced here: that takes `reconnect`.
   */
  async ensureSession(id: string, password: string | null = null): Promise<SessionInfo | AppError> {
    const tab = this.find(id);
    if (!tab) return unbound('The query tab was closed');
    if (!tab.profileId) return unbound('Choose a connection for this tab first');
    if (tab.session.status === 'open') return tab.session.info;
    if (tab.session.status === 'discarded') return tab.session.error;
    const profileId = tab.profileId;
    const key = `${id} ${profileId}`;
    const pending = this.opening.get(key);
    if (pending) return pending;

    this.patch(id, { session: { status: 'opening' } });
    const opened = this.sessions.sessionOpen(profileId, password, tab.schema).then(
      (info) => {
        const now = this.find(id);
        if (now?.profileId !== profileId) {
          // Closed or rebound while connecting: this session has no owner.
          void this.sessions.sessionClose(info.sessionId).catch(() => false);
          return unbound('The tab changed connection while connecting');
        }
        this.patch(id, { session: { status: 'open', info }, schema: info.schema ?? null });
        return info;
      },
      (error: AppError) => {
        if (this.find(id)?.profileId === profileId) {
          this.patch(id, { session: { status: 'error', error } });
        }
        return error;
      },
    );
    this.opening.set(key, opened);
    try {
      return await opened;
    } finally {
      this.opening.delete(key);
    }
  }

  /**
   * The session broke (connection lost, desynchronised or a cancel unconfirmed): it is
   * closed and never reused (D020). Run is refused until `reconnect`.
   */
  discardSession(id: string, error: AppError): void {
    const tab = this.find(id);
    if (!tab) return;
    this.closeSession(tab);
    this.patch(id, { session: { status: 'discarded', error }, inTransaction: false });
  }

  /**
   * Reconnect: replaces the tab's session with a new one. Only the session changes;
   * the editor text, messages and received rows stay, and nothing is run.
   */
  async reconnect(id: string, password: string | null = null): Promise<SessionInfo | AppError> {
    const tab = this.find(id);
    if (!tab) return unbound('The query tab was closed');
    if (tab.session.status === 'opening') return this.ensureSession(id, password);
    this.closeSession(tab);
    this.patch(id, { session: { status: 'none' }, inTransaction: false });
    return this.ensureSession(id, password);
  }

  private closeSession(tab: QueryTab): void {
    if (tab.session.status === 'open') {
      void this.sessions.sessionClose(tab.session.info.sessionId).catch(() => false);
    }
  }

  private find(id: string): QueryTab | undefined {
    return this.tabs().find((t) => t.id === id);
  }

  private patch(id: string, changes: Partial<QueryTab>): void {
    this.tabs.update((tabs) => tabs.map((t) => (t.id === id ? { ...t, ...changes } : t)));
  }
}

function emptyTab(id: string, title: string, profileId: string | null): QueryTab {
  return {
    id,
    title,
    profileId,
    text: '',
    saved: null,
    session: { status: 'none' },
    schema: null,
    inTransaction: false,
    messages: [],
  };
}

function unbound(summary: string): AppError {
  return {
    category: 'validation',
    summary,
    phase: 'connect',
    reason: 'session',
    retrySafety: 'safe',
  };
}

function recoverable(t: QueryTab): Recovery['tabs'][number] {
  return {
    id: t.id,
    title: t.title,
    profileId: t.profileId,
    text: t.text,
    saved: t.saved,
    schema: t.schema,
  };
}

function readRecovery(): Recovery | null {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(RECOVERY_KEY) ?? 'null') as Recovery | null;
    return parsed && Array.isArray(parsed.tabs) ? parsed : null;
  } catch {
    return null;
  }
}

function writeRecovery(recovery: Recovery): void {
  try {
    sessionStorage.setItem(RECOVERY_KEY, JSON.stringify(recovery));
  } catch {
    // Best effort: a full or unavailable store only loses the reload copy.
  }
}
