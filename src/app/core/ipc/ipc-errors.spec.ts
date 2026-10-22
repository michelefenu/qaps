import { TestBed } from '@angular/core/testing';
import { AppError, ErrorPhase } from '../errors/app-error';
import { DEFAULT_PROFILE } from './profiles.ipc';

// No module mock: another spec's `vi.mock('@tauri-apps/api/core')` can win for a shared
// chunk depending on file order (seen in CI). The real `invoke`/`Channel` call Tauri's
// bridge on `window`, so stub that instead.
// Specs share one global environment per worker, so the stub exists only while this
// file runs.
const invoke = vi.fn();
let nextCallback = 0;
interface Bridge {
  __TAURI_INTERNALS__?: unknown;
}
beforeAll(() => {
  (window as unknown as Bridge).__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args: unknown) => invoke(cmd, args),
    transformCallback: () => ++nextCallback,
    unregisterCallback: () => undefined,
  };
});
afterAll(() => delete (window as unknown as Bridge).__TAURI_INTERNALS__);
import { DraftsIpc } from './drafts.ipc';
import { ExplorerIpc } from './explorer.ipc';
import { ExportIpc } from './export.ipc';
import { HistoryIpc } from './history.ipc';
import { ProfilesIpc } from './profiles.ipc';
import { QueryIpc } from './query.ipc';
import { SettingsIpc } from './settings.ipc';

/** Every IPC method, the command it invokes and the phase its failures get (B19). */
const CASES: [string, () => Promise<unknown>, string, ErrorPhase][] = [
  ['drafts.list', () => get(DraftsIpc).list(), 'drafts_list', 'persist'],
  [
    'drafts.save',
    () => get(DraftsIpc).save({ tabId: 't', title: 'q', profileId: null, sql: 'x', position: 0 }),
    'draft_save',
    'persist',
  ],
  ['drafts.delete', () => get(DraftsIpc).delete('t'), 'draft_delete', 'persist'],
  ['explorer.open', () => get(ExplorerIpc).open('p'), 'explorer_open', 'connect'],
  ['explorer.schemas', () => get(ExplorerIpc).schemas('p'), 'explorer_schemas', 'receive'],
  ['explorer.tables', () => get(ExplorerIpc).tables('p', 's'), 'explorer_tables', 'receive'],
  [
    'explorer.columns',
    () => get(ExplorerIpc).columns('p', 's', 't'),
    'explorer_columns',
    'receive',
  ],
  ['session.open', () => get(ExplorerIpc).sessionOpen('p'), 'session_open', 'connect'],
  ['session.close', () => get(ExplorerIpc).sessionClose('s'), 'session_close', 'connect'],
  ['export.begin', () => get(ExportIpc).begin('r'), 'export_csv_begin', 'persist'],
  ['export.write', () => get(ExportIpc).write('e', 'x'), 'export_write', 'persist'],
  ['export.finish', () => get(ExportIpc).finish('e', true), 'export_finish', 'persist'],
  ['history.list', () => get(HistoryIpc).list(), 'history_list', 'persist'],
  ['history.delete', () => get(HistoryIpc).delete(1), 'history_delete', 'persist'],
  ['history.clear', () => get(HistoryIpc).clear(), 'history_clear', 'persist'],
  ['history.policy', () => get(HistoryIpc).policy(), 'history_policy_get', 'persist'],
  ['profiles.list', () => get(ProfilesIpc).list(), 'profiles_list', 'persist'],
  [
    'profiles.create',
    () => get(ProfilesIpc).create(DEFAULT_PROFILE, null),
    'profile_create',
    'persist',
  ],
  ['profiles.delete', () => get(ProfilesIpc).delete('p'), 'profile_delete', 'persist'],
  [
    'profiles.test',
    () => get(ProfilesIpc).test(DEFAULT_PROFILE, null, null),
    'profile_test',
    'connect',
  ],
  [
    'query.start',
    () => get(QueryIpc).start('s', 'p', 'SELECT 1', { onBatch: () => undefined }),
    'query_start',
    'execute',
  ],
  ['query.cancel', () => get(QueryIpc).cancel('q'), 'query_cancel', 'cancel'],
  ['query.rendererReset', () => get(QueryIpc).rendererReset(), 'renderer_reset', 'execute'],
  ['query.listRunning', () => get(QueryIpc).listRunning(), 'query_list_running', 'execute'],
  ['settings.getAll', () => get(SettingsIpc).getAll(), 'settings_get_all', 'persist'],
  ['settings.set', () => get(SettingsIpc).set('k', 1), 'settings_set', 'persist'],
];

function get<T>(token: new (...args: never[]) => T): T {
  return TestBed.inject(token);
}

const backendError: AppError = {
  category: 'permission',
  summary: 'This account is not allowed to do that',
  phase: 'execute',
  mysqlCode: 1142,
  retrySafety: 'safe',
};

describe('IPC error mapping', () => {
  beforeEach(() => invoke.mockReset());

  it.each(CASES)('%s passes backend AppErrors through unchanged', async (_n, call, command) => {
    invoke.mockRejectedValueOnce(backendError);
    await expect(call()).rejects.toBe(backendError);
    expect(invoke.mock.calls[0][0]).toBe(command);
  });

  it.each(CASES)(
    '%s turns anything else into an internal AppError for its phase',
    async (_n, call, _c, phase) => {
      invoke.mockRejectedValueOnce('command not found: SECRET_DETAIL');
      const err = (await call().catch((e: unknown) => e)) as AppError;
      expect(err).toMatchObject({ category: 'internal', phase });
      // The raw text is detail only, never the headline.
      expect(err.summary).not.toContain('SECRET_DETAIL');
      expect(err.driverMessage).toContain('SECRET_DETAIL');
    },
  );
});
