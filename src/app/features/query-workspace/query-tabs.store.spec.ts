import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppError } from '../../core/errors/app-error';
import { Draft, DraftsIpc } from '../../core/ipc/drafts.ipc';
import { ExplorerIpc, SessionInfo } from '../../core/ipc/explorer.ipc';
import { Profile } from '../../core/ipc/profiles.ipc';
import { ConnectionsStore } from '../connections/connections.store';
import { ExplorerStore } from '../connections/explorer.store';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
import { QueryTabsStore } from './query-tabs.store';

const info = (sessionId: string, profileId = 'p1'): SessionInfo => ({
  sessionId,
  profileId,
  serverVersion: '8.4.11',
  currentUser: 'u@%',
  connectionId: 7,
  tlsMode: 'required',
  tlsCipher: 'X',
});

const draft = (tabId: string, sql: string, profileId: string | null = 'p1'): Draft => ({
  tabId,
  title: 'query-3.sql',
  profileId,
  sql,
  position: 0,
  updatedAtMs: 1,
});

function setup(drafts: Partial<DraftsIpc> = {}, sessions: Partial<ExplorerIpc> = {}) {
  const profiles = signal([{ id: 'p1' }, { id: 'p2' }] as Profile[]);
  const loaded = signal(true);
  const activeProfileId = signal<string | null>('p1');
  TestBed.configureTestingModule({
    providers: [
      { provide: DraftsIpc, useValue: { list: async () => [], ...drafts } },
      { provide: ExplorerIpc, useValue: { sessionClose: vi.fn(async () => true), ...sessions } },
      { provide: ConnectionsStore, useValue: { profiles, loaded } },
      { provide: ExplorerStore, useValue: { activeProfileId } },
    ],
  });
  return { store: TestBed.inject(QueryTabsStore), profiles, activeProfileId };
}

