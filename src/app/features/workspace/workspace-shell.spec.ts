import { TestBed } from '@angular/core/testing';
import { AppIpc } from '../../core/ipc/app.ipc';
import { DEFAULT_PROFILE, ProfilesIpc } from '../../core/ipc/profiles.ipc';
import { By } from '@angular/platform-browser';
import { DraftsIpc } from '../../core/ipc/drafts.ipc';
import { ExplorerIpc } from '../../core/ipc/explorer.ipc';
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

  it('rejects a multi-statement run without calling the backend', async () => {
    const sessionOpen = vi.fn(async () => ({
      sessionId: 's1',
      profileId: 'p1',
      serverVersion: '8.4.11',
      currentUser: 'u@%',
      connectionId: 12,
      tlsMode: 'required' as const,
      tlsCipher: 'X',
    }));
    sessionIpc = { sessionOpen };
    TestBed.overrideProvider(ProfilesIpc, { useValue: { list: async () => [local] } });
    const { fixture, el } = await render(ok);
    TestBed.inject(ExplorerStore).activeProfileId.set('p1');
    el.querySelector<HTMLButtonElement>('[aria-label="New query tab"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const select = el.querySelector<HTMLSelectElement>('[aria-label="Connection for this tab"]')!;
    expect(select.value).toBe('p1');

    const view = fixture.debugElement.query(By.directive(SqlEditor)).componentInstance.editorView!;
    const type = (text: string) =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    const run = async () => {
      el.querySelector<HTMLButtonElement>('[role="toolbar"] button')!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      return el.querySelector('.result-panel')!.textContent ?? '';
    };

    type("SELECT 'a;b';\n-- next\nDELETE FROM t");
    const rejected = await run();
    expect(rejected).toContain('2 statements found');
    expect(rejected).toContain('line 3');
    expect(sessionOpen).not.toHaveBeenCalled();

    type('SELECT 1;');
    expect(await run()).toContain('Statement accepted');
    expect(sessionOpen).toHaveBeenCalledExactlyOnceWith('p1', null);
    const tab = el.querySelector('[aria-label="Query tabs"] [aria-selected="true"]');
    expect(tab?.textContent).toContain('(unsaved)');
  });
});
