import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AppError } from '../../core/errors/app-error';
import { ExplorerIpc } from '../../core/ipc/explorer.ipc';
import { DEFAULT_PROFILE, Profile } from '../../core/ipc/profiles.ipc';
import { AppDialog } from '../../shared/ui/dialog';
import { ConnectionsStore } from './connections.store';
import { previewSql, SchemaTree, TableRef } from './schema-tree';

const profile: Profile = {
  ...DEFAULT_PROFILE,
  id: 'p1',
  name: 'dev',
  username: 'app',
  sortOrder: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
};
const facts = {
  serverVersion: '8.4.11',
  currentUser: 'app@%',
  connectionId: 1,
  tlsMode: 'required' as const,
  tlsCipher: 'X',
};

describe('SchemaTree', () => {
  async function render(ipc: Partial<ExplorerIpc>, dialog: Partial<AppDialog> = {}) {
    TestBed.configureTestingModule({
      imports: [SchemaTree],
      providers: [
        { provide: ExplorerIpc, useValue: ipc },
        { provide: ConnectionsStore, useValue: { profiles: () => [profile], remove: vi.fn() } },
        { provide: AppDialog, useValue: dialog },
      ],
    });
    const fixture = TestBed.createComponent(SchemaTree);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const items = () => Array.from(el.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 0));
      fixture.detectChanges();
    };
    const key = async (target: HTMLElement, k: string) => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      await settle();
    };
    return { fixture, el, items, key, settle };
  }

  const ipc: Partial<ExplorerIpc> = {
    open: async () => facts,
    schemas: async () => ({
      items: [
        { name: 'app', system: false },
        { name: 'mysql', system: true },
      ],
      truncated: false,
    }),
    tables: async () => ({
      items: [
        { name: 'orders', kind: 'table', engine: 'InnoDB', comment: '' },
        { name: 'v_orders', kind: 'view', engine: null, comment: '' },
      ],
      truncated: false,
    }),
    columns: async () => ({
      items: [
        { name: 'id', columnType: 'int', nullable: false, key: 'PRI', default: null, extra: '' },
      ],
      truncated: false,
    }),
  };

  it('is a tree with one tab stop and expands lazily with the keyboard', async () => {
    const { el, items, key } = await render(ipc);
    expect(el.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Connections');
    expect(items().map((i) => i.tabIndex)).toEqual([0]);
    // D046: a disconnected profile has nothing to expand.
    expect(items()[0].getAttribute('aria-expanded')).toBeNull();

    await key(items()[0], 'Enter'); // connect + expand
    expect(items().map((i) => i.querySelector('.label')?.textContent?.trim())).toEqual([
      'dev',
      'app',
      'mysql',
    ]);
    expect(items()[1].getAttribute('aria-level')).toBe('2');
    expect(items()[2].classList).toContain('muted');
    const badge = items()[0].querySelector<HTMLElement>('.badge')!;
    expect(badge.textContent).toContain('LOCAL');
    expect(badge.querySelector('app-icon')).toBeNull();

    await key(items()[0], 'ArrowDown');
    expect(document.activeElement).toBe(items()[1]);
    await key(items()[1], 'Enter'); // expand schema
    const labels = items().map((i) => i.querySelector('.label')?.textContent?.trim());
    expect(labels).toEqual(['dev', 'app', 'Tables', 'orders', 'Views', 'v_orders', 'mysql']);
    expect(items()[3].getAttribute('aria-level')).toBe('4');

    await key(items()[3], 'ArrowRight'); // columns
    expect(items()[4].textContent).toContain('id');
    expect(items()[4].textContent).toContain('int · PK, not null');
    await key(items()[4], 'ArrowLeft');
    expect(document.activeElement).toBe(items()[3]);
  });

  it('opens a table or view on Enter or double-click; Space still expands (B29)', async () => {
    const { fixture, items, key } = await render(ipc);
    const opened: TableRef[] = [];
    fixture.componentInstance.openTable.subscribe((ref) => opened.push(ref));
    await key(items()[0], 'Enter');
    await key(items()[1], 'Enter'); // schema: expands, opens nothing
    expect(opened).toEqual([]);
    await key(items()[3], 'Enter'); // orders
    expect(opened).toEqual([{ profileId: 'p1', schema: 'app', table: 'orders' }]);
    expect(items()[3].getAttribute('aria-expanded')).toBe('false');
    await key(items()[3], ' ');
    expect(items()[3].getAttribute('aria-expanded')).toBe('true');
    items()[6].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); // v_orders
    items()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); // a profile: nothing
    expect(opened[1]).toEqual({ profileId: 'p1', schema: 'app', table: 'v_orders', kind: 'view' });
    expect(opened.length).toBe(2);
  });

  it('connects a disconnected profile on double-click, never disconnects (D048)', async () => {
    const { fixture, items, settle } = await render(ipc);
    items()[0].click();
    await settle();
    expect(items().length).toBe(1); // a single click only selects (D046)
    items()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle();
    expect(items().length).toBe(3);
    items()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle();
    expect(fixture.nativeElement.querySelector('button.link.on')).not.toBeNull();
  });

  it('expands and collapses a schema or group on double-click, like its chevron', async () => {
    const { items, key, settle } = await render(ipc);
    await key(items()[0], 'Enter'); // connect
    const labels = () => items().map((i) => i.querySelector('.label')?.textContent?.trim());
    const dbl = async (i: number) => {
      items()[i].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await settle();
    };
    await dbl(1); // app
    expect(labels()).toEqual(['dev', 'app', 'Tables', 'orders', 'Views', 'v_orders', 'mysql']);
    await dbl(2); // Tables group
    expect(labels()).toEqual(['dev', 'app', 'Tables', 'Views', 'v_orders', 'mysql']);
    await dbl(1);
    expect(labels()).toEqual(['dev', 'app', 'mysql']);
    // The chevron's own double-click is two chevron clicks, not a third toggle.
    const chevron = items()[1].querySelector<HTMLButtonElement>('.twisty')!;
    chevron.click();
    chevron.click();
    chevron.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle();
    expect(labels()).toEqual(['dev', 'app', 'mysql']);
  });

  it('finds table and view names, keeping their connection and schema visible', async () => {
    const { fixture, items, key, settle } = await render(ipc);
    await key(items()[0], 'Enter');
    fixture.componentRef.setInput('filter', 'orders');
    await settle();
    expect(items().map((item) => item.querySelector('.label')?.textContent?.trim())).toEqual([
      'dev',
      'app',
      'Tables',
      'orders',
      'Views',
      'v_orders',
      'mysql',
      'Tables',
      'orders',
      'Views',
      'v_orders',
    ]);

    fixture.componentRef.setInput('filter', 'v_orders');
    await settle();
    expect(items().map((item) => item.querySelector('.label')?.textContent?.trim())).toEqual([
      'dev',
      'app',
      'Views',
      'v_orders',
      'mysql',
      'Views',
      'v_orders',
    ]);

    fixture.componentRef.setInput('filter', 'app');
    await settle();
    expect(items().map((item) => item.querySelector('.label')?.textContent?.trim())).toEqual([
      'dev',
      'app',
      'Tables',
      'orders',
      'Views',
      'v_orders',
      'mysql',
    ]);
  });

  it('connects only from the plug button or Enter, and marks a live connection (D046)', async () => {
    const open = vi.fn(async () => facts);
    const close = vi.fn(async () => true);
    const { el, items, key, settle } = await render({ ...ipc, open, close });
    const plug = () => el.querySelector<HTMLButtonElement>('.link')!;
    const dot = () => el.querySelector('.live-dot');
    items()[0].click();
    await key(items()[0], 'ArrowRight');
    await key(items()[0], ' ');
    expect(open).not.toHaveBeenCalled();
    expect(plug().getAttribute('aria-label')).toBe('Connect dev');
    expect(dot()).toBeNull();

    plug().click();
    await settle();
    await settle();
    expect(open).toHaveBeenCalledWith('p1', null);
    expect(plug().getAttribute('aria-label')).toBe('Disconnect dev');
    expect(dot()).not.toBeNull();
    expect(items()[0].textContent).toContain(', connected');
    // A row click selects without changing its expansion; its chevron changes expansion.
    items()[0].click();
    await settle();
    expect(items()[0].getAttribute('aria-expanded')).toBe('true');
    items()[0].querySelector<HTMLButtonElement>('.twisty')!.click();
    await settle();
    expect(items()[0].getAttribute('aria-expanded')).toBe('false');
    expect(open).toHaveBeenCalledTimes(1);

    plug().click();
    await settle();
    expect(close).toHaveBeenCalledWith('p1');
    expect(dot()).toBeNull();
    expect(plug().getAttribute('aria-label')).toBe('Connect dev');
  });

  it('quotes the preview statement’s names', () => {
    expect(previewSql({ schema: 'app', table: 'orders' })).toBe(
      'SELECT * FROM `app`.`orders` LIMIT 1000',
    );
    expect(previewSql({ schema: 'we`ird', table: 'a b' })).toBe(
      'SELECT * FROM `we``ird`.`a b` LIMIT 1000',
    );
  });

  it('shows connection failures as a row and asks for a password on authentication errors', async () => {
    const auth: AppError = {
      category: 'authentication',
      summary: 's',
      phase: 'authenticate',
      retrySafety: 'safe',
    };
    const open = vi
      .fn()
      .mockImplementationOnce(() => Promise.reject(auth))
      .mockImplementationOnce(async () => facts);
    const dialogOpen = vi.fn(() => ({ closed: of('typed-pw') }));
    const { items, key, settle } = await render(
      { ...ipc, open },
      { open: dialogOpen as unknown as AppDialog['open'] },
    );
    await key(items()[0], 'Enter');
    await settle();
    expect(dialogOpen).toHaveBeenCalled();
    expect(open).toHaveBeenLastCalledWith('p1', 'typed-pw');
    expect(items()[1].querySelector('.label')?.textContent?.trim()).toBe('app');
  });

  it('marks failures that are not about the password without prompting', async () => {
    const refused: AppError = {
      category: 'connection',
      reason: 'refused',
      summary: 's',
      phase: 'connect',
      retrySafety: 'safe',
    };
    const dialogOpen = vi.fn();
    const { items, key } = await render(
      { ...ipc, open: () => Promise.reject(refused) },
      { open: dialogOpen },
    );
    await key(items()[0], 'Enter');
    expect(dialogOpen).not.toHaveBeenCalled();
    expect(items()[1].classList).toContain('error');
    expect(items()[1].textContent).toContain('Connection refused');
  });
});
