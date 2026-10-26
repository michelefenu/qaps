import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  OnInit,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AppIpc, AppVersion } from '../../core/ipc/app.ipc';
import {
  EDITOR_FRACTION_MAX,
  EDITOR_FRACTION_MIN,
  LayoutPrefsService,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from '../../core/layout/layout-prefs.service';
import { Button, Select } from '../../shared/ui/button';
import { BrandMark } from '../../shared/ui/brand-mark';
import { EnvBadge } from '../../shared/ui/env-badge';
import { AppDialog } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon';
import { Splitter } from '../../shared/ui/splitter';
import { TabItem, TabStrip } from '../../shared/ui/tab-strip';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { ConnectionSidebar } from '../connections/connection-sidebar';
import { ActivityBar, SidebarView } from './activity-bar';
import { QueryHistory } from '../query-history/query-history';
import { ConnectionsStore } from '../connections/connections.store';
import { ExplorerStore } from '../connections/explorer.store';
import { askPassword } from '../connections/password-dialog';
import { previewSql, TableRef } from '../connections/schema-tree';
import { TableTab } from '../table-view/table-tab';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { Profile, ProfilesIpc, toProfileInput } from '../../core/ipc/profiles.ipc';
import { SessionInfo } from '../../core/ipc/explorer.ipc';
import { ExportIpc, ExportStarted } from '../../core/ipc/export.ipc';
import { QueryIpc, RunningQuery } from '../../core/ipc/query.ipc';
import { SettingsIpc } from '../../core/ipc/settings.ipc';
import { HistoryIpc } from '../../core/ipc/history.ipc';
import { runSmokeIfRequested } from '../../core/smoke';
import { QueryTabsStore, TabMessage } from '../query-workspace/query-tabs.store';
import { QueryResults } from '../query-workspace/query-results';
import { QueryRunsStore } from '../query-workspace/query-runs.store';
import {
  breaksSession,
  describeRun,
  describeTruncation,
  formatElapsed,
  isActive,
  PHASE_ICONS,
  PHASE_LABELS,
} from '../query-workspace/query-state';
import { RunRequest, SqlEditor } from '../query-workspace/sql-editor/sql-editor';
import { NameSource } from '../query-workspace/sql-editor/schema-completion';
import { checkStatement, describeStatementCheck } from '../query-workspace/statement-validator';
import { SettingsDialog } from '../settings/settings-dialog';
import { ShortcutsDialog } from './shortcuts';
import { hasRisks, QuitChoice, QuitDialog, QuitDialogData, QuitRisks } from './quit-dialog';
import { listen } from '@tauri-apps/api/event';
import { Announcer } from '../../core/a11y/announcer';
import { confirmRun } from '../query-workspace/run-confirm-dialog';
import { contextFrom } from '../query-workspace/diagnostics';
import { TabMessages } from '../query-workspace/tab-messages';

const RESULT_TABS: TabItem[] = [
  { id: 'results', label: 'Results' },
  { id: 'messages', label: 'Messages' },
  { id: 'info', label: 'Query info' },
];

/** How often statements left by a previous page are checked for their end. */
const ORPHAN_POLL_MS = 1000;

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Main workspace layout (UX_SPEC §2): header, connection sidebar, query tabs, editor
 * toolbar, editor/results split and status bar. F6 / Shift+F6 move between regions.
 * Query tabs are bound to a profile and own a session (B12), run statements (B13) and
 * recover from a discarded session only through Reconnect (B14).
 */
@Component({
  selector: 'app-workspace-shell',
  imports: [
    BrandMark,
    EnvBadge,
    Button,
    Select,
    Icon,
    Splitter,
    TabStrip,
    ActivityBar,
    ConnectionSidebar,
    QueryHistory,
    SqlEditor,
    QueryResults,
    TabMessages,
    TableTab,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-shell.html',
  styleUrl: './workspace-shell.scss',
  host: { '(keydown)': 'onKeydown($event)' },
})
export class WorkspaceShell implements OnInit {
  private readonly ipc = inject(AppIpc);
  private readonly profilesIpc = inject(ProfilesIpc);
  private readonly queryIpc = inject(QueryIpc);
  private readonly exportIpc = inject(ExportIpc);
  private readonly settingsIpc = inject(SettingsIpc);
  private readonly historyIpc = inject(HistoryIpc);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly announcer = inject(Announcer);
  private readonly dialog = inject(AppDialog);
  private readonly layout = inject(LayoutPrefsService);
  protected readonly explorer = inject(ExplorerStore);
  protected readonly connections = inject(ConnectionsStore);
  protected readonly queryTabs = inject(QueryTabsStore);
  protected readonly runs = inject(QueryRunsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly split = viewChild.required<ElementRef<HTMLElement>>('split');
  private readonly editor = viewChild(SqlEditor);
  private readonly connectionSelect = viewChild<ElementRef<HTMLSelectElement>>('connectionSelect');

  protected readonly modKey = isMac() ? '⌘' : 'Ctrl';
  protected readonly prefs = this.layout.prefs;
  protected readonly limits = {
    SIDEBAR_MIN,
    SIDEBAR_MAX,
    EDITOR_FRACTION_MIN,
    EDITOR_FRACTION_MAX,
  };
  protected readonly splitHeight = signal(600);
  protected readonly version = signal<AppVersion | null>(null);
  /** Status bar text for the active connection (UX_SPEC §2). */
  protected readonly statusText = computed(() => {
    // The current tab's own session first: that's where its statements run (B25 review).
    const tab = this.currentTab();
    if (tab?.session.status === 'open') return connectedText(tab.session.info);
    if (tab?.session.status === 'opening') {
      return `Connecting to ${this.tabProfile()?.name ?? 'the server'}…`;
    }
    if (tab?.session.status === 'discarded') return 'Disconnected · Reconnect to continue';
    const p = this.explorer.activeProfile();
    const state = this.explorer.activeState();
    if (!p || !state) return 'Not connected';
    switch (state.status) {
      case 'connecting':
        return `Connecting to ${p.name}…`;
      case 'error':
        return `Not connected · ${describeError(state.error, { host: p.host, port: p.port, timeoutMs: p.connectTimeoutMs }).title}`;
      case 'connected':
        return connectedText(state.facts);
    }
  });
  /**
   * The connection named in the header: the current tab's, else the explorer's active
   * one. Production stays loud there whichever way it was chosen (B25 review).
   */
  protected readonly headerProfile = computed(
    () => this.tabProfile() ?? this.explorer.activeProfile(),
  );
  protected readonly backendError = signal<string | null>(null);
  /** `npm start` in a plain browser: no Tauri backend, which is expected. */
  protected readonly browserPreview = !isTauri();

  protected readonly tabItems = computed<TabItem[]>(() =>
    this.queryTabs.tabs().map((t) => ({
      id: t.id,
      label: t.title,
      icon: t.table ? ('table' as const) : undefined,
      closable: true,
      dirty: this.queryTabs.isDirty(t),
      badge: isActive(this.runs.get(t.id).phase) ? 'running' : undefined,
    })),
  );
  /** The current tab's execution state (UX_SPEC §3). */
  protected readonly currentRun = computed(() => {
    const id = this.queryTabs.selectedId();
    return id ? this.runs.get(id) : null;
  });
  protected readonly running = computed(() => {
    const run = this.currentRun();
    return run !== null && isActive(run.phase);
  });
  protected readonly elapsed = computed(() => {
    const id = this.queryTabs.selectedId();
    return formatElapsed(id ? this.runs.elapsedMs(id) : 0);
  });
  /** Status bar text for the current tab's statement, e.g. "Receiving rows… · 1,200 rows". */
  protected readonly queryStatus = computed(() => {
    const run = this.currentRun();
    if (!run || run.phase === 'idle') return null;
    const parts = [PHASE_LABELS[run.phase]];
    if (run.results.some((r) => r.columns.length > 0)) {
      parts.push(`${run.rows.toLocaleString('en-US')} ${run.rows === 1 ? 'row' : 'rows'}`);
      if (run.truncation) parts.push('truncated');
    }
    if (run.startedAt !== null) parts.push(this.elapsed());
    return parts.join(' · ');
  });
  protected readonly phaseLabels = PHASE_LABELS;
  protected readonly phaseIcons = PHASE_ICONS;
  protected readonly describeTruncation = describeTruncation;
  protected readonly currentTab = this.queryTabs.current;
  /** The current tab's bound profile, if it still exists. */
  protected readonly tabProfile = computed(() => {
    const id = this.currentTab()?.profileId;
    return this.connections.profiles().find((p) => p.id === id) ?? null;
  });
  protected readonly resultTabs = RESULT_TABS;
  protected readonly sidebarView = signal<SidebarView>('connections');
  protected readonly selectedResultTab = signal('results');
  /** A Test connection from a message is running. */
  protected readonly testing = signal(false);
  /** Tab whose session Reconnect is opening. */
  protected readonly reconnecting = signal<string | null>(null);
  /** The current tab's session was discarded: Run waits for Reconnect. */
  protected readonly needsReconnect = computed(
    () => this.currentTab()?.session.status === 'discarded',
  );
  /** Statements a previous page left running (renderer reload, B18). */
  protected readonly orphans = signal<
    (RunningQuery & { state: 'running' | 'stopping' | 'ended' })[]
  >([]);
  /** A protected-run confirmation is open. */
  private confirming = false;

  constructor() {
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(([entry]) => this.splitHeight.set(entry.contentRect.height || 600));
    queueMicrotask(() => observer?.observe(this.split().nativeElement));
    inject(DestroyRef).onDestroy(() => observer?.disconnect());

    // B26: announce when the current tab's transaction opens or ends.
    let transaction: string | null = null;
    effect(() => {
      const tab = this.currentTab();
      const key = tab ? `${tab.id} ${tab.inTransaction}` : null;
      if (key === transaction) return;
      const changed = transaction?.split(' ')[0] === tab?.id;
      transaction = key;
      if (tab && changed) {
        untracked(() =>
          this.announcer.announce(tab.inTransaction ? 'Transaction open' : 'Transaction ended'),
        );
      }
    });

    // Announce the current tab's active states once each; terminal states are
    // announced by `run` with the outcome's wording.
    let announced: string | null = null;
    effect(() => {
      const run = this.currentRun();
      const phase = run?.phase ?? 'idle';
      const key = `${this.queryTabs.selectedId()} ${phase}`;
      if (key === announced) return;
      announced = key;
      if (phase === 'connecting' || phase === 'running' || phase === 'cancellation_requested') {
        untracked(() => this.announcer.announce(PHASE_LABELS[phase]));
      }
    });

    // B31: list the tab's schemas as soon as it has a connection, so the native select
    // is filled before it opens. Failures wait for the retry button, never loop.
    effect(() => {
      const id = this.tabProfile()?.id;
      const status = this.tabConnectionStatus();
      if (id && status !== 'connecting' && status !== 'error') {
        untracked(() => void this.explorer.ensureSchemas(id));
      }
    });

    // D049: a tab with no connection adopts the one just connected (or picked) in the
    // sidebar. Only on that change, so a tab deliberately left unbound stays so.
    let liveProfile: string | null = null;
    effect(() => {
      const id = this.explorer.activeProfileId();
      const live = id && this.explorer.connectionState()[id]?.status === 'connected' ? id : null;
      if (live === liveProfile) return;
      liveProfile = live;
      const tab = untracked(() => this.currentTab());
      if (live && tab && !tab.profileId) untracked(() => this.queryTabs.bind(tab.id, live));
    });

    // Show the selected tab's document; text edits don't re-run this.
    effect(() => {
      const editor = this.editor();
      const id = this.queryTabs.selectedId();
      if (!editor || !id) return;
      untracked(() => editor.load(id, this.currentTab()?.text ?? ''));
    });
  }

  async ngOnInit(): Promise<void> {
    void this.queryTabs.restore();
    if (this.browserPreview) return;
    void this.guardQuit();
    void this.adoptPreviousPage();
    try {
      this.version.set(await this.ipc.appVersion());
    } catch (err) {
      this.backendError.set(String(err));
    }
    // Packaged-build smoke test (B20): a no-op unless QAPS_SMOKE_OUT is set.
    void runSmokeIfRequested({
      host: this.host.nativeElement,
      version: () => this.ipc.appVersion(),
      settings: () => this.settingsIpc.getAll(),
      profiles: () => this.profilesIpc.list(),
      history: () => this.historyIpc.list({ limit: 1 }),
    });
  }

  protected toggleSidebar(): void {
    this.layout.update({ sidebarCollapsed: !this.prefs().sidebarCollapsed });
  }

  /** Activity bar (B30): the shown view's icon hides the sidebar; another one shows it. */
  protected activateView(view: SidebarView): void {
    const collapsed = this.prefs().sidebarCollapsed;
    if (!collapsed && view === this.sidebarView()) {
      this.toggleSidebar();
      return;
    }
    this.sidebarView.set(view);
    if (collapsed) this.toggleSidebar();
  }

  protected resizeSidebar(width: number): void {
    this.layout.update({ sidebarWidth: width });
  }

  protected resizeEditor(fraction: number): void {
    this.layout.update({ editorFraction: fraction });
  }

  /** What quitting now would lose (B27). */
  quitRisks(): QuitRisks {
    const tabs = this.queryTabs.tabs();
    return {
      unsaved: tabs.filter((t) => this.queryTabs.isDirty(t)).map((t) => t.title),
      running: tabs.filter((t) => isActive(this.runs.get(t.id).phase)).map((t) => t.title),
      transactions: tabs.filter((t) => t.inTransaction).map((t) => t.title),
    };
  }

  /**
   * B27: the backend holds a window close or app quit and asks here first. Acknowledged
   * at once (else it quits after 2 s), then the app quits directly when nothing is at
   * stake, or after the user chose in the dialog.
   */
  private async guardQuit(): Promise<void> {
    const unlisten = await listen<number>('quit-requested', async (event) => {
      await invoke('quit_ack', { id: event.payload }).catch(() => undefined);
      const risks = this.quitRisks();
      if (!hasRisks(risks)) {
        await invoke('app_quit', { quit: true });
        return;
      }
      const ref = this.dialog.open<QuitDialog, QuitDialogData, QuitChoice>(QuitDialog, {
        label: 'Quit QAPS?',
        data: {
          ...risks,
          saveAll: async () => {
            for (const tab of this.queryTabs.tabs().filter((t) => this.queryTabs.isDirty(t))) {
              const error = await this.queryTabs.save(tab.id);
              if (error) return `${tab.title} was not saved: ${describeError(error).title}.`;
            }
            return null;
          },
        },
      });
      const choice = (await firstValueFrom(ref.closed)) ?? 'cancel';
      await invoke('app_quit', { quit: choice !== 'cancel' });
    }).catch(() => null);
    if (unlisten) this.destroyRef.onDestroy(unlisten);
  }

  /**
   * Renderer reload (B18, UX_SPEC §8): the previous page's sessions are closed, and
   * statements it left running are listed as still running, never as finished, with
   * Stop. They are followed until they end; History has their outcome.
   */
  private async adoptPreviousPage(): Promise<void> {
    let running: RunningQuery[];
    try {
      running = await this.queryIpc.rendererReset();
    } catch {
      return;
    }
    if (running.length === 0) return;
    this.orphans.set(running.map((q) => ({ ...q, state: 'running' })));
    this.announcer.announce(
      `${running.length} ${running.length === 1 ? 'statement' : 'statements'} from before the reload still running`,
      'assertive',
    );
    const timer = setInterval(async () => {
      const still = new Set(
        (await this.queryIpc.listRunning().catch(() => [])).map((q) => q.queryId),
      );
      this.orphans.update((list) =>
        list.map((o) => (still.has(o.queryId) ? o : { ...o, state: 'ended' })),
      );
      if (this.orphans().every((o) => o.state === 'ended')) clearInterval(timer);
    }, ORPHAN_POLL_MS);
    this.destroyRef.onDestroy(() => clearInterval(timer));
  }

  protected async stopOrphan(queryId: string): Promise<void> {
    this.orphans.update((list) =>
      list.map((o) =>
        o.queryId === queryId && o.state === 'running' ? { ...o, state: 'stopping' } : o,
      ),
    );
    await this.queryIpc.cancel(queryId).catch(() => false);
  }

  protected dismissOrphans(): void {
    this.orphans.set([]);
  }

  protected profileName(id: string): string {
    return this.connections.profiles().find((p) => p.id === id)?.name ?? 'a deleted connection';
  }

  protected openShortcuts(): void {
    this.dialog.open(ShortcutsDialog, { label: 'Keyboard shortcuts', data: isMac() });
  }

  protected openSettings(): void {
    this.dialog.open(SettingsDialog, { label: 'Settings' });
  }

  protected addTab(): void {
    this.queryTabs.add();
  }

  /** Closes the tab after confirming unsaved changes; its session and draft go too. */
  protected async closeTab(id: string): Promise<void> {
    const tab = this.queryTabs.tabs().find((t) => t.id === id);
    if (!tab) return;
    if (tab.inTransaction && !(await this.confirmEndTransaction(tab.title, 'Close tab'))) return;
    if (this.queryTabs.isDirty(tab)) {
      const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
        label: 'Close tab with unsaved changes',
        data: {
          title: 'Close tab with unsaved changes',
          message: `${tab.title} has changes that aren't saved. Closing it discards them.`,
          confirmLabel: 'Discard and close',
          danger: true,
        },
      });
      if (!(await firstValueFrom(ref.closed))) return;
    }
    this.editor()?.forget(id);
    this.runs.forget(id);
    await this.queryTabs.close(id);
  }

  protected onTextChange(text: string): void {
    const id = this.queryTabs.selectedId();
    if (id) this.queryTabs.setText(id, text);
  }

  /** Ctrl/Cmd+S: stores the tab's draft and binding locally. */
  protected async saveDraft(): Promise<void> {
    const id = this.queryTabs.selectedId();
    if (!id) return;
    const error = await this.queryTabs.save(id);
    if (error) {
      this.queryTabs.addMessage(id, {
        severity: 'error',
        title: 'The draft was not saved',
        detail: describeError(error).title,
        error,
      });
      this.selectedResultTab.set('messages');
    }
  }

  /** Names for editor completion (B22): the current tab's schema via the explorer. */
  protected readonly completionNames = computed<NameSource | null>(() => {
    const tab = this.currentTab();
    const profileId = tab?.profileId;
    if (!profileId) return null;
    const explorer = this.explorer;
    return {
      // No chosen schema yet: the session will start in the profile's default.
      schema: tab.schema ?? this.tabProfile()?.defaultSchema ?? null,
      schemas: () => explorer.knownSchemas(profileId),
      tables: async (schema) =>
        (await explorer.tableNames(profileId, schema)).map((t) => ({
          name: t.name,
          view: t.kind !== 'table',
          comment: t.comment,
        })),
      columns: async (schema, table) =>
        (await explorer.columnNames(profileId, schema, table)).map((c) => ({
          name: c.name,
          type: c.columnType,
          nullable: c.nullable,
          key: c.key,
          default: c.default,
          generated: /auto_increment|generated/i.test(c.extra),
        })),
      cachedTables: () =>
        explorer
          .cachedTables(profileId)
          .map((t) => ({ schema: t.schema, name: t.name, view: t.kind !== 'table' })),
      prefetch: () => explorer.searchTables(profileId),
      foreignKeys: async (schema, table) =>
        (await explorer.tableDetails(profileId, schema, table))?.foreignKeys ?? [],
    };
  });

  /** Schemas offered for the current tab: the explorer's list plus the tab's own. */
  protected readonly schemaOptions = computed(() => {
    const tab = this.currentTab();
    const id = tab?.profileId;
    const load = id ? this.explorer.schemas()[id] : undefined;
    const names = load?.status === 'loaded' ? load.items.map((s) => s.name) : [];
    return tab?.schema && !names.includes(tab.schema) ? [tab.schema, ...names] : names;
  });

  /** The metadata connection's status for the tab's profile (a string, so effects see changes only). */
  private readonly tabConnectionStatus = computed(() => {
    const id = this.tabProfile()?.id;
    return id ? this.explorer.connectionState()[id]?.status : undefined;
  });

  /** The schema list's state for the toolbar (B31): connecting counts as loading. */
  protected readonly schemaLoad = computed<
    { status: 'idle' | 'loading' | 'loaded' } | { status: 'error'; error: AppError }
  >(() => {
    const id = this.tabProfile()?.id;
    if (!id) return { status: 'idle' };
    const connection = this.explorer.connectionState()[id];
    if (connection?.status === 'error') return connection;
    const load = this.explorer.schemas()[id];
    if (load?.status === 'error' || load?.status === 'loaded') return load;
    return connection?.status === 'connecting' || load?.status === 'loading'
      ? { status: 'loading' }
      : { status: 'idle' };
  });

  /** The empty schema choice names what the session falls back to. */
  protected readonly defaultSchemaLabel = computed(() => {
    const schema = this.tabProfile()?.defaultSchema;
    return schema ? `Default (${schema})` : 'Server default';
  });

  protected readonly schemaErrorTitle = computed(() => {
    const load = this.schemaLoad();
    return load.status === 'error' ? describeError(load.error).title : '';
  });

  /** Retry after a failed schema list; a rejected password is asked for once. */
  protected async retrySchemas(): Promise<void> {
    const profile = this.tabProfile();
    const load = this.schemaLoad();
    if (!profile || load.status !== 'error') return;
    let password: string | null = null;
    if (isAuthFailure(load.error, profile)) {
      password = (await askPassword(this.dialog, profile)) ?? null;
      if (!password) return;
    }
    await this.explorer.ensureSchemas(profile.id, password);
  }

  /** B31: Run without a connection leads to the connection picker instead of an error. */
  private focusConnectionPicker(): void {
    const select = this.connectionSelect()?.nativeElement;
    if (!select) return;
    select.focus();
    try {
      select.showPicker?.();
    } catch {
      // Not supported (or no user gesture): focus alone is enough.
    }
    this.announcer.announce('Choose a connection for this tab');
  }

  protected loadSchemas(): void {
    const id = this.currentTab()?.profileId;
    if (id) void this.explorer.ensureSchemas(id);
  }

  /** Schema select (B21): `USE` on the tab's session, or remembered for the next one. */
  protected async chooseSchema(schema: string): Promise<void> {
    const tab = this.currentTab();
    if (!tab || !schema || schema === tab.schema) return;
    const error = await this.queryTabs.setSchema(tab.id, schema);
    if (error) {
      this.queryTabs.addMessage(tab.id, {
        severity: 'error',
        title: `Could not switch to ${schema}`,
        detail: describeError(error).title,
        error,
      });
      this.showResultView(tab.id, 'messages');
    } else {
      this.announcer.announce(`Schema ${schema}`);
    }
  }

  protected async bindProfile(profileId: string, select?: HTMLSelectElement): Promise<void> {
    const tab = this.currentTab();
    if (!tab) return;
    if (tab.inTransaction && !(await this.confirmEndTransaction(tab.title, 'Switch connection'))) {
      // Keep showing the connection the tab still uses.
      if (select) select.value = tab.profileId ?? '';
      return;
    }
    this.queryTabs.bind(tab.id, profileId || null);
  }

  /**
   * B26: closing the session ends its open transaction, and MySQL rolls back what wasn't
   * committed. Asks first; `true` to go ahead.
   */
  private async confirmEndTransaction(title: string, action: string): Promise<boolean> {
    const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
      label: `${action}: transaction open`,
      data: {
        title: `${action}: transaction open`,
        message:
          `${title} has an open transaction. Closing its connection makes MySQL roll back ` +
          'every change not yet committed. Run COMMIT first to keep them.',
        confirmLabel: `${action} and roll back`,
        danger: true,
      },
    });
    return (await firstValueFrom(ref.closed)) === true;
  }

  /**
   * Double-click or Enter in the tree: the table's tab, on Data with its first rows loaded
   * (B29, D047). The preview runs as any run (protected profiles still confirm).
   */
  protected async openTable(ref: TableRef): Promise<void> {
    const { created } = this.queryTabs.openTable(
      ref.profileId,
      ref.schema,
      ref.table,
      ref.kind === 'view',
    );
    if (created) await this.loadTableData();
  }

  protected async loadTableData(): Promise<void> {
    const tab = this.currentTab();
    if (tab?.table) await this.run({ sql: previewSql(tab.table), firstLine: 1 });
  }

  /** A table tab's ALTER or SELECT opens in a new SQL tab, on the same connection and schema. */
  protected async openSqlTab(sql: string): Promise<void> {
    const table = this.currentTab();
    if (!table?.table) return;
    const tab = this.queryTabs.openWith(sql, table.profileId);
    await this.queryTabs.setSchema(tab.id, table.table.schema);
  }

  protected runFromToolbar(toFile = false): void {
    const request = this.editor()?.runRequest();
    if (request) void this.run(request, toFile);
  }

  /**
   * Run: the selection, else the whole editor, as exactly one statement (checked here,
   * and again in Rust). A protected profile asks first, every time. Opens the tab's
   * session if needed, then follows the statement through the UX_SPEC §3 states to its
   * end. Nothing is ever retried, and a discarded session needs Reconnect first.
   * `toFile` (B28): the save dialog comes first, then every row goes into that file.
   */
  protected async run(request: RunRequest, toFile = false): Promise<void> {
    const tab = this.currentTab();
    if (!tab || this.confirming || isActive(this.runs.get(tab.id).phase)) return;
    const profile = this.tabProfile();
    if (!profile) {
      this.focusConnectionPicker();
      return;
    }
    const check = checkStatement(request.sql, request.firstLine);
    if (check.kind !== 'single') {
      this.queryTabs.addMessage(tab.id, { severity: 'error', ...describeStatementCheck(check) });
      this.selectedResultTab.set('messages');
      return;
    }
    if (tab.session.status === 'discarded') {
      // The outcome message (with its Reconnect action) stays; it explains why.
      if (!this.queryTabs.lastMessage(tab.id)?.actions?.includes('reconnect')) {
        this.queryTabs.addMessage(tab.id, {
          severity: 'error',
          title: 'This tab needs a new connection',
          detail: 'The previous connection was discarded. Reconnect, then run again.',
          actions: ['reconnect'],
        });
      }
      this.selectedResultTab.set('messages');
      return;
    }
    let file: ExportStarted | undefined;
    if (toFile) {
      this.confirming = true;
      try {
        file = (await this.exportIpc.begin(tab.title.replace(/\.sql$/i, ''))) ?? undefined;
      } catch (err) {
        this.queryTabs.addMessage(tab.id, {
          severity: 'error',
          title: 'Nothing was run: the file could not be created',
          detail: describeError(err as AppError).title,
          error: err as AppError,
        });
        this.showResultView(tab.id, 'messages');
        return;
      } finally {
        this.confirming = false;
      }
      // Save dialog cancelled: nothing runs.
      if (!file) return;
    }
    try {
      await this.runChecked(tab.id, tab.title, profile, check.sql, file);
    } finally {
      // Removes the partial file unless the run took it over (then this is a no-op).
      if (file) await this.exportIpc.finish(file.exportId, false).catch(() => 0);
    }
  }

  /** The checked statement: protected confirmation, session, then the run itself. */
  private async runChecked(
    tabId: string,
    title: string,
    profile: Profile,
    sql: string,
    file: ExportStarted | undefined,
  ): Promise<void> {
    let confirmed = false;
    if (profile.protected) {
      this.confirming = true;
      try {
        confirmed = await confirmRun(this.dialog, profile, sql);
      } finally {
        this.confirming = false;
      }
      if (!confirmed) {
        this.queryTabs.addMessage(tabId, {
          severity: 'info',
          title: 'Nothing was run',
          detail: `The statement was not confirmed for ${profile.name}.`,
        });
        this.showResultView(tabId, 'messages');
        return;
      }
    }
    if (!this.runs.begin(tabId)) return;
    const session = await this.openSession(profile, (password) =>
      this.queryTabs.ensureSession(tabId, password),
    );
    if ('category' in session) {
      this.runs.reject(tabId, session);
      this.announcer.announce(connectMessage(session, profile).title, 'assertive');
      this.queryTabs.addMessage(tabId, {
        ...connectMessage(session, profile),
        context: contextFrom(profile, null, null),
      });
      this.showResultView(tabId, 'messages');
      return;
    }
    const hadTransaction = this.queryTabs.tabs().find((t) => t.id === tabId)?.inTransaction;
    const result = await this.runs.start(tabId, session, sql, confirmed, file);
    // D050: a schema change makes cached names stale (completion, tree).
    if (result.phase === 'succeeded' && isDdl(sql)) void this.explorer.invalidate(profile.id);
    const described = describeRun(result, profile.queryTimeoutMs);
    // B26: the connection went with an open transaction; say what became of it.
    const message =
      described && hadTransaction && breaksSession(result)
        ? {
            ...described,
            detail:
              described.detail +
              '\nA transaction was open on this connection: MySQL rolls back its uncommitted changes when the connection ends, unless this statement was the COMMIT and it completed.',
          }
        : described;
    if (message) {
      const where = this.queryTabs.selectedId() === tabId ? '' : `${title}: `;
      this.announcer.announce(
        where + message.title,
        message.severity === 'error' ? 'assertive' : 'polite',
      );
      this.queryTabs.addMessage(tabId, {
        ...message,
        error: result.error ?? result.cancel?.error ?? result.export?.error,
        context: contextFrom(profile, session, result),
      });
    }
    const hasRows = result.results.some((r) => r.columns.length > 0);
    this.showResultView(
      tabId,
      result.phase === 'succeeded' && message?.severity !== 'error' && hasRows && !file
        ? 'results'
        : 'messages',
    );
  }

  /**
   * Reconnect (B14): a new session for the tab after the old one was discarded. The
   * editor, the outcome message and the received rows stay; nothing is run.
   */
  protected async reconnect(): Promise<void> {
    const tab = this.currentTab();
    const profile = this.tabProfile();
    if (!tab || !profile || this.reconnecting() || isActive(this.runs.get(tab.id).phase)) return;
    this.reconnecting.set(tab.id);
    let session: SessionInfo | AppError;
    try {
      session = await this.openSession(profile, (password) =>
        this.queryTabs.reconnect(tab.id, password),
      );
    } finally {
      this.reconnecting.set(null);
    }
    // The newest message offering Reconnect gets the outcome as a note.
    const messages = this.queryTabs.tabs().find((t) => t.id === tab.id)?.messages ?? [];
    const message =
      messages
        .slice()
        .reverse()
        .find((m) => m.actions?.includes('reconnect')) ?? null;
    if ('category' in session) {
      const failed = connectMessage(session, profile);
      if (message) {
        this.queryTabs.updateMessage(tab.id, message.id, {
          note: `Reconnect failed: ${failed.title}.`,
        });
      } else {
        this.queryTabs.addMessage(tab.id, { ...failed, actions: ['reconnect', 'test'] });
      }
    } else {
      const note =
        `Reconnected: new session (MySQL connection ${session.connectionId}). ` +
        'Nothing was run again; the editor and the received rows are unchanged.';
      if (message) {
        this.queryTabs.updateMessage(tab.id, message.id, {
          actions: message.actions?.filter((a) => a !== 'reconnect'),
          note,
        });
      } else {
        this.queryTabs.addMessage(tab.id, { severity: 'info', title: 'Reconnected', detail: note });
      }
    }
    this.showResultView(tab.id, 'messages');
  }

  /**
   * Test connection (B17) from a failed connect's message: runs the profile's connection
   * test with its saved password and notes the result on that message. Nothing else
   * changes; the next Run opens the session as usual.
   */
  protected async testConnection(messageId: number): Promise<void> {
    const tab = this.currentTab();
    const profile = this.tabProfile();
    if (!tab || !profile || this.testing()) return;
    this.testing.set(true);
    try {
      const result = await this.profilesIpc.test(toProfileInput(profile), null, profile.id);
      this.queryTabs.updateMessage(tab.id, messageId, {
        note: `Connection test succeeded in ${result.elapsedMs} ms (MySQL ${result.serverVersion}).`,
      });
    } catch (err) {
      const failed = connectMessage(err as AppError, profile);
      this.queryTabs.updateMessage(tab.id, messageId, {
        note: `Connection test failed: ${failed.title}.`,
      });
    } finally {
      this.testing.set(false);
    }
  }

  /** Opens a session with `open`, asking for the password once if it was rejected. */
  private async openSession(
    profile: Profile,
    open: (password: string | null) => Promise<SessionInfo | AppError>,
  ): Promise<SessionInfo | AppError> {
    let session = await open(null);
    if (isAuthFailure(session, profile)) {
      const password = await askPassword(this.dialog, profile);
      if (password) session = await open(password);
    }
    return session;
  }

  /** Stop: requests KILL QUERY; Esc never stops a query (UX_SPEC §6). */
  protected stop(): void {
    const tab = this.currentTab();
    if (tab) void this.runs.stop(tab.id);
  }

  /** Switches the result view only if the user is still looking at that tab. */
  private showResultView(tabId: string, view: 'results' | 'messages'): void {
    if (this.queryTabs.selectedId() === tabId) this.selectedResultTab.set(view);
  }

  /** F6 / Shift+F6 cycle focus through the landmark regions; Ctrl/Cmd+L focuses the editor. */
  protected onKeydown(event: KeyboardEvent): void {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    // The editor handles Mod-s itself (and prevents the default); this covers the rest.
    if (mod && event.key.toLowerCase() === 's' && !event.defaultPrevented) {
      event.preventDefault();
      void this.saveDraft();
      return;
    }
    if (mod && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      this.editor()?.focus();
      return;
    }
    // B18: Stop, new tab, sidebar and the shortcut list (SHORTCUTS).
    if (mod && event.key === '.') {
      event.preventDefault();
      this.stop();
      return;
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === 't') {
      event.preventDefault();
      this.addTab();
      queueMicrotask(() => this.editor()?.focus());
      return;
    }
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      this.toggleSidebar();
      return;
    }
    if (mod && event.key === '/') {
      event.preventDefault();
      this.openShortcuts();
      return;
    }
    if (event.key !== 'F6') return;
    event.preventDefault();
    // Collapsed regions are not rendered, so every match is a live region.
    const regions = Array.from(
      this.host.nativeElement.querySelectorAll<HTMLElement>('[data-region]'),
    );
    if (regions.length === 0) return;
    const current = regions.findIndex((r) => r.contains(document.activeElement));
    const step = event.shiftKey ? -1 : 1;
    const next = regions[(current + step + regions.length) % regions.length];
    next.focus();
  }
}

