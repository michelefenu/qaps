import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HistoryEntry, HistoryIpc, HistoryQuery } from '../../core/ipc/history.ipc';
import { Profile } from '../../core/ipc/profiles.ipc';
import { QueryIpc } from '../../core/ipc/query.ipc';
import { ConnectionsStore } from '../connections/connections.store';
import { ExplorerStore } from '../connections/explorer.store';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
import { QueryTabsStore } from '../query-workspace/query-tabs.store';
import { HistoryStore, PAGE_SIZE } from './history.store';
import { QueryHistory } from './query-history';

const entry = (id: number, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id,
  profileId: 'p1',
  profileName: 'db-local',
  environment: 'local',
  queryId: `q${id}`,
  startedAtMs: Date.now(),
  durationMs: 1250,
  outcome: 'succeeded',
  rows: 3,
  rowsDiscarded: 0,
  errorCategory: null,
  sql: `SELECT ${id}`,
  ...extra,
});

function setup(list: (q: HistoryQuery) => Promise<HistoryEntry[]>) {
  const ipc = {
    list: vi.fn(list),
    delete: vi.fn(async () => true),
    clear: vi.fn(async () => 2),
    policy: vi.fn(async () => ({
      enabled: true,
      retainSql: true,
      maxEntries: 1000,
      maxAgeDays: 90,
    })),
    setPolicy: vi.fn(async (p: unknown) => p),
    onChanged: vi.fn(async () => () => undefined),
  };
  const start = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: HistoryIpc, useValue: ipc },
      { provide: QueryIpc, useValue: { start } },
      {
        provide: ConnectionsStore,
        useValue: { profiles: signal([{ id: 'p1' }] as Profile[]), loaded: signal(true) },
      },
      { provide: ExplorerStore, useValue: { activeProfileId: signal(null) } },
    ],
  });
  return { ipc, start, store: TestBed.inject(HistoryStore) };
}

describe('HistoryStore', () => {
  it('drops a stale search response and pages with beforeId', async () => {
    let resolveSlow!: (e: HistoryEntry[]) => void;
    const t = setup(async (q) => {
      if (q.search === 'slow') return new Promise((r) => (resolveSlow = r));
      if (q.beforeId) return [entry(1)];
      return Array.from({ length: PAGE_SIZE }, (_, i) => entry(500 - i));
    });
    t.store.search.set('slow');
    const slow = t.store.refresh();
    t.store.search.set('');
    await t.store.refresh();
    resolveSlow([entry(999)]);
    await slow;
    expect(t.store.entries().length).toBe(PAGE_SIZE);
    expect(t.store.hasMore()).toBe(true);
    await t.store.loadMore();
    expect(t.ipc.list).toHaveBeenLastCalledWith({
      search: '',
      beforeId: 500 - PAGE_SIZE + 1,
      limit: PAGE_SIZE,
    });
    expect(t.store.entries().at(-1)?.id).toBe(1);
    expect(t.store.hasMore()).toBe(false);
  });

  it('follows backend changes once started', async () => {
    const t = setup(async () => [entry(1)]);
    t.store.start();
    t.store.start();
    expect(t.ipc.onChanged).toHaveBeenCalledTimes(1);
    await t.store.refresh();
    expect(t.store.entries().map((e) => e.id)).toEqual([1]);
  });
});

describe('QueryHistory panel', () => {
  async function render(entries: HistoryEntry[]) {
    const t = setup(async () => entries);
    const fixture = TestBed.createComponent(QueryHistory);
    fixture.detectChanges();
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = (label: RegExp, index = 0) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
        label.test((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()),
      )[index];
    return { ...t, fixture, el, button, tabs: TestBed.inject(QueryTabsStore) };
  }

  it('opens SQL in a new tab on the same connection and never runs it', async () => {
    const r = await render([entry(2, { sql: 'DELETE FROM t WHERE id = 1' })]);
    expect(r.el.querySelector('.sql')?.textContent).toBe('DELETE FROM t WHERE id = 1');
    r.button(/^Open in a new tab/).click();
    r.fixture.detectChanges();
    const tab = r.tabs.current()!;
    expect(tab).toMatchObject({ text: 'DELETE FROM t WHERE id = 1', profileId: 'p1' });
    expect(r.tabs.isDirty(tab)).toBe(true);
    expect(r.start).not.toHaveBeenCalled();
    expect(r.el.textContent).toContain('It has not been run.');
  });

  it('opens unbound when the profile is gone, and shows entries without SQL', async () => {
    const r = await render([
      entry(3, { profileId: null, profileName: 'old-prod', environment: 'production' }),
      entry(4, { sql: null, outcome: 'outcome_unknown' }),
    ]);
    expect(r.el.textContent).toContain('deleted');
    expect(r.el.textContent).toContain('SQL text not kept');
    expect(r.el.querySelector('.outcome.problem')?.textContent?.trim()).toBe('Outcome unknown');
    expect(r.el.querySelector('.outcome.problem app-icon')).not.toBeNull();
    expect(r.button(/^Open in a new tab/, 1).disabled).toBe(true);
    r.button(/^Open in a new tab/).click();
    const tab = r.tabs.current()!;
    expect(tab.profileId).toBeNull();
    expect(tab.messages.at(-1)?.detail).toContain('old-prod, which no longer exists');
  });

  it('deletes one entry, and clears all only after confirming', async () => {
    const r = await render([entry(5), entry(6)]);
    r.button(/^Delete history entry/).click();
    await new Promise((res) => setTimeout(res, 0));
    r.fixture.detectChanges();
    expect(r.ipc.delete).toHaveBeenCalledWith(5);
    expect(r.el.querySelectorAll('.entry').length).toBe(1);

    r.button(/^Clear history/).click();
    await new Promise((res) => setTimeout(res, 0));
    const dialog = document.querySelector('app-confirm-dialog')!;
    expect(dialog.textContent).toContain('Every history entry, with its SQL text');
    expect(r.ipc.clear).not.toHaveBeenCalled();
    Array.from(dialog.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Clear history')!
      .click();
    await new Promise((res) => setTimeout(res, 0));
    r.fixture.detectChanges();
    expect(r.ipc.clear).toHaveBeenCalledTimes(1);
    expect(r.el.textContent).toContain('History cleared.');
  });
});
