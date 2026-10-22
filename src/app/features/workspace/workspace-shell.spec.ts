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
import { ExplorerStore } from '../connections/explorer.store';
import { SqlEditor } from '../query-workspace/sql-editor/sql-editor';

// The shell treats a missing Tauri bridge as a browser preview; tests simulate the app.
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
import { WorkspaceShell } from './workspace-shell';

const local = {
  ...DEFAULT_PROFILE,
  id: 'p1',
  name: 'db-local',
  sortOrder: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};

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

  const ok = { appVersion: async () => ({ name: 'threshold-sql', version: '0.1.0' }) };

  it('renders the UX_SPEC regions as labelled landmarks', async () => {
    const { el } = await render(ok);
    expect(el.querySelector('header[aria-label="Application header"]')).not.toBeNull();
    expect(el.querySelector('nav[aria-label="Connections"]')).not.toBeNull();
    expect(el.querySelector('main[aria-label="Query workspace"]')).not.toBeNull();
    expect(el.querySelector('[role="tablist"][aria-label="Query tabs"]')).not.toBeNull();
    expect(el.querySelector('[role="toolbar"][aria-label="Query actions"]')).not.toBeNull();
    expect(el.querySelector('section[aria-label="Results"]')).not.toBeNull();
    expect(el.querySelector('footer[aria-label="Status"]')?.textContent).toContain(
      'threshold-sql 0.1.0',
    );
  });

  it('reports an unavailable backend instead of hanging', async () => {
    const { el } = await render({ appVersion: () => Promise.reject(new Error('no ipc')) });
    expect(el.querySelector('footer [role="alert"]')?.textContent).toContain('no ipc');
  });

  it('collapses the sidebar and keeps the toggle state accessible', async () => {
    const { fixture, el } = await render(ok);
    const toggle = el.querySelector<HTMLButtonElement>('button[aria-controls="sidebar"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    fixture.detectChanges();
    expect(el.querySelector('nav[aria-label="Connections"]')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show connections');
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
  async function workspace(profile = local) {
    const sessionOpen = vi.fn(async () => ({
      sessionId: 's1',
      profileId: 'p1',
      serverVersion: '8.4.11',
      currentUser: 'u@%',
      connectionId: 12,
      tlsMode: 'required' as const,
      tlsCipher: 'X',
    }));
    sessionIpc = { sessionOpen, sessionClose: vi.fn(async () => true) };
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
    return {
      el,
      fixture,
      view,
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
    expect(w.sessionOpen).toHaveBeenCalledExactlyOnceWith('p1', null);
    expect(w.start).toHaveBeenCalledWith('s1', 'p1', 'SELECT id FROM t', expect.anything(), false);
    expect(w.toggle().textContent).toContain('Stop');
    expect(w.status()).toMatch(/^Running…/);
    const id = { name: 'id', table: 't', schema: 'app', dbType: 'INT', kind: 'integer' };
    await w.emit({ kind: 'columns', resultIndex: 0, columns: [id as never], elapsedMs: 2 });
    await w.emit({ kind: 'batch', seq: 0, rows: [[{ t: 'int', v: 1 }]], rowsTotal: 1200 });
    expect(w.status()).toMatch(/^Receiving rows… · 1,200 rows/);
    await w.emit(ended('succeeded', { rows: 1200 }));
    // `ended` is applied only after the grid rendered the batch (250 ms fallback in jsdom).
    await new Promise((r) => setTimeout(r, 300));
    await w.settle();
    expect(w.toggle().textContent).toContain('Run');
    expect(w.status()).toBe('Succeeded · 1,200 rows · 00:01.25');
    expect(w.el.querySelector('.elapsed')?.textContent).toBe('00:01.25');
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
    await new Promise((r) => setTimeout(r, 300));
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
    expect(w.el.querySelector('.message-actions')).toBeNull();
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
    w.type('DELETE FROM orders');
    w.toggle().click();
    await w.settle();
    expect(dialog()?.textContent).toContain('db-prod');
    expect(dialog()?.textContent).toContain('Production');
    expect(dialog()?.textContent).toContain('ops@db.example.org:3306');
    expect(dialog()?.querySelector('pre')?.textContent).toBe('DELETE FROM orders');
    expect(w.sessionOpen).not.toHaveBeenCalled();
    press(/^Cancel$/);
    await w.settle();
    expect(dialog()).toBeNull();
    expect(w.start).not.toHaveBeenCalled();
    expect(w.panel()).toContain('Nothing was run');

    for (let i = 1; i <= 2; i++) {
      w.toggle().click();
      await w.settle();
      expect(dialog()).not.toBeNull();
      press(/Run on db-prod/);
      await w.settle();
      expect(w.start).toHaveBeenCalledTimes(i);
      expect(w.start).toHaveBeenLastCalledWith(
        's1',
        'p1',
        'DELETE FROM orders',
        expect.anything(),
        true,
      );
      await w.emit(ended('succeeded'));
    }
  });
});
