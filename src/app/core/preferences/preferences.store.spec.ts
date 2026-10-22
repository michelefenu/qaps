import { TestBed } from '@angular/core/testing';
import { SettingsIpc } from '../ipc/settings.ipc';
import { PreferencesStore } from './preferences.store';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));

describe('PreferencesStore', () => {
  beforeEach(() => localStorage.clear());

  function create(ipc: Partial<SettingsIpc>) {
    TestBed.configureTestingModule({ providers: [{ provide: SettingsIpc, useValue: ipc }] });
    return TestBed.inject(PreferencesStore);
  }

  it('starts from the cache, then lets stored settings win', async () => {
    localStorage.setItem('threshold.prefs', JSON.stringify({ 'ui.theme': 'light', other: 1 }));
    const store = create({ getAll: async () => ({ 'ui.theme': 'dark' }) });
    expect(store.get('ui.theme')).toBe('light');
    await store.load();
    expect(store.get('ui.theme')).toBe('dark');
    expect(store.get('other')).toBe(1);
    expect(JSON.parse(localStorage.getItem('threshold.prefs')!)['ui.theme']).toBe('dark');
  });

  it('writes through to the settings table', async () => {
    const set = vi.fn(async () => undefined);
    const store = create({ getAll: async () => ({}), set });
    store.set('ui.layout', { sidebarWidth: 300 });
    expect(set).toHaveBeenCalledWith('ui.layout', { sidebarWidth: 300 });
    expect(store.get('ui.layout')).toEqual({ sidebarWidth: 300 });
  });

  it('keeps working in memory when storage fails, and reports it', async () => {
    const failure = { category: 'storage', summary: 's', phase: 'persist', retrySafety: 'safe' };
    const store = create({
      getAll: () => Promise.reject(failure),
      set: () => Promise.reject(failure),
    });
    await store.load();
    expect(store.lastError()).toEqual(failure);
    store.set('ui.theme', 'dark');
    expect(store.get('ui.theme')).toBe('dark');
  });
});
