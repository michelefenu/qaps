import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { AppError } from '../../core/errors/app-error';
import { DEFAULT_PROFILE, Profile, ProfilesIpc } from '../../core/ipc/profiles.ipc';
import { ConnectionsStore } from './connections.store';
import { ProfileDialog, ProfileDialogData } from './profile-dialog';

const refused: AppError = {
  category: 'connection',
  reason: 'refused',
  summary: 's',
  phase: 'connect',
  retrySafety: 'safe',
};
const keyring: AppError = {
  category: 'storage',
  reason: 'keyring_unavailable',
  summary: 's',
  phase: 'persist',
  retrySafety: 'safe',
};

const saved: Profile = {
  ...DEFAULT_PROFILE,
  name: 'dev',
  username: 'app',
  id: 'p1',
  sortOrder: 0,
  createdAtMs: 1,
  updatedAtMs: 1,
};

describe('ProfileDialog', () => {
  function setup(ipc: Partial<ProfilesIpc>, data: ProfileDialogData = {}) {
    const close = vi.fn();
    const upsert = vi.fn();
    TestBed.configureTestingModule({
      imports: [ProfileDialog],
      providers: [
        { provide: ProfilesIpc, useValue: ipc },
        { provide: ConnectionsStore, useValue: { upsert } },
        { provide: DialogRef, useValue: { close } },
        { provide: DIALOG_DATA, useValue: data },
      ],
    });
    const fixture = TestBed.createComponent(ProfileDialog);
    fixture.detectChanges();
    return { c: fixture.componentInstance, fixture, close, upsert };
  }

  it('keeps every form value after a failed test and explains the failure', async () => {
    const test = vi.fn(() => Promise.reject(refused));
    const { c } = setup({ test });
    c['patch']({ name: 'dev', host: 'db.example', port: 3307, username: 'app' });
    c['password'].set('secret');
    await c['runTest']();
    expect(c['form']()).toMatchObject({
      name: 'dev',
      host: 'db.example',
      port: 3307,
      username: 'app',
    });
    expect(c['password']()).toBe('secret');
    const state = c['test']();
    expect(state.kind).toBe('failed');
    if (state.kind === 'failed') expect(state.message.title).toBe('Connection refused');
    expect(test).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'db.example' }),
      'secret',
      null,
    );
  });

  it('marks production profiles protected unless the user chose otherwise', () => {
    const { c } = setup({});
    c['patch']({ environment: 'production' });
    expect(c['form']().protected).toBe(true);
    c['setProtected'](false);
    c['patch']({ environment: 'staging' });
    c['patch']({ environment: 'production' });
    expect(c['form']().protected).toBe(false);
  });

  it('sends no password when the field is empty (keeps the saved one)', async () => {
    const update = vi.fn(async () => saved);
    const { c, close } = setup({ update }, { profile: saved });
    await c['save']();
    expect(update).toHaveBeenCalledWith('p1', expect.objectContaining({ name: 'dev' }), null);
    expect(close).toHaveBeenCalledWith(saved);
  });

  it('offers session-only storage when the keychain is unavailable', async () => {
    const create = vi
      .fn()
      .mockImplementationOnce(() => Promise.reject(keyring))
      .mockImplementationOnce(async () => saved);
    const { c, upsert } = setup({ create });
    c['patch']({ name: 'dev', username: 'app' });
    c['password'].set('pw');
    await c['save']();
    expect(c['keyringUnavailable']()).toBe(true);
    await c['save']('session');
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ passwordStorage: 'session' }),
      'pw',
    );
    expect(upsert).toHaveBeenCalledWith(saved);
  });

  it('shows validation errors next to their field', async () => {
    const invalid: AppError = {
      category: 'validation',
      reason: 'host',
      summary: 'Host must be a host name',
      phase: 'persist',
      retrySafety: 'safe',
    };
    const { c } = setup({ create: () => Promise.reject(invalid) });
    await c['save']();
    expect(c['fieldErrors']()).toEqual({ host: 'Host must be a host name' });
    expect(c['saveError']()).toBeNull();
  });
});
