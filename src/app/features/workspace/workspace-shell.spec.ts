import { TestBed } from '@angular/core/testing';
import { AppIpc } from '../../core/ipc/app.ipc';
import { ProfilesIpc } from '../../core/ipc/profiles.ipc';

// The shell treats a missing Tauri bridge as a browser preview; tests simulate the app.
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
import { WorkspaceShell } from './workspace-shell';

describe('WorkspaceShell', () => {
  beforeEach(() => localStorage.clear());

  async function render(ipc: Partial<AppIpc>) {
    await TestBed.configureTestingModule({
      imports: [WorkspaceShell],
      providers: [
        { provide: AppIpc, useValue: ipc },
        { provide: ProfilesIpc, useValue: { list: async () => [] } },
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
});
