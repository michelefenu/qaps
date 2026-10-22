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
import { isTauri } from '@tauri-apps/api/core';
import { AppIpc, AppVersion } from '../../core/ipc/app.ipc';
import {
  EDITOR_FRACTION_MAX,
  EDITOR_FRACTION_MIN,
  LayoutPrefsService,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
} from '../../core/layout/layout-prefs.service';
import { Button, IconButton, Select } from '../../shared/ui/button';
import { BrandMark } from '../../shared/ui/brand-mark';
import { EnvBadge } from '../../shared/ui/env-badge';
import { AppDialog } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon';
import { Splitter } from '../../shared/ui/splitter';
import { TabItem, TabStrip } from '../../shared/ui/tab-strip';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { ConnectionSidebar } from '../connections/connection-sidebar';
import { ConnectionsStore } from '../connections/connections.store';
import { ExplorerStore } from '../connections/explorer.store';
import { askPassword } from '../connections/password-dialog';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { Profile } from '../../core/ipc/profiles.ipc';
import { QueryTabsStore } from '../query-workspace/query-tabs.store';
import { QueryResults } from '../query-workspace/query-results';
import { QueryRunsStore } from '../query-workspace/query-runs.store';
import { describeRun, formatElapsed, isActive, PHASE_LABELS } from '../query-workspace/query-state';
import { RunRequest, SqlEditor } from '../query-workspace/sql-editor/sql-editor';
import { checkStatement, describeStatementCheck } from '../query-workspace/statement-validator';
import { SettingsDialog } from '../settings/settings-dialog';

const RESULT_TABS: TabItem[] = [
  { id: 'results', label: 'Results' },
  { id: 'messages', label: 'Messages' },
  { id: 'info', label: 'Query info' },
];

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Main workspace layout (UX_SPEC §2): header, connection sidebar, query tabs, editor
 * toolbar, editor/results split and status bar. F6 / Shift+F6 move between regions.
 * Query tabs are bound to a profile and own a session (B12) and run statements (B13).
 */
