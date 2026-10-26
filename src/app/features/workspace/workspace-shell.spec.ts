import { TestBed } from '@angular/core/testing';
import { AppIpc } from '../../core/ipc/app.ipc';
import { DEFAULT_PROFILE, ProfilesIpc } from '../../core/ipc/profiles.ipc';
import { By } from '@angular/platform-browser';
import { DraftsIpc } from '../../core/ipc/drafts.ipc';
import { ExplorerIpc } from '../../core/ipc/explorer.ipc';
import { QueryIpc } from '../../core/ipc/query.ipc';
import {
  Outcome,
  RowStreamConsumer,
  RowStreamHandlers,
  StreamMessage,
} from '../../core/ipc/row-stream';
import { ConnectionSidebar } from '../connections/connection-sidebar';
import { ExplorerStore } from '../connections/explorer.store';
import { SqlEditor } from '../query-workspace/sql-editor/sql-editor';
import { QueryRunsStore } from '../query-workspace/query-runs.store';
import { QueryTabsStore } from '../query-workspace/query-tabs.store';
import { isActive } from '../query-workspace/query-state';
import { ExportIpc } from '../../core/ipc/export.ipc';
import { HistoryIpc } from '../../core/ipc/history.ipc';
import { Announcer } from '../../core/a11y/announcer';
import { ResultsGrid } from '../results-grid/results-grid';
import { AppDialog } from '../../shared/ui/dialog';
import { of } from 'rxjs';

// The shell treats a missing Tauri bridge as a browser preview; tests simulate the app.
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
import { isDdl, WorkspaceShell } from './workspace-shell';

const facts = {
  serverVersion: '8.4',
  currentUser: 'u@%',
  connectionId: 1,
  tlsMode: 'required' as const,
  tlsCipher: null,
};

const local = {
  ...DEFAULT_PROFILE,
  id: 'p1',
  name: 'db-local',
  sortOrder: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};

describe('isDdl', () => {
  it('spots schema changes behind leading comments, and nothing else', () => {
    expect(isDdl('CREATE TABLE t (id int)')).toBe(true);
    expect(isDdl('  -- note\n/* x */ drop view v')).toBe(true);
    expect(isDdl('# c\nALTER TABLE t ADD c int')).toBe(true);
    expect(isDdl('rename table a to b')).toBe(true);
    expect(isDdl('SELECT 1 -- CREATE')).toBe(false);
    expect(isDdl('INSERT INTO created VALUES (1)')).toBe(false);
  });
});

