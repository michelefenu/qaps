import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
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
import { AppDialog } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon';
import { Splitter } from '../../shared/ui/splitter';
import { TabItem, TabStrip } from '../../shared/ui/tab-strip';
import { ConnectionSidebar } from '../connections/connection-sidebar';
import { SqlEditor } from '../query-workspace/sql-editor/sql-editor';
import { SettingsDialog } from '../settings/settings-dialog';

interface QueryTab extends TabItem {
  draft: string;
}

const RESULT_TABS: TabItem[] = [
  { id: 'results', label: 'Results' },
  { id: 'messages', label: 'Messages' },
  { id: 'info', label: 'Query info' },
];

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Main workspace layout (UX_SPEC §2): header, connection sidebar, query tabs, editor
 * toolbar, editor/results split and status bar. F6 / Shift+F6 move between regions.
 * Data and actions are wired in later batches (B10–B15).
 */
@Component({
  selector: 'app-workspace-shell',
  imports: [
    BrandMark,
    Button,
    IconButton,
    Select,
    Icon,
    Splitter,
    TabStrip,
    ConnectionSidebar,
    SqlEditor,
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
  protected readonly backendError = signal<string | null>(null);
  /** `npm start` in a plain browser: no Tauri backend, which is expected. */
  protected readonly browserPreview = !isTauri();

  protected readonly tabs = signal<QueryTab[]>([newTab(1)]);
  protected readonly selectedTab = signal('q1');
  protected readonly currentTab = computed(() =>
    this.tabs().find((t) => t.id === this.selectedTab()),
  );
  protected readonly resultTabs = RESULT_TABS;
  protected readonly selectedResultTab = signal('results');
  private nextTab = 2;

  constructor() {
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(([entry]) => this.splitHeight.set(entry.contentRect.height || 600));
    queueMicrotask(() => observer?.observe(this.split().nativeElement));
    inject(DestroyRef).onDestroy(() => observer?.disconnect());
  }

  async ngOnInit(): Promise<void> {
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
    const tab = newTab(this.nextTab++);
    this.tabs.update((tabs) => [...tabs, tab]);
    this.selectedTab.set(tab.id);
  }

  protected closeTab(id: string): void {
    const tabs = this.tabs();
    const index = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    this.tabs.set(rest);
    if (this.selectedTab() === id && rest.length > 0) {
      this.selectedTab.set(rest[Math.min(index, rest.length - 1)].id);
    }
  }

  protected saveDraft(sql: string): void {
    const id = this.selectedTab();
    this.tabs.update((tabs) => tabs.map((t) => (t.id === id ? { ...t, draft: sql } : t)));
  }

  /** F6 / Shift+F6 cycle focus through the landmark regions; Ctrl/Cmd+L focuses the editor. */
  protected onKeydown(event: KeyboardEvent): void {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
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

function newTab(n: number): QueryTab {
  return { id: `q${n}`, label: `query-${n}.sql`, closable: true, draft: '' };
}