@Component({
  selector: 'app-workspace-shell',
  imports: [
    BrandMark,
    EnvBadge,
    Button,
    IconButton,
    Select,
    Icon,
    Splitter,
    TabStrip,
    ConnectionSidebar,
    SqlEditor,
    QueryResults,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './workspace-shell.html',
  styleUrl: './workspace-shell.scss',
  host: { '(keydown)': 'onKeydown($event)' },
})
export class WorkspaceShell implements OnInit {
  private readonly ipc = inject(AppIpc);
  private readonly dialog = inject(AppDialog);
  private readonly layout = inject(LayoutPrefsService);
  protected readonly explorer = inject(ExplorerStore);
  protected readonly connections = inject(ConnectionsStore);
  protected readonly queryTabs = inject(QueryTabsStore);
  protected readonly runs = inject(QueryRunsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly split = viewChild.required<ElementRef<HTMLElement>>('split');
  private readonly editor = viewChild(SqlEditor);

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
    const p = this.explorer.activeProfile();
    const state = this.explorer.activeState();
    if (!p || !state) return 'Not connected';
    switch (state.status) {
      case 'connecting':
        return `Connecting to ${p.name}…`;
      case 'error':
        return `Not connected · ${describeError(state.error, { host: p.host, port: p.port, timeoutMs: p.connectTimeoutMs }).title}`;
      case 'connected': {
        const f = state.facts;
        const tls = !f.tlsCipher
          ? 'not encrypted'
          : f.tlsMode === 'verify_identity' || f.tlsMode === 'verify_ca'
            ? 'TLS verified'
            : 'TLS not verified';
        return `Connected · MySQL ${f.serverVersion} · ${f.currentUser} · ${tls}`;
      }
    }
  });
  protected readonly backendError = signal<string | null>(null);
  /** `npm start` in a plain browser: no Tauri backend, which is expected. */
  protected readonly browserPreview = !isTauri();

  protected readonly tabItems = computed<TabItem[]>(() =>
    this.queryTabs.tabs().map((t) => ({
      id: t.id,
      label: t.title,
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
    }
    if (run.startedAt !== null) parts.push(this.elapsed());
    return parts.join(' · ');
  });
  protected readonly phaseLabels = PHASE_LABELS;
  protected readonly currentTab = this.queryTabs.current;
  /** The current tab's bound profile, if it still exists. */
  protected readonly tabProfile = computed(() => {
    const id = this.currentTab()?.profileId;
    return this.connections.profiles().find((p) => p.id === id) ?? null;
  });
  protected readonly resultTabs = RESULT_TABS;
  protected readonly selectedResultTab = signal('results');

  constructor() {
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(([entry]) => this.splitHeight.set(entry.contentRect.height || 600));
    queueMicrotask(() => observer?.observe(this.split().nativeElement));
    inject(DestroyRef).onDestroy(() => observer?.disconnect());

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
    try {
      this.version.set(await this.ipc.appVersion());
    } catch (err) {
      this.backendError.set(String(err));
    }
  }

  protected toggleSidebar(): void {
    this.layout.update({ sidebarCollapsed: !this.prefs().sidebarCollapsed });
  }

  protected resizeSidebar(width: number): void {
    this.layout.update({ sidebarWidth: width });
  }

  protected resizeEditor(fraction: number): void {
    this.layout.update({ editorFraction: fraction });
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
      this.queryTabs.setMessage(id, {
        severity: 'error',
        title: 'The draft was not saved',
        detail: describeError(error).title,
      });
      this.selectedResultTab.set('messages');
    }
  }

  protected bindProfile(profileId: string): void {
    const id = this.queryTabs.selectedId();
    if (id) this.queryTabs.bind(id, profileId || null);
  }

  protected runFromToolbar(): void {
    const request = this.editor()?.runRequest();
    if (request) void this.run(request);
  }

  /**
   * Run: the selection, else the whole editor, as exactly one statement (checked here,
   * and again in Rust). Opens the tab's session if needed, then follows the statement
   * through the UX_SPEC §3 states to its end. Nothing is ever retried.
   */
  protected async run(request: RunRequest): Promise<void> {
    const tab = this.currentTab();
    if (!tab || isActive(this.runs.get(tab.id).phase)) return;
    const check = checkStatement(request.sql, request.firstLine);
    if (check.kind !== 'single') {
      this.queryTabs.setMessage(tab.id, { severity: 'error', ...describeStatementCheck(check) });
      this.selectedResultTab.set('messages');
      return;
    }
    const profile = this.tabProfile();
    if (!profile) {
      this.queryTabs.setMessage(tab.id, {
        severity: 'error',
        title: 'No connection for this tab',
        detail: 'Choose a connection in the toolbar, then run again.',
      });
      this.selectedResultTab.set('messages');
      return;
    }
    if (!this.runs.begin(tab.id)) return;
    this.queryTabs.setMessage(tab.id, null);
    let session = await this.queryTabs.ensureSession(tab.id);
    if (isAuthFailure(session, profile)) {
      const password = await askPassword(this.dialog, profile);
      if (password) session = await this.queryTabs.ensureSession(tab.id, password);
    }
    if ('category' in session) {
      this.runs.reject(tab.id, session);
      const target = {
        host: profile.host,
        port: profile.port,
        timeoutMs: profile.connectTimeoutMs,
      };
      const message = describeError(session, target);
      this.queryTabs.setMessage(tab.id, {
        severity: 'error',
        title: message.title,
        detail: [message.detail, message.hint].filter(Boolean).join('\n'),
      });
      this.showResultView(tab.id, 'messages');
      return;
    }
    const result = await this.runs.start(tab.id, session, check.sql);
    const message = describeRun(result, profile.queryTimeoutMs);
    this.queryTabs.setMessage(tab.id, message);
    const hasRows = result.results.some((r) => r.columns.length > 0);
    this.showResultView(
      tab.id,
      result.phase === 'succeeded' && message?.severity !== 'error' && hasRows
        ? 'results'
        : 'messages',
    );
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

function isAuthFailure(result: unknown, profile: Profile): boolean {
  return (result as AppError).category === 'authentication' && profile.passwordStorage !== 'none';
}