describe('WorkspaceShell', () => {
  let sessionIpc: Partial<ExplorerIpc>;
  beforeEach(() => {
    localStorage.clear();
    sessionIpc = {};
  });

  async function render(ipc: Partial<AppIpc>) {
    await TestBed.configureTestingModule({
      imports: [WorkspaceShell],
      providers: [
        { provide: AppIpc, useValue: ipc },
        { provide: ProfilesIpc, useValue: { list: async () => [] } },
        { provide: DraftsIpc, useValue: { list: async () => [] } },
        { provide: ExplorerIpc, useValue: sessionIpc },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkspaceShell);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  const ok = { appVersion: async () => ({ name: 'qaps', version: '0.1.0' }) };

  it('renders the UX_SPEC regions as labelled landmarks', async () => {
    const { el } = await render(ok);
    expect(el.querySelector('header[aria-label="Application header"]')).not.toBeNull();
    expect(el.querySelector('[role="toolbar"][aria-label="Activity bar"]')).not.toBeNull();
    expect(el.querySelector('nav[aria-label="Connections"]')).not.toBeNull();
    expect(el.querySelector('main[aria-label="Query workspace"]')).not.toBeNull();
    expect(el.querySelector('[role="tablist"][aria-label="Query tabs"]')).not.toBeNull();
    expect(el.querySelector('[role="toolbar"][aria-label="Query actions"]')).not.toBeNull();
    expect(el.querySelector('section[aria-label="Results"]')).not.toBeNull();
    expect(el.querySelector('footer[aria-label="Status"]')?.textContent).toContain('qaps 0.1.0');
  });

  it('reports an unavailable backend instead of hanging', async () => {
    const { el } = await render({ appVersion: () => Promise.reject(new Error('no ipc')) });
    expect(el.querySelector('footer [role="alert"]')?.textContent).toContain('no ipc');
  });

  it('collapses the sidebar from the activity bar and keeps the state accessible (B30)', async () => {
    const { fixture, el } = await render(ok);
    expect(el.querySelector('header button')).toBeNull();
    const bar = el.querySelector('[role="toolbar"][aria-label="Activity bar"]')!;
    const button = (id: string) => bar.querySelector<HTMLButtonElement>(`[data-id="${id}"]`)!;
    expect(button('connections').getAttribute('aria-pressed')).toBe('true');
    expect(button('connections').getAttribute('aria-controls')).toBe('sidebar');
    expect(el.querySelector('nav#sidebar')?.getAttribute('aria-label')).toBe('Connections');

    // The shown view's icon hides the sidebar; nothing shows as pressed then.
    button('connections').click();
    fixture.detectChanges();
    expect(el.querySelector('nav#sidebar')).toBeNull();
    expect(button('connections').getAttribute('aria-pressed')).toBe('false');
    expect(button('connections').getAttribute('aria-label')).toBe('Connections');

    // Another view's icon opens the sidebar on that view.
    button('connections').click();
    fixture.detectChanges();
    expect(el.querySelector('nav#sidebar')?.getAttribute('aria-label')).toBe('Connections');
    expect(button('connections').getAttribute('aria-label')).toContain('Ctrl+B to hide');
  });

  it('adds and closes query tabs', async () => {
    const { fixture, el } = await render(ok);
    el.querySelector<HTMLButtonElement>('[aria-label="New query tab"]')!.click();
    fixture.detectChanges();
    const tabs = () => Array.from(el.querySelectorAll('[aria-label="Query tabs"] [role="tab"]'));
    expect(tabs().map((t) => t.textContent?.trim())).toEqual(['query-1.sql', 'query-2.sql']);
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    el.querySelector<HTMLButtonElement>('[aria-label="Close query-2.sql"]')!.click();
    fixture.detectChanges();
    expect(tabs().length).toBe(1);
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('cycles focus through regions with F6', async () => {
    const { el } = await render(ok);
    const shell = el.querySelector('.shell')!;
    const press = (shiftKey = false) =>
      shell.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', shiftKey, bubbles: true }));
    press();
    const first = document.activeElement;
    expect(first?.hasAttribute('data-region')).toBe(true);
    press();
    expect(document.activeElement).not.toBe(first);
    press(true);
    expect(document.activeElement).toBe(first);
    // B30: the activity bar is a region of its own, right after the header.
    const regions = Array.from(el.querySelectorAll('[data-region]'));
    expect(regions[1]?.tagName).toBe('APP-ACTIVITY-BAR');
  });

  it('binds an unbound tab to the connection opened in the sidebar, never rebinding (D049)', async () => {
    const other = { ...local, id: 'p2', name: 'db-other' };
    TestBed.overrideProvider(ProfilesIpc, { useValue: { list: async () => [local, other] } });
    const { fixture } = await render(ok);
    const explorer = TestBed.inject(ExplorerStore);
    const tabs = TestBed.inject(QueryTabsStore);
    const connect = async (id: string) => {
      explorer.activeProfileId.set(id);
      explorer.connectionState.update((m) => ({ ...m, [id]: { status: 'connected', facts } }));
      fixture.detectChanges();
      await fixture.whenStable();
    };
    expect(tabs.current()?.profileId).toBeNull();
    await connect('p1');
    expect(tabs.current()?.profileId).toBe('p1');
    await connect('p2');
    expect(tabs.current()?.profileId).toBe('p1');
    tabs.bind(tabs.current()!.id, null); // deliberately unbound: stays so
    fixture.detectChanges();
    await fixture.whenStable();
    expect(tabs.current()?.profileId).toBeNull();
  });

  it('labels the active production connection persistently in the header', async () => {
    const prod = {
      ...DEFAULT_PROFILE,
      id: 'p9',
      name: 'db-prod',
      environment: 'production' as const,
      sortOrder: 0,
      createdAtMs: 0,
      updatedAtMs: 0,
    };
    TestBed.overrideProvider(ProfilesIpc, { useValue: { list: async () => [prod] } });
    const { fixture, el } = await render(ok);
    const explorer = TestBed.inject(ExplorerStore);
    explorer.activeProfileId.set('p9');
    explorer.connectionState.set({
      p9: {
        status: 'connected',
        facts: {
          serverVersion: '8.4.11',
          currentUser: 'ops@%',
          connectionId: 3,
          tlsMode: 'verify_identity',
          tlsCipher: 'TLS_AES_256_GCM_SHA384',
        },
      },
    });
    await fixture.whenStable();
    fixture.detectChanges();
    const badge = el.querySelector('header app-env-badge');
    expect(badge?.textContent).toContain('Production');
    expect(badge?.textContent).toContain('db-prod');
    expect(badge?.classList).toContain('env-strong');
    expect(el.querySelector('footer')?.textContent).toContain(
      'Connected · MySQL 8.4.11 · ops@% · TLS verified',
    );
  });

  /** A tab bound to `local`, with helpers to type, press the run toggle and read panels. */
  async function workspace(profile = local, explorer: Partial<ExplorerIpc> = {}) {
    const sessionOpen = vi.fn(async () => ({
      sessionId: 's1',
      profileId: 'p1',
      serverVersion: '8.4.11',
      currentUser: 'u@%',
      connectionId: 12,
      tlsMode: 'required' as const,
      tlsCipher: 'X',
    }));
    sessionIpc = { sessionOpen, sessionClose: vi.fn(async () => true), ...explorer };
    let emit!: (m: StreamMessage) => void;
    const start = vi.fn(
      async (_session: string, _profile: string, _sql: string, handlers: RowStreamHandlers) => {
        const consumer = new RowStreamConsumer(handlers, async () => true);
        emit = (m) => consumer.handle(m);
        emit({ kind: 'started', streamId: 1, queryId: 'q1' });
        return { started: { queryId: 'q1', streamId: 1 }, consumer };
      },
    );
    const cancel = vi.fn(async () => true);
    TestBed.overrideProvider(QueryIpc, { useValue: { start, cancel } });
    TestBed.overrideProvider(ProfilesIpc, { useValue: { list: async () => [profile] } });
    const { fixture, el } = await render(ok);
    TestBed.inject(ExplorerStore).activeProfileId.set('p1');
    el.querySelector<HTMLButtonElement>('[aria-label="New query tab"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const view = fixture.debugElement.query(By.directive(SqlEditor)).componentInstance.editorView!;
    const settle = async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    /**
     * Waits until the current tab's run is no longer active. `ended` is applied only
     * after the grid rendered its rows (up to the 250 ms fallback flush), so a fixed
     * wait flakes on a loaded machine.
     */
    const untilEnded = async () => {
      const runs = TestBed.inject(QueryRunsStore);
      const tabs = TestBed.inject(QueryTabsStore);
      for (let i = 0; i < 200; i++) {
        const id = tabs.selectedId();
        if (id && !isActive(runs.get(id).phase)) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      await settle();
    };
    return {
      el,
      fixture,
      view,
      untilEnded,
      sessionOpen,
      sessionClose: sessionIpc.sessionClose as ReturnType<typeof vi.fn>,
      start,
      cancel,
      settle,
      emit: async (m: StreamMessage) => {
        emit(m);
        await settle();
      },
      type: (text: string) =>
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }),
      toggle: () => el.querySelector<HTMLButtonElement>('.run-toggle')!,
      panel: () => el.querySelector('.result-panel')!.textContent ?? '',
      status: () => el.querySelector('.query-status')?.textContent?.trim() ?? '',
    };
  }

  const ended = (outcome: Outcome, extra = {}): StreamMessage => ({
    kind: 'ended',
    outcome,
    rows: 0,
    batches: 0,
    bytes: 0,
    elapsedMs: 1250,
    ...extra,
  });

  it('rejects a multi-statement run without calling the backend', async () => {
    const w = await workspace();
    expect(
      w.el.querySelector<HTMLSelectElement>('[aria-label="Connection for this tab"]')!.value,
    ).toBe('p1');
    w.type("SELECT 'a;b';\n-- next\nDELETE FROM t");
    w.toggle().click();
    await w.settle();
    expect(w.panel()).toContain('2 statements found');
    expect(w.panel()).toContain('line 3');
    expect(w.sessionOpen).not.toHaveBeenCalled();
    expect(w.start).not.toHaveBeenCalled();
    const tab = w.el.querySelector('[aria-label="Query tabs"] [aria-selected="true"]');
    expect(tab?.textContent).toContain('(unsaved)');
  });

  it('runs a statement through running, receiving and succeeded', async () => {
    const w = await workspace();
    w.type('SELECT id FROM t;');
    w.toggle().click();
    await w.settle();
    expect(w.sessionOpen).toHaveBeenCalledExactlyOnceWith('p1', null, null);
    expect(w.start).toHaveBeenCalledWith(
      's1',
      'p1',
      'SELECT id FROM t',
      expect.anything(),
      false,
      {
        maxRows: 100_000,
        maxBytes: 32 * 1024 * 1024,
      },
      undefined,
    );
    expect(w.toggle().textContent).toContain('Stop');
    expect(w.status()).toMatch(/^Running…/);
    const id = { name: 'id', table: 't', schema: 'app', dbType: 'INT', kind: 'integer' };
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [id as never], elapsedMs: 2 });
    await w.emit({ kind: 'batch', seq: 0, rows: [[{ t: 'int', v: 1 }]], rowsTotal: 1200 });
    // The row counter is applied on the next frame, not per batch (D041).
    for (let i = 0; i < 50 && !w.status().includes('1,200 rows'); i++) {
      await new Promise((r) => setTimeout(r, 20));
      await w.settle();
    }
    expect(w.status()).toMatch(/^Receiving rows… · 1,200 rows/);
    await w.emit(ended('succeeded', { rows: 1200 }));
    // `ended` is applied only after the grid rendered the batch (250 ms fallback in jsdom).
    await w.untilEnded();
    await w.settle();
    expect(w.toggle().textContent).toContain('Run');
    expect(w.status()).toBe('Succeeded · 1,200 rows · 00:01.25');
    expect(w.el.querySelector('.elapsed')?.textContent).toBe('00:01.25');
  });

  it('refreshes cached names after a schema change succeeds, not otherwise (D050)', async () => {
    const w = await workspace();
    const invalidate = vi.spyOn(TestBed.inject(ExplorerStore), 'invalidate').mockResolvedValue();
    const run = async (sql: string, outcome: 'succeeded' | 'failed') => {
      w.type(sql);
      w.toggle().click();
      await w.settle();
      await w.emit(ended(outcome));
      await w.untilEnded();
      await w.settle();
    };
    await run('SELECT 1', 'succeeded');
    await run('DROP TABLE t', 'failed');
    expect(invalidate).not.toHaveBeenCalled();
    await run('CREATE TABLE t (id int)', 'succeeded');
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('stops a running statement and reports the confirmed cancellation', async () => {
    const w = await workspace();
    w.type('SELECT SLEEP(30)');
    w.toggle().click();
    await w.settle();
    w.toggle().click();
    await w.settle();
    expect(w.cancel).toHaveBeenCalledExactlyOnceWith('q1');
    expect(w.toggle().textContent).toContain('Stopping…');
    expect(w.toggle().disabled).toBe(true);
    await w.emit({ kind: 'cancelRequested', reason: 'stop', elapsedMs: 300 });
    await w.emit(
      ended('cancelled', { cancel: { reason: 'stop', status: 'confirmed', latencyMs: 11 } }),
    );
    expect(w.panel()).toContain('Query cancelled by MySQL');
    expect(w.panel()).toContain('MySQL confirmed the cancellation');
    expect(w.toggle().textContent).toContain('Run');
  });

  it('shows a backend rejection without leaving the tab running', async () => {
    const w = await workspace();
    w.start.mockRejectedValueOnce({
      category: 'validation',
      summary: 'A statement is already running in this tab',
      phase: 'persist',
      reason: 'session_busy',
      retrySafety: 'safe',
    });
    w.type('SELECT 1');
    w.toggle().click();
    await w.settle();
    expect(w.panel()).toContain('A statement is already running in this tab');
    expect(w.status()).toBe('Failed');
    expect(w.toggle().textContent).toContain('Run');
  });

  const idColumn = { name: 'id', table: 't', schema: 'app', dbType: 'INT', kind: 'integer' };

  it('keeps rows after a lost connection, offers only Reconnect and never re-runs', async () => {
    const w = await workspace();
    w.type('SELECT id FROM t FOR UPDATE');
    w.toggle().click();
    await w.settle();
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [idColumn as never], elapsedMs: 2 });
    await w.emit({ kind: 'batch', seq: 0, rows: [[{ t: 'int', v: 1 }]], rowsTotal: 1 });
    const lost = {
      category: 'outcome_unknown',
      summary: 'Connection lost before the operation could be confirmed',
      phase: 'execute',
      retrySafety: 'unsafe',
    } as const;
    await w.emit(ended('outcome_unknown', { rows: 1, error: lost }));
    await w.untilEnded();
    await w.settle();

    expect(w.panel()).toContain('Connection lost before the operation could be confirmed');
    expect(w.panel()).toContain('has not retried it');
    const labels = () =>
      Array.from(w.el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '');
    expect(labels().some((l) => /retry/i.test(l))).toBe(false);
    expect(w.sessionClose).toHaveBeenCalledWith('s1');
    expect(w.status()).toBe('Outcome unknown · 1 row · 00:01.25');
    // Run waits for Reconnect, also from the keyboard path.
    expect(w.toggle().disabled).toBe(true);
    const shell = w.fixture.componentInstance as unknown as {
      run(r: { sql: string; firstLine: number }): Promise<void>;
    };
    await shell.run({ sql: 'SELECT 1', firstLine: 1 });
    await w.settle();
    expect(w.start).toHaveBeenCalledTimes(1);
    expect(w.sessionOpen).toHaveBeenCalledTimes(1);

    w.el.querySelector<HTMLButtonElement>('.message-actions button')!.click();
    await w.settle();
    expect(w.sessionOpen).toHaveBeenCalledTimes(2);
    expect(w.start).toHaveBeenCalledTimes(1);
    expect(w.panel()).toContain('Connection lost before the operation could be confirmed');
    expect(w.panel()).toContain('Reconnected: new session (MySQL connection 12)');
    const actions = Array.from(w.el.querySelectorAll('.message-actions button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(actions).toEqual(['Copy diagnostics…']);
    expect(w.view.state.doc.toString()).toBe('SELECT id FROM t FOR UPDATE');
    const grids = w.el.querySelectorAll('app-query-results app-results-grid');
    const results = grids[grids.length - 1];
    expect(results.classList).not.toContain('hidden');
    expect(w.toggle().disabled).toBe(false);
  });

  it('confirms every run on a protected profile, showing the target and the SQL', async () => {
    const prod = {
      ...local,
      name: 'db-prod',
      environment: 'production' as const,
      protected: true,
      username: 'ops',
      host: 'db.example.org',
    };
    const w = await workspace(prod);
    const dialog = () => document.querySelector('app-run-confirm-dialog');
    const press = (label: RegExp) =>
      Array.from(dialog()!.querySelectorAll('button'))
        .find((b) => label.test(b.textContent ?? ''))!
        .click();
    // Waits on the state itself, not a fixed number of passes (flaky under load).
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await w.settle();
      expect(check()).toBe(true);
    };
    w.type('DELETE FROM orders');
    w.toggle().click();
    await until(() => dialog()?.querySelector('pre')?.textContent === 'DELETE FROM orders');
    expect(dialog()?.textContent).toContain('db-prod');
    expect(dialog()?.textContent).toContain('Production');
    expect(dialog()?.textContent).toContain('ops@db.example.org:3306');
    expect(dialog()?.querySelector('pre')?.textContent).toBe('DELETE FROM orders');
    expect(w.sessionOpen).not.toHaveBeenCalled();
    press(/^Cancel$/);
    await until(() => dialog() === null && w.panel().includes('Nothing was run'));
    expect(w.start).not.toHaveBeenCalled();

    for (let i = 1; i <= 2; i++) {
      await until(() => w.toggle().textContent?.includes('Run') === true);
      w.toggle().click();
      await until(() => dialog()?.querySelector('pre')?.textContent === 'DELETE FROM orders');
      press(/Run on db-prod/);
      await until(() => w.start.mock.calls.length === i);
      expect(w.start).toHaveBeenLastCalledWith(
        's1',
        'p1',
        'DELETE FROM orders',
        expect.anything(),
        true,
        expect.anything(),
        undefined,
      );
      await w.emit(ended('succeeded'));
    }
  });

  it('keeps a truncation banner, copies raw values and exports loaded rows as CSV', async () => {
    const written: string[] = [];
    const exportIpc = {
      begin: vi.fn(async () => ({ exportId: 'e1', fileName: 'query-2.csv' })),
      write: vi.fn(async (_id: string, chunk: string) => written.push(chunk)),
      finish: vi.fn(async () => 42),
    };
    TestBed.overrideProvider(ExportIpc, { useValue: exportIpc });
    const clipboard = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboard },
      configurable: true,
    });
    const w = await workspace();
    w.type('SELECT d, n FROM t');
    w.toggle().click();
    await w.settle();
    const dec = { ...idColumn, name: 'd', dbType: 'DECIMAL', kind: 'decimal' };
    const txt = { ...idColumn, name: 'n', dbType: 'VARCHAR', kind: 'text' };
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [dec, txt] as never, elapsedMs: 1 });
    await w.emit({
      kind: 'batch',
      seq: 0,
      rows: [
        [{ t: 'decimal', v: '1.10' }, { t: 'null' }],
        [
          { t: 'bigIntStr', v: '18446744073709551615' },
          { t: 'text', v: '' },
        ],
      ],
      rowsTotal: 2,
    });
    await w.emit({
      kind: 'truncated',
      reason: 'rows',
      rowsRetained: 2,
      bytesRetained: 80,
      maxRows: 2,
      maxBytes: 1 << 20,
    });
    await w.emit(ended('succeeded', { rows: 2, rowsDiscarded: 5 }));
    await w.untilEnded();
    await w.settle();

    const view = () => w.el.querySelectorAll('app-query-results')[1] as HTMLElement;
    expect(view().querySelector('.banner')?.textContent).toContain(
      'Only the first 2 rows kept (row limit 2) · 5 more read and discarded',
    );
    expect(view().querySelector('.banner')?.textContent).toContain('cover the loaded rows only');
    expect(w.status()).toContain('2 rows · truncated');

    const grids = w.fixture.debugElement.queryAll(By.directive(ResultsGrid));
    const grid = grids[grids.length - 1].componentInstance as ResultsGrid;
    (grid as unknown as { api: { selectAll(): void } }).api.selectAll();
    await w.settle();
    const button = (label: string) =>
      Array.from(view().querySelectorAll<HTMLButtonElement>('.bar button')).find((b) =>
        b.textContent?.includes(label),
      )!;
    expect(button('Copy selected').textContent).toContain('(2)');
    button('Copy selected').click();
    await w.settle();
    expect(clipboard).toHaveBeenCalledWith('1.10\tNULL\n18446744073709551615\t');
    expect(view().querySelector('.feedback')?.textContent).toContain('Copied 2 rows.');

    button('Export loaded rows').click();
    await w.settle();
    expect(exportIpc.begin).toHaveBeenCalledWith('query-2');
    expect(written.join('')).toBe('d,n\r\n1.10,\r\n18446744073709551615,""\r\n');
    expect(exportIpc.finish).toHaveBeenCalledWith('e1', true);
    expect(view().querySelector('.feedback')?.textContent).toContain(
      'Exported 2 loaded rows to query-2.csv (42 B). The result was truncated',
    );

    // A failed write abandons the file.
    exportIpc.write.mockRejectedValueOnce({
      category: 'storage',
      summary: 'The export file could not be written',
      phase: 'persist',
      retrySafety: 'safe',
    });
    button('Export loaded rows').click();
    await w.settle();
    expect(exportIpc.finish).toHaveBeenLastCalledWith('e1', false);
    expect(view().querySelector('.feedback')?.textContent).toContain('No file was written');
  });

  it('runs to a CSV file: save dialog first, rows bypass the grid, Stop removes the file', async () => {
    const exportIpc = {
      begin: vi.fn(async () => null as { exportId: string; fileName: string } | null),
      finish: vi.fn(async () => 0),
    };
    TestBed.overrideProvider(ExportIpc, { useValue: exportIpc });
    const w = await workspace();
    const toFile = () =>
      Array.from(w.el.querySelectorAll<HTMLButtonElement>('.toolbar button')).find((b) =>
        b.textContent?.includes('Run to CSV file'),
      )!;
    w.type('SELECT * FROM big');

    // Dialog cancelled: nothing runs, not even a session.
    toFile().click();
    await w.settle();
    expect(exportIpc.begin).toHaveBeenCalledWith('query-2');
    expect(w.sessionOpen).not.toHaveBeenCalled();
    expect(w.start).not.toHaveBeenCalled();

    exportIpc.begin.mockResolvedValue({ exportId: 'e1', fileName: 'big.csv' });
    toFile().click();
    await w.settle();
    expect(w.start).toHaveBeenCalledExactlyOnceWith(
      's1',
      'p1',
      'SELECT * FROM big',
      expect.anything(),
      false,
      expect.anything(),
      'e1',
    );
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [idColumn] as never, elapsedMs: 1 });
    await w.emit({ kind: 'exportProgress', rows: 20_000, bytes: 1 << 20 });
    expect(w.status()).toMatch(/^Receiving rows… · 20,000 rows/);
    const view = () => w.el.querySelectorAll('app-query-results')[1] as HTMLElement;
    expect(view().textContent).toContain('Writing rows to big.csv… 20,000 so far.');
    expect(view().querySelector('app-results-grid')).toBeNull();

    w.toggle().click();
    await w.settle();
    expect(w.cancel).toHaveBeenCalledExactlyOnceWith('q1');
    await w.emit(
      ended('cancelled', {
        rows: 25_000,
        cancel: { reason: 'stop', status: 'confirmed', latencyMs: 4 },
        export: { fileName: 'big.csv', rows: 25_000, bytes: 1 << 21, committed: false },
      }),
    );
    await w.untilEnded();
    expect(w.panel()).toContain('Query cancelled by MySQL');
    expect(w.panel()).toContain('No file was saved: the partial big.csv was removed.');
    // The run took the export over; the shell's cleanup is a harmless no-op then.
    expect(exportIpc.finish).toHaveBeenCalledWith('e1', false);

    // Success: the message names the file and the rows written.
    exportIpc.begin.mockResolvedValue({ exportId: 'e2', fileName: 'big.csv' });
    toFile().click();
    await w.settle();
    await w.emit(
      ended('succeeded', {
        rows: 1_000_000,
        export: { fileName: 'big.csv', rows: 1_000_000, bytes: 1 << 26, committed: true },
      }),
    );
    await w.untilEnded();
    expect(w.panel()).toContain('1,000,000 rows written to big.csv');
  });

  it('opens a table from the tree in a table tab, with its first rows (B29, D047)', async () => {
    const w = await workspace();
    sessionIpc.tableDetails = vi.fn(async () => {
      throw { category: 'connection', phase: 'receive', summary: 'not in this test' };
    });
    w.type('SELECT 1 -- my own work');
    const sidebar = w.fixture.debugElement.query(By.directive(ConnectionSidebar));
    const open = () =>
      (sidebar.componentInstance as ConnectionSidebar).openTable.emit({
        profileId: 'p1',
        schema: 'app',
        table: 'orders',
      });
    open();
    await w.settle();
    const sql = 'SELECT * FROM `app`.`orders` LIMIT 1000';
    expect(w.sessionOpen).toHaveBeenCalledExactlyOnceWith('p1', null, 'app');
    expect(w.start).toHaveBeenCalledExactlyOnceWith(
      's1',
      'p1',
      sql,
      expect.anything(),
      false,
      expect.anything(),
      undefined,
    );
    const store = TestBed.inject(QueryTabsStore);
    expect(store.tabs().length).toBe(3);
    expect(store.tabs()[2]).toMatchObject({
      profileId: 'p1',
      text: '',
      table: { schema: 'app', table: 'orders', mode: 'data' },
    });
    expect(store.tabs()[1].text).toBe('SELECT 1 -- my own work');
    expect(store.selectedId()).toBe(store.tabs()[2].id);
    // No query toolbar or editor; the table's own bar instead.
    expect(w.el.querySelector('app-sql-editor')).toBeNull();
    expect(w.el.querySelector('[aria-label="Connection for this tab"]')).toBeNull();
    expect(w.el.querySelector('app-table-tab')).not.toBeNull();

    // Opening it again selects the same tab and doesn't run again.
    store.select(store.tabs()[1].id);
    open();
    await w.settle();
    expect(store.tabs().length).toBe(3);
    expect(store.selectedId()).toBe(store.tabs()[2].id);
    expect(w.start).toHaveBeenCalledTimes(1);
  });

  it('switches the sidebar between connections and history', async () => {
    TestBed.overrideProvider(HistoryIpc, {
      useValue: {
        list: async () => [],
        policy: async () => ({ enabled: true, retainSql: false, maxEntries: 1000, maxAgeDays: 90 }),
        onChanged: async () => () => undefined,
      },
    });
    const { fixture, el } = await render(ok);
    const history = el.querySelector<HTMLButtonElement>(
      '[aria-label="Activity bar"] [data-id="history"]',
    )!;
    expect(el.querySelector('app-connection-sidebar')).not.toBeNull();
    // Collapsed first: History opens the sidebar on History.
    el.querySelector<HTMLButtonElement>(
      '[aria-label="Activity bar"] [data-id="connections"]',
    )!.click();
    fixture.detectChanges();
    history.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const panel = el.querySelector('app-query-history')!;
    expect(el.querySelector('nav#sidebar')?.getAttribute('aria-label')).toBe('History');
    expect(history.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('app-connection-sidebar')).toBeNull();
    expect(panel.textContent).toContain('Statements you run appear here.');
    expect(panel.textContent).toContain('SQL text is not kept');
  });

  it('keeps every message, with details, diagnostics and Test connection', async () => {
    const test = vi.fn(async () => ({
      elapsedMs: 9,
      serverVersion: '8.4.11',
      currentUser: 'u@%',
      connectionId: 5,
      tlsMode: 'required' as const,
      tlsCipher: 'X',
    }));
    const w = await workspace({ ...local, host: 'db.internal.example', username: 'ops_admin' });
    TestBed.inject(ProfilesIpc).test = test;
    // 1: the connection is refused.
    w.sessionOpen.mockRejectedValueOnce({
      category: 'connection',
      summary: 'Could not reach the database server',
      phase: 'connect',
      reason: 'refused',
      retrySafety: 'safe',
      elapsedMs: 3,
    });
    w.type("SELECT 'SECRET_LITERAL'");
    w.toggle().click();
    await w.settle();
    // 2: it runs and fails with a syntax error that quotes the SQL.
    w.toggle().click();
    await w.settle();
    await w.emit(
      ended('failed', {
        error: {
          category: 'sql',
          summary: 'The server rejected the statement',
          phase: 'execute',
          mysqlCode: 1064,
          sqlState: '42000',
          driverMessage: "syntax error near 'SECRET_LITERAL'",
          retrySafety: 'safe',
          queryId: 'q1',
        },
      }),
    );
    const items = () => Array.from(w.el.querySelectorAll('.log > li'));
    expect(items().length).toBe(2);
    expect(items()[0].textContent).toContain('MySQL 1064');
    expect(items()[1].textContent).toContain('Connection refused');
    expect(items()[0].querySelector('details summary')?.textContent).toBe('Details');
    expect(items()[0].querySelector('details')?.textContent).toContain('1064 (42000)');

    // Test connection on the refused one notes the result there.
    const testButton = Array.from(items()[1].querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Test connection'),
    )!;
    testButton.click();
    await w.settle();
    expect(test).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'db.internal.example' }),
      null,
      'p1',
    );
    expect(items()[1].textContent).toContain('Connection test succeeded in 9 ms (MySQL 8.4.11).');
    expect(w.start).toHaveBeenCalledTimes(1);

    // Copy diagnostics previews a redacted report.
    Array.from(items()[0].querySelectorAll('button'))
      .find((b) => b.textContent?.includes('Copy diagnostics'))!
      .click();
    await w.settle();
    const preview = document.querySelector('app-diagnostics-dialog pre')!.textContent!;
    expect(preview).toContain('MySQL code: 1064');
    expect(preview).toContain('Query id: q1');
    for (const secret of ['SECRET_LITERAL', 'db.internal.example', 'ops_admin']) {
      expect(preview).not.toContain(secret);
    }
    (
      document.querySelector('app-diagnostics-dialog [dialog-actions] button') as HTMLElement
    ).click();
    await w.settle();

    Array.from(w.el.querySelectorAll<HTMLButtonElement>('.bar button'))
      .find((b) => b.textContent?.includes('Clear messages'))!
      .click();
    await w.settle();
    expect(w.panel()).toContain('No messages.');
  });

  const key = (el: HTMLElement, k: string, extra: KeyboardEventInit = {}) => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: k,
        bubbles: true,
        cancelable: true,
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
        ...extra,
      }),
    );
  };

  it('stops with Mod+., opens tabs with Mod+T, toggles the sidebar with Mod+B', async () => {
    const w = await workspace();
    w.type('SELECT SLEEP(30)');
    w.toggle().click();
    await w.settle();
    const editor = w.el.querySelector('.cm-content') as HTMLElement;
    key(editor, '.');
    await w.settle();
    expect(w.cancel).toHaveBeenCalledExactlyOnceWith('q1');
    expect(w.toggle().textContent).toContain('Stopping…');

    const tabs = () => w.el.querySelectorAll('[aria-label="Query tabs"] [role="tab"]').length;
    const before = tabs();
    key(w.el.querySelector('.shell')!, 't');
    await w.settle();
    expect(tabs()).toBe(before + 1);

    key(w.el.querySelector('.shell')!, 'b');
    await w.settle();
    expect(w.el.querySelector('nav[aria-label="Sidebar"]')).toBeNull();

    key(w.el.querySelector('.shell')!, '/');
    await w.settle();
    const dialog = document.querySelector('app-shortcuts-dialog')!;
    expect(dialog.textContent).toContain('Stop the running statement');
    expect(dialog.querySelectorAll('tr').length).toBeGreaterThan(10);
  });

  it('announces each state once, never per batch or clock tick', async () => {
    const w = await workspace();
    const announce = vi.spyOn(TestBed.inject(Announcer), 'announce');
    w.type('SELECT id FROM t');
    w.toggle().click();
    await w.settle();
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [idColumn as never], elapsedMs: 1 });
    for (let i = 0; i < 5; i++) {
      await w.emit({ kind: 'batch', seq: i, rows: [[{ t: 'int', v: i }]], rowsTotal: i + 1 });
    }
    await new Promise((r) => setTimeout(r, 250));
    await w.emit(ended('succeeded', { rows: 5 }));
    await w.untilEnded();
    await w.settle();
    // "Connecting…" is coalesced away when the session opens at once, as here.
    expect(announce.mock.calls.map((c) => c[0]).filter((t) => t !== 'Connecting…')).toEqual([
      'Running…',
      'Statement succeeded in 1.3 s',
    ]);
    // The status bar ticks, but is not a live region.
    expect(w.el.querySelector('.query-status')?.closest('[aria-live]')).toBeNull();
  });

  it('lists statements a previous page left running, never as finished, with Stop', async () => {
    const orphan = { queryId: 'q-old-1234', sessionId: 's-old', profileId: 'p1', startedAtMs: 1 };
    let running = [orphan];
    const cancel = vi.fn(async () => true);
    TestBed.overrideProvider(QueryIpc, {
      useValue: {
        rendererReset: async () => [orphan],
        listRunning: async () => running,
        cancel,
      },
    });
    TestBed.overrideProvider(ProfilesIpc, { useValue: { list: async () => [local] } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { fixture, el } = await render(ok);
      await fixture.whenStable();
      fixture.detectChanges();
      const banner = () => el.querySelector('[aria-label="Statements from before the reload"]');
      const text = () => banner()?.textContent?.replace(/\s+/g, ' ') ?? '';
      expect(text()).toContain('q-old-12 on db-local · still running');
      expect(text()).not.toMatch(/succeeded|finished/);
      (banner()!.querySelector('button') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(cancel).toHaveBeenCalledWith('q-old-1234');
      expect(text()).toContain('stopping…');
      running = [];
      await vi.advanceTimersByTimeAsync(1100);
      fixture.detectChanges();
      expect(text()).toContain('ended (see History for the outcome)');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists schemas once the tab has a connection, switches the session and follows a typed USE', async () => {
    let release!: () => void;
    const listed = new Promise<void>((r) => (release = r));
    const sessionUseSchema = vi.fn(async (_s: string, _p: string, schema: string) => schema);
    const w = await workspace(local, {
      open: vi.fn(async () => facts),
      schemas: vi.fn(async () => {
        await listed;
        return {
          items: [
            { name: 'app_db', system: false },
            { name: 'reports', system: false },
          ],
          truncated: false,
        };
      }),
      sessionUseSchema,
    });
    const select = () =>
      w.el.querySelector<HTMLSelectElement>('[aria-label="Schema for this tab"]')!;
    const labels = () => Array.from(select().options).map((o) => o.textContent?.trim());
    expect(select().disabled).toBe(false);
    // B31: listed without opening the select, so the native popup is never empty.
    await w.settle();
    expect(labels()).toEqual(['Server default', 'Loading schemas…']);
    release();
    await w.settle();
    expect(labels()).toEqual(['Server default', 'app_db', 'reports']);
    // Without a session the choice is kept for the next one.
    select().value = 'reports';
    select().dispatchEvent(new Event('change'));
    await w.settle();
    expect(sessionUseSchema).not.toHaveBeenCalled();
    w.type('SELECT 1');
    w.toggle().click();
    await w.settle();
    expect(w.sessionOpen).toHaveBeenLastCalledWith('p1', null, 'reports');
    await w.emit({ kind: 'schemaChanged', schema: 'app_db' });
    await w.emit(ended('succeeded'));
    await w.settle();
    expect(select().value).toBe('app_db');
    expect(w.el.querySelector('.schema-status')?.textContent).toContain('Schema: app_db');
    // With the session open, a choice runs USE there.
    select().value = 'reports';
    select().dispatchEvent(new Event('change'));
    await w.settle();
    expect(sessionUseSchema).toHaveBeenCalledWith('s1', 'p1', 'reports');
  });

  it('leads Run without a connection to the outlined connection select', async () => {
    const w = await workspace();
    const connection = w.el.querySelector<HTMLSelectElement>(
      '[aria-label="Connection for this tab"]',
    )!;
    connection.value = '';
    connection.dispatchEvent(new Event('change'));
    await w.settle();
    expect(connection.classList).toContain('needs-connection');
    expect(w.el.querySelector('.toolbar .hint')).toBeNull();
    const announce = vi.spyOn(TestBed.inject(Announcer), 'announce');
    w.type('SELECT 1');
    expect(w.toggle().disabled).toBe(false);
    w.toggle().click();
    await w.settle();
    expect(document.activeElement).toBe(connection);
    expect(announce).toHaveBeenCalledWith('Choose a connection for this tab');
    expect(w.panel()).not.toContain('No connection');
    expect(w.sessionOpen).not.toHaveBeenCalled();
  });

  it("lists a connecting profile's schemas once it connects, and only once", async () => {
    let connected!: () => void;
    const opened = new Promise<void>((r) => (connected = r));
    const schemas = vi.fn(async () => ({
      items: [{ name: 'app_db', system: false }],
      truncated: false,
    }));
    const open = vi.fn(async () => {
      await opened;
      return facts;
    });
    const w = await workspace(local, { open, schemas });
    await w.settle();
    expect(schemas).not.toHaveBeenCalled();
    connected();
    await w.settle();
    expect(schemas).toHaveBeenCalledTimes(1);
    expect(
      Array.from(
        w.el.querySelector<HTMLSelectElement>('[aria-label="Schema for this tab"]')!.options,
      ).map((o) => o.textContent?.trim()),
    ).toContain('app_db');
  });

  it('shows a failed schema list with a retry that asks for a rejected password', async () => {
    const auth = {
      category: 'authentication' as const,
      summary: 's',
      phase: 'authenticate' as const,
      retrySafety: 'safe' as const,
    };
    const open = vi
      .fn()
      .mockImplementationOnce(() => Promise.reject(auth))
      .mockImplementationOnce(async () => facts);
    const schemas = vi.fn(async () => ({
      items: [{ name: 'app_db', system: false }],
      truncated: false,
    }));
    const dialogOpen = vi.fn(() => ({ closed: of('typed-pw') }));
    TestBed.overrideProvider(AppDialog, { useValue: { open: dialogOpen } });
    const w = await workspace({ ...local, passwordStorage: 'session' }, { open, schemas });
    await w.settle();
    const retry = w.el.querySelector<HTMLButtonElement>('.schema-retry')!;
    expect(retry.getAttribute('aria-label')).toMatch(/^Couldn't list schemas: .+\. Retry$/);
    expect(schemas).not.toHaveBeenCalled();
    retry.click();
    await w.settle();
    expect(dialogOpen).toHaveBeenCalled();
    expect(open).toHaveBeenLastCalledWith('p1', 'typed-pw');
    expect(w.el.querySelector('.schema-retry')).toBeNull();
    expect(
      Array.from(
        w.el.querySelector<HTMLSelectElement>('[aria-label="Schema for this tab"]')!.options,
      ).map((o) => o.textContent?.trim()),
    ).toContain('app_db');
  });

  it('keeps each result set in its own grid with a switcher; export follows the shown set', async () => {
    const written: string[] = [];
    TestBed.overrideProvider(ExportIpc, {
      useValue: {
        begin: async () => ({ exportId: 'e1', fileName: 'r.csv' }),
        write: async (_id: string, chunk: string) => written.push(chunk),
        finish: async () => 1,
      },
    });
    const w = await workspace();
    w.type('CALL two_sets()');
    w.toggle().click();
    await w.settle();
    const col = (name: string) => ({ ...idColumn, name });
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [col('a')] as never, elapsedMs: 1 });
    await w.emit({ kind: 'batch', seq: 0, rows: [[{ t: 'int', v: 1 }]], rowsTotal: 1 });
    await w.emit({ kind: 'resultEnd', resultIndex: 0, affectedRows: 0, warnings: 0, elapsedMs: 1 });
    await w.emit({
      kind: 'columns',
      resultIndex: 1,
      columns: [col('b'), col('c')] as never,
      elapsedMs: 2,
    });
    await w.emit({
      kind: 'batch',
      seq: 1,
      rows: [
        [
          { t: 'int', v: 2 },
          { t: 'int', v: 3 },
        ],
        [
          { t: 'int', v: 4 },
          { t: 'int', v: 5 },
        ],
      ],
      rowsTotal: 3,
    });
    await w.emit({ kind: 'resultEnd', resultIndex: 1, affectedRows: 0, warnings: 0, elapsedMs: 2 });
    // The procedure's final OK packet: a set without columns adds no grid.
    await w.emit({ kind: 'columns', resultIndex: 2, columns: [], elapsedMs: 3 });
    await w.emit(ended('succeeded', { rows: 3 }));
    await w.untilEnded();
    await w.settle();

    const view = () => w.el.querySelectorAll('app-query-results')[1] as HTMLElement;
    const tabs = () =>
      Array.from(
        view().querySelectorAll<HTMLButtonElement>('[aria-label="Result sets"] [role="tab"]'),
      );
    expect(tabs().map((t) => t.textContent?.trim())).toEqual(['Result 1', 'Result 2']);
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true');
    expect(view().querySelectorAll('app-results-grid').length).toBe(2);
    expect(view().querySelector('.loaded')?.textContent).toContain('2 rows loaded in result 2');

    tabs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await w.settle();
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true');
    expect(view().querySelector('.loaded')?.textContent).toContain('1 row loaded in result 1');

    Array.from(view().querySelectorAll<HTMLButtonElement>('.bar button'))
      .find((b) => b.textContent?.includes('Export loaded rows'))!
      .click();
    await w.settle();
    expect(written.join('')).toBe('a\r\n1\r\n');
  });

  it('shows an open transaction and asks before closing the tab', async () => {
    const w = await workspace();
    const until = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await w.settle();
      expect(check()).toBe(true);
    };
    w.type('BEGIN');
    w.toggle().click();
    await w.settle();
    await w.emit({ kind: 'transaction', open: true });
    await w.emit(ended('succeeded'));
    await w.untilEnded();
    const badge = () => w.el.querySelector('.tx-badge');
    expect(badge()?.textContent).toContain('Transaction open');

    const tabs = () => w.el.querySelectorAll('[aria-label="Query tabs"] [role="tab"]').length;
    const before = tabs();
    w.el.querySelector<HTMLButtonElement>('[aria-label="Close query-2.sql"]')!.click();
    const dialog = () => document.querySelector('app-confirm-dialog');
    await until(() => dialog()?.textContent?.includes('roll back') === true);
    expect(dialog()?.textContent).toContain('query-2.sql has an open transaction');
    Array.from(dialog()!.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Cancel')!
      .click();
    await until(() => dialog() === null);
    expect(tabs()).toBe(before);

    // COMMIT ends it: the badge goes and closing doesn't ask about it.
    w.type('COMMIT');
    w.toggle().click();
    await w.settle();
    await w.emit({ kind: 'transaction', open: false });
    await w.emit(ended('succeeded'));
    await w.untilEnded();
    expect(badge()).toBeNull();
  });
});