describe('QueryTabsStore', () => {
  it('opens one clean table tab per table, on Data', () => {
    const { store } = setup();
    const { tab, created } = store.openTable('p2', 'app', 'orders');
    expect(created).toBe(true);
    expect(tab).toMatchObject({
      profileId: 'p2',
      schema: 'app',
      table: { schema: 'app', table: 'orders', view: false, mode: 'data' },
    });
    expect(store.selectedId()).toBe(tab.id);
    expect(store.isDirty(tab)).toBe(false);
    store.add(null);
    const again = store.openTable('p2', 'app', 'orders');
    expect(again).toEqual({ tab, created: false });
    expect(store.selectedId()).toBe(tab.id);
    store.setTableMode(tab.id, 'structure');
    expect(store.current()?.table?.mode).toBe('structure');
  });

  it('restores saved drafts as clean tabs, or opens one empty tab', async () => {
    const { store } = setup({ list: async () => [draft('a', 'SELECT 1')] });
    await store.restore();
    const [tab] = store.tabs();
    expect(tab).toMatchObject({ id: 'a', text: 'SELECT 1', profileId: 'p1' });
    expect(store.isDirty(tab)).toBe(false);
    expect(store.selectedId()).toBe('a');
    // Numbering continues after restored titles.
    expect(store.add().title).toBe('query-4.sql');

    TestBed.resetTestingModule();
    const empty = setup().store;
    await empty.restore();
    expect(empty.tabs().map((t) => [t.title, t.profileId])).toEqual([['query-1.sql', 'p1']]);
  });

  it("opens new tabs on the active profile, else the current tab's, else the only one", () => {
    const { store, profiles, activeProfileId } = setup();
    activeProfileId.set(null);
    expect(store.add().profileId).toBeNull();
    store.bind(store.current()!.id, 'p2');
    expect(store.add().profileId).toBe('p2');
    activeProfileId.set('p1');
    expect(store.add().profileId).toBe('p1');
    activeProfileId.set(null);
    store.bind(store.current()!.id, null);
    profiles.set([{ id: 'p3' }] as Profile[]);
    expect(store.add().profileId).toBe('p3');
  });

  it('keeps unsaved text per tab and saves text and binding on request', async () => {
    const save = vi.fn(async (d: Omit<Draft, 'updatedAtMs'>) => ({ ...d, updatedAtMs: 2 }));
    const { store } = setup({ save });
    const a = store.add();
    const b = store.add(null);
    store.setText(a.id, 'SELECT 1');
    store.setText(b.id, 'SELECT 2');
    const tab = (id: string) => store.tabs().find((t) => t.id === id)!;
    expect(store.isDirty(tab(a.id))).toBe(true);
    expect(store.isDirty(store.add())).toBe(false);

    expect(await store.save(b.id)).toBeNull();
    expect(save).toHaveBeenCalledWith({
      tabId: b.id,
      title: 'query-2.sql',
      profileId: null,
      sql: 'SELECT 2',
      position: 1,
      schema: null,
    });
    expect(store.isDirty(tab(b.id))).toBe(false);
    expect(tab(a.id).text).toBe('SELECT 1');
    store.bind(b.id, 'p2');
    expect(store.isDirty(tab(b.id))).toBe(true);
  });

  it('reports a failed save and stays dirty', async () => {
    const error = { category: 'storage', summary: 'disk', phase: 'persist' } as AppError;
    const { store } = setup({ save: async () => Promise.reject(error) });
    const tab = store.add();
    store.setText(tab.id, 'x');
    expect(await store.save(tab.id)).toBe(error);
    expect(store.storageError()).toBe(error);
    expect(store.isDirty(store.tabs()[0])).toBe(true);
  });

  it('opens one session per tab, reuses it, and closes it on rebind and close', async () => {
    const sessionOpen = vi.fn(async (profileId: string) => info(`s-${profileId}`, profileId));
    const sessionClose = vi.fn(async () => true);
    const del = vi.fn(async () => true);
    const { store } = setup({ delete: del }, { sessionOpen, sessionClose });
    const tab = store.add();
    const [first, second] = await Promise.all([
      store.ensureSession(tab.id),
      store.ensureSession(tab.id),
    ]);
    expect(first).toEqual(info('s-p1'));
    expect(second).toBe(first);
    expect(await store.ensureSession(tab.id)).toEqual(info('s-p1'));
    expect(sessionOpen).toHaveBeenCalledTimes(1);

    store.bind(tab.id, 'p2');
    expect(sessionClose).toHaveBeenCalledWith('s-p1');
    expect(store.tabs()[0].session).toEqual({ status: 'none' });
    await store.ensureSession(tab.id);
    await store.close(tab.id);
    expect(sessionClose).toHaveBeenCalledWith('s-p2');
    expect(del).not.toHaveBeenCalled(); // never saved
    expect(store.tabs()).toEqual([]);
    expect(store.selectedId()).toBeNull();
  });

  it('closes a session that finishes opening after its tab moved on', async () => {
    let resolve!: (s: SessionInfo) => void;
    const sessionOpen = vi.fn(() => new Promise<SessionInfo>((r) => (resolve = r)));
    const sessionClose = vi.fn(async () => true);
    const { store } = setup({}, { sessionOpen, sessionClose });
    const tab = store.add();
    const pending = store.ensureSession(tab.id);
    expect(store.tabs()[0].session).toEqual({ status: 'opening' });
    store.bind(tab.id, 'p2');
    resolve(info('orphan'));
    expect(await pending).toMatchObject({ category: 'validation' });
    expect(sessionClose).toHaveBeenCalledWith('orphan');
    expect(store.tabs()[0].session).toEqual({ status: 'none' });
  });

  it('keeps a failed open as the tab state and refuses unbound tabs', async () => {
    const error = { category: 'authentication', summary: 'denied' } as AppError;
    const { store } = setup({}, { sessionOpen: () => Promise.reject(error) });
    const tab = store.add();
    expect(await store.ensureSession(tab.id)).toBe(error);
    expect(store.tabs()[0].session).toEqual({ status: 'error', error });
    const loose = store.add(null);
    expect(await store.ensureSession(loose.id)).toMatchObject({ reason: 'session' });
  });

  it('keeps a discarded session until an explicit reconnect, which runs nothing', async () => {
    let n = 0;
    const sessionOpen = vi.fn(async () => info(`s${++n}`));
    const sessionClose = vi.fn(async () => true);
    const { store } = setup({}, { sessionOpen, sessionClose });
    const tab = store.add();
    store.setText(tab.id, 'UPDATE t SET a = 1');
    await store.ensureSession(tab.id);
    const lost = { category: 'outcome_unknown', summary: 'lost' } as AppError;
    store.discardSession(tab.id, lost);
    expect(sessionClose).toHaveBeenCalledWith('s1');
    expect(store.tabs()[0].session).toEqual({ status: 'discarded', error: lost });
    // Run's path never replaces it on its own.
    expect(await store.ensureSession(tab.id)).toBe(lost);
    expect(sessionOpen).toHaveBeenCalledTimes(1);

    expect(await store.reconnect(tab.id)).toEqual(info('s2'));
    expect(sessionOpen).toHaveBeenCalledTimes(2);
    expect(store.tabs()[0]).toMatchObject({
      text: 'UPDATE t SET a = 1',
      session: { status: 'open' },
    });
  });

  it('restores tabs with unsaved text after a renderer reload', async () => {
    const first = setup({ list: async () => [draft('a', 'SELECT 1')] }).store;
    await first.restore();
    first.setText('a', 'SELECT 1 -- edited');
    const b = first.add();
    first.setText(b.id, 'UPDATE t SET x = 1');
    await new Promise((r) => setTimeout(r, 350));

    // The page reloads: a fresh store, same sessionStorage; drafts are not read.
    TestBed.resetTestingModule();
    const list = vi.fn(async () => [draft('a', 'SELECT 1')]);
    const again = setup({ list }).store;
    await again.restore();
    expect(list).not.toHaveBeenCalled();
    expect(again.tabs().map((t) => [t.id, t.text])).toEqual([
      ['a', 'SELECT 1 -- edited'],
      [b.id, 'UPDATE t SET x = 1'],
    ]);
    expect(again.selectedId()).toBe(b.id);
    expect(again.isDirty(again.tabs()[0])).toBe(true);
    expect(again.recovered()).toBe(true);
    expect(again.tabs()[0].session).toEqual({ status: 'none' });
  });

  it('remembers a schema for the next session, or switches the open one', async () => {
    const sessionOpen = vi.fn(async (_p: string, _pw: string | null, schema: string | null) => ({
      ...info('s1'),
      schema,
    }));
    const sessionUseSchema = vi.fn(async (_s: string, _p: string, schema: string) =>
      schema === 'nope' ? Promise.reject({ category: 'sql', summary: 'Unknown database' }) : schema,
    );
    const { store } = setup({}, { sessionOpen, sessionUseSchema });
    const tab = store.add();
    expect(await store.setSchema(tab.id, 'app_db')).toBeNull();
    expect(sessionUseSchema).not.toHaveBeenCalled();
    await store.ensureSession(tab.id);
    expect(sessionOpen).toHaveBeenCalledWith('p1', null, 'app_db');
    expect(store.tabs()[0].schema).toBe('app_db');

    expect(await store.setSchema(tab.id, 'reports')).toBeNull();
    expect(sessionUseSchema).toHaveBeenCalledWith('s1', 'p1', 'reports');
    expect(store.tabs()[0].schema).toBe('reports');
    expect(await store.setSchema(tab.id, 'nope')).toMatchObject({ category: 'sql' });
    expect(store.tabs()[0].schema).toBe('reports');

    store.noteSchema(tab.id, 'typed_use');
    expect(store.tabs()[0].schema).toBe('typed_use');
    store.bind(tab.id, 'p2');
    expect(store.tabs()[0].schema).toBeNull();
  });

  it('unbinds tabs whose profile was deleted and deletes saved drafts on close', async () => {
    const del = vi.fn(async () => true);
    const { store, profiles } = setup({ list: async () => [draft('a', 'x', 'p2')], delete: del });
    await store.restore();
    profiles.set([{ id: 'p1' }] as Profile[]);
    TestBed.tick();
    expect(store.tabs()[0].profileId).toBeNull();
    await store.close('a');
    expect(del).toHaveBeenCalledWith('a');
  });
});
