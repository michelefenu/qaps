import { TestBed } from '@angular/core/testing';
import { AppError } from '../../core/errors/app-error';
import { ExplorerIpc } from '../../core/ipc/explorer.ipc';
import { ConnectionsStore } from './connections.store';
import { ExplorerStore, schemaKey, tableKey } from './explorer.store';

const facts = {
  serverVersion: '8.4.11',
  currentUser: 'u@%',
  connectionId: 7,
  tlsMode: 'required' as const,
  tlsCipher: 'X',
};

function setup(ipc: Partial<ExplorerIpc>) {
  TestBed.configureTestingModule({
    providers: [
      { provide: ExplorerIpc, useValue: ipc },
      { provide: ConnectionsStore, useValue: { profiles: () => [] } },
    ],
  });
  return TestBed.inject(ExplorerStore);
}

describe('ExplorerStore', () => {
  it('connects, loads schemas, then tables and columns lazily', async () => {
    const tables = vi.fn(async () => ({
      items: [{ name: 't', kind: 'table' as const, engine: 'InnoDB', comment: '' }],
      truncated: false,
    }));
    const columns = vi.fn(async () => ({ items: [], truncated: false }));
    const store = setup({
      open: async () => facts,
      schemas: async () => ({ items: [{ name: 'app', system: false }], truncated: false }),
      tables,
      columns,
    });
    expect(await store.connect('p1')).toBeNull();
    expect(store.connectionState()['p1']).toEqual({ status: 'connected', facts });
    expect(store.schemas()['p1']).toMatchObject({ status: 'loaded', items: [{ name: 'app' }] });
    expect(store.isExpanded('p1')).toBe(true);
    expect(store.activeProfileId()).toBe('p1');
    expect(tables).not.toHaveBeenCalled();

    await store.toggleSchema('p1', 'app');
    expect(tables).toHaveBeenCalledWith('p1', 'app');
    await store.toggleSchema('p1', 'app');
    await store.toggleSchema('p1', 'app');
    expect(tables).toHaveBeenCalledTimes(1);
    await store.toggleTable('p1', 'app', 't');
    expect(columns).toHaveBeenCalledWith('p1', 'app', 't');

    await store.refreshConnection('p1');
    expect(tables).toHaveBeenCalledTimes(2);
    expect(columns).toHaveBeenCalledTimes(2);
  });

  it('keeps a failed connect as an error state and returns it', async () => {
    const auth: AppError = {
      category: 'authentication',
      summary: 's',
      phase: 'authenticate',
      retrySafety: 'safe',
    };
    const store = setup({ open: () => Promise.reject(auth) });
    expect(await store.connect('p1')).toEqual(auth);
    expect(store.connectionState()['p1']).toEqual({ status: 'error', error: auth });
  });

  it('lists cached tables of loaded non-system schemas without I/O (D049)', async () => {
    const tables = vi.fn(async () => ({
      items: [{ name: 't', kind: 'view' as const, engine: null, comment: '' }],
      truncated: false,
    }));
    const store = setup({
      open: async () => facts,
      schemas: async () => ({
        items: [
          { name: 'app', system: false },
          { name: 'later', system: false },
          { name: 'mysql', system: true },
        ],
        truncated: false,
      }),
      tables,
    });
    await store.connect('p1');
    expect(store.cachedTables('p1')).toEqual([]);
    await store.toggleSchema('p1', 'app');
    await store.toggleSchema('p1', 'mysql');
    const calls = tables.mock.calls.length;
    expect(store.cachedTables('p1')).toEqual([
      { name: 't', kind: 'view', engine: null, comment: '', schema: 'app' },
    ]);
    expect(tables.mock.calls.length).toBe(calls);
  });

  it('reads table details once, and forgets cached names after a DDL (D050)', async () => {
    const tableDetails = vi.fn(async () => ({ foreignKeys: [] }) as never);
    const tables = vi.fn(async () => ({ items: [], truncated: false }));
    const columns = vi.fn(async () => ({ items: [], truncated: false }));
    const store = setup({
      open: async () => facts,
      schemas: async () => ({
        items: [
          { name: 'app', system: false },
          { name: 'other', system: false },
        ],
        truncated: false,
      }),
      tables,
      columns,
      tableDetails,
    });
    await store.connect('p1');
    await store.tableDetails('p1', 'app', 't');
    await store.tableDetails('p1', 'app', 't');
    expect(tableDetails).toHaveBeenCalledTimes(1);

    await store.toggleSchema('p1', 'app'); // open in the tree
    await store.tableNames('p1', 'other'); // cached for completion only
    await store.columnNames('p1', 'other', 't');
    tables.mockClear();
    await store.invalidate('p1');
    // The open schema reloads now; the rest waits until completion asks again.
    expect(tables.mock.calls).toEqual([['p1', 'app']]);
    expect(store.tables()[schemaKey('p1', 'other')]).toBeUndefined();
    expect(store.columns()[tableKey('p1', 'other', 't')]).toBeUndefined();
    await store.tableDetails('p1', 'app', 't');
    expect(tableDetails).toHaveBeenCalledTimes(2);
  });

  it('forgets everything about a profile on disconnect', async () => {
    const close = vi.fn(async () => true);
    const store = setup({
      open: async () => facts,
      schemas: async () => ({ items: [{ name: 'app', system: false }], truncated: false }),
      tables: async () => ({ items: [], truncated: false }),
      close,
    });
    await store.connect('p1');
    await store.toggleSchema('p1', 'app');
    expect(store.isExpanded('p1')).toBe(true);
    close.mockReturnValueOnce(new Promise<boolean>(() => undefined)); // never finishes
    void store.disconnect('p1');
    expect(close).toHaveBeenCalledWith('p1');
    expect(store.isExpanded('p1')).toBe(false);
    expect(store.connectionState()['p1']).toBeUndefined();
    expect(store.schemas()['p1']).toBeUndefined();
    expect(store.tables()[schemaKey('p1', 'app')]).toBeUndefined();
    expect(store.isExpanded(tableKey('p1', 'app', 't'))).toBe(false);
    expect(store.activeProfileId()).toBeNull();
  });
});
