import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AppError } from '../../core/errors/app-error';
import { describeError, ErrorMessage } from '../../core/errors/error-messages';
import {
  DEFAULT_PROFILE,
  Environment,
  PasswordStorage,
  Profile,
  ProfileInput,
  ProfilesIpc,
  TestConnectionResult,
  TlsMode,
  toProfileInput,
} from '../../core/ipc/profiles.ipc';
import { Button, Input, Select } from '../../shared/ui/button';
import { DialogFrame } from '../../shared/ui/dialog';
import { ConnectionsStore } from './connections.store';

export interface ProfileDialogData {
  /** Absent = new profile. */
  profile?: Profile;
}

interface TlsOption {
  mode: TlsMode;
  label: string;
  note: string;
  /** Weaker than the default: show the note as a warning (TECHNICAL_ARCHITECTURE §8). */
  warn: boolean;
}

const TLS_OPTIONS: TlsOption[] = [
  {
    mode: 'verify_identity',
    label: 'Verify identity (recommended)',
    note: 'Encrypted; checks the certificate and the host name.',
    warn: false,
  },
  {
    mode: 'verify_ca',
    label: 'Verify CA',
    note: 'Encrypted; checks the certificate but not the host name.',
    warn: true,
  },
  {
    mode: 'required',
    label: 'Required (no verification)',
    note: 'Encrypted, but the server is not verified: anyone on the network path could impersonate it.',
    warn: true,
  },
  {
    mode: 'disabled',
    label: 'Disabled',
    note: 'Not encrypted: the password and all data travel in clear text.',
    warn: true,
  },
];

const ENVIRONMENTS: { value: Environment; label: string }[] = [
  { value: 'local', label: 'Local' },
  { value: 'development', label: 'Development' },
  { value: 'staging', label: 'Staging' },
  { value: 'production', label: 'Production' },
];

const STORAGE: { value: PasswordStorage; label: string }[] = [
  { value: 'keyring', label: 'Save in the system keychain' },
  { value: 'session', label: 'Keep for this session only' },
  { value: 'none', label: 'No password' },
];

type TestState =
  | { kind: 'idle' }
  | { kind: 'testing'; startedAt: number }
  | { kind: 'ok'; result: TestConnectionResult }
  | { kind: 'failed'; error: AppError; message: ErrorMessage };

/**
 * Create/edit a connection profile and test it (B10). A failed test or save keeps
 * every value in the form. The password is sent only when typed.
 */
@Component({
  selector: 'app-profile-dialog',
  imports: [FormsModule, Button, Input, Select, DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-dialog.html',
  styleUrl: './profile-dialog.scss',
})
export class ProfileDialog {
  private readonly ipc = inject(ProfilesIpc);
  private readonly store = inject(ConnectionsStore);
  protected readonly ref = inject<DialogRef<Profile>>(DialogRef);
  private readonly data = inject<ProfileDialogData>(DIALOG_DATA, { optional: true }) ?? {};

  protected readonly existing = this.data.profile ?? null;
  protected readonly tlsOptions = TLS_OPTIONS;
  protected readonly environments = ENVIRONMENTS;
  protected readonly storageOptions = STORAGE;

  protected readonly form = signal<ProfileInput>(
    this.existing ? toProfileInput(this.existing) : { ...DEFAULT_PROFILE },
  );
  protected readonly password = signal('');
  protected readonly noQueryLimit = signal(this.form().queryTimeoutMs === null);
  private protectedTouched = this.existing !== null;

  protected readonly test = signal<TestState>({ kind: 'idle' });
  protected readonly elapsed = signal(0);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<{ error: AppError; message: ErrorMessage } | null>(null);
  protected readonly fieldErrors = signal<Record<string, string>>({});

  protected readonly tls = computed(() => TLS_OPTIONS.find((o) => o.mode === this.form().tlsMode)!);
  protected readonly keyringUnavailable = computed(
    () => this.saveError()?.error.reason === 'keyring_unavailable',
  );

  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
  }

  protected patch(change: Partial<ProfileInput>): void {
    this.form.update((f) => ({ ...f, ...change }));
    if (change.environment && !this.protectedTouched) {
      this.form.update((f) => ({ ...f, protected: change.environment === 'production' }));
    }
  }

  protected setProtected(value: boolean): void {
    this.protectedTouched = true;
    this.patch({ protected: value });
  }

  protected seconds(ms: number | null): number | null {
    return ms === null ? null : ms / 1000;
  }

  protected setConnectSeconds(value: number | null): void {
    this.patch({ connectTimeoutMs: Math.round((value ?? 0) * 1000) });
  }

  protected setQuerySeconds(value: number | null): void {
    this.patch({ queryTimeoutMs: Math.round((value ?? 0) * 1000) });
  }

  protected setNoQueryLimit(value: boolean): void {
    this.noQueryLimit.set(value);
    this.patch({ queryTimeoutMs: value ? null : 60_000 });
  }

  protected async runTest(): Promise<void> {
    const startedAt = performance.now();
    this.test.set({ kind: 'testing', startedAt });
    this.elapsed.set(0);
    this.timer = setInterval(() => this.elapsed.set(performance.now() - startedAt), 100);
    try {
      const result = await this.ipc.test(
        this.input(),
        this.typedPassword(),
        this.existing?.id ?? null,
      );
      this.test.set({ kind: 'ok', result });
    } catch (err) {
      const error = err as AppError;
      this.applyFieldError(error);
      this.test.set({ kind: 'failed', error, message: this.describe(error) });
    } finally {
      this.stopTimer();
    }
  }

  protected async save(storageOverride?: PasswordStorage): Promise<void> {
    if (storageOverride) this.patch({ passwordStorage: storageOverride });
    this.saving.set(true);
    this.saveError.set(null);
    this.fieldErrors.set({});
    try {
      const input = this.input();
      const password = this.typedPassword();
      const saved = this.existing
        ? await this.ipc.update(this.existing.id, input, password)
        : await this.ipc.create(input, password);
      this.store.upsert(saved);
      this.ref.close(saved);
    } catch (err) {
      const error = err as AppError;
      if (!this.applyFieldError(error))
        this.saveError.set({ error, message: this.describe(error) });
    } finally {
      this.saving.set(false);
    }
  }

  protected describe(error: AppError): ErrorMessage {
    const f = this.form();
    return describeError(error, { host: f.host, port: f.port, timeoutMs: f.connectTimeoutMs });
  }

  protected tlsLabel(result: TestConnectionResult): string {
    if (!result.tlsCipher) return 'not encrypted';
    return result.tlsMode === 'verify_identity' || result.tlsMode === 'verify_ca'
      ? `TLS verified (${result.tlsCipher})`
      : `TLS, not verified (${result.tlsCipher})`;
  }

  private input(): ProfileInput {
    const f = this.form();
    return { ...f, defaultSchema: f.defaultSchema?.trim() || null };
  }

  /** `null` keeps the saved password; storage `none` never sends one. */
  private typedPassword(): string | null {
    if (this.form().passwordStorage === 'none') return null;
    return this.password() === '' ? null : this.password();
  }

  /** Validation errors go next to their field; returns whether it was one. */
  private applyFieldError(error: AppError): boolean {
    if (error.category !== 'validation' || !error.reason) return false;
    this.fieldErrors.set({ [error.reason]: error.summary });
    return true;
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