/** Status-bar text for an open connection: server, account, encryption. */
/** Whether `sql` changes the schema (CREATE/DROP/ALTER/RENAME/TRUNCATE), leading comments skipped. */
export function isDdl(sql: string): boolean {
  return /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(?:CREATE|DROP|ALTER|RENAME|TRUNCATE)\b/i.test(
    sql,
  );
}

function connectedText(f: {
  serverVersion: string;
  currentUser: string;
  tlsMode: string;
  tlsCipher: string | null;
}): string {
  const tls = !f.tlsCipher
    ? 'not encrypted'
    : f.tlsMode === 'verify_identity' || f.tlsMode === 'verify_ca'
      ? 'TLS verified'
      : 'TLS not verified';
  return `Connected · MySQL ${f.serverVersion} · ${f.currentUser} · ${tls}`;
}

/**
 * Messages-panel wording for a session that could not be opened. Connection-level
 * failures offer Test connection.
 */
function connectMessage(error: AppError, profile: Profile): TabMessage {
  const target = { host: profile.host, port: profile.port, timeoutMs: profile.connectTimeoutMs };
  const message = describeError(error, target);
  const testable = ['connection', 'authentication', 'tls', 'timeout'].includes(error.category);
  return {
    severity: 'error',
    title: message.title,
    detail: [message.detail, message.hint].filter(Boolean).join('\n'),
    error,
    actions: testable ? ['test'] : undefined,
  };
}

function isAuthFailure(result: unknown, profile: Profile): boolean {
  return (result as AppError).category === 'authentication' && profile.passwordStorage !== 'none';
}
