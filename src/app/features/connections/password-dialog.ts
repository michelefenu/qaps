import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Profile } from '../../core/ipc/profiles.ipc';
import { Button, Input } from '../../shared/ui/button';
import { AppDialog, DialogFrame } from '../../shared/ui/dialog';

export interface PasswordDialogData {
  profileName: string;
  username: string;
  host: string;
  /** Where the password will be kept after a successful connect. */
  storageLabel: string;
}

/** Asks for a password when none is saved or the saved one was rejected. */
@Component({
  selector: 'app-password-dialog',
  imports: [FormsModule, Button, Input, DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Password required">
    <form (ngSubmit)="submit()" class="form">
      <p class="lead">
        Enter the password for <strong>{{ data.username }}</strong> on {{ data.host }} ({{
          data.profileName
        }}).
      </p>
      <label class="field">
        <span>Password</span>
        <input
          appInput
          type="password"
          name="password"
          autocomplete="current-password"
          [ngModel]="password()"
          (ngModelChange)="password.set($event)"
        />
      </label>
      <p class="note">If the connection works, the password is {{ data.storageLabel }}.</p>
      <button type="submit" hidden aria-hidden="true" tabindex="-1"></button>
    </form>
    <div dialog-actions>
      <button appButton (click)="ref.close()">Cancel</button>
      <button appButton variant="primary" (click)="submit()">Connect</button>
    </div>
  </app-dialog-frame>`,
  styles: `
    .form {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      width: min(380px, calc(100vw - 64px));
    }
    .lead,
    .note {
      margin: 0;
    }
    .note {
      color: var(--text-muted);
      font-size: var(--font-size-xs);
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      font-size: var(--font-size-sm);
    }
  `,
})
export class PasswordDialog {
  protected readonly data = inject<PasswordDialogData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<string>>(DialogRef);
  protected readonly password = signal('');

  protected submit(): void {
    this.ref.close(this.password());
  }
}

const STORAGE_LABELS = {
  keyring: 'saved in the system keychain',
  session: 'kept for this session only',
  none: 'not stored',
} as const;

/** Prompts for `profile`'s password; resolves to `undefined` when cancelled or empty. */
export async function askPassword(
  dialog: AppDialog,
  profile: Profile,
): Promise<string | undefined> {
  const ref = dialog.open<PasswordDialog, PasswordDialogData, string>(PasswordDialog, {
    label: 'Password required',
    data: {
      profileName: profile.name,
      username: profile.username,
      host: profile.host,
      storageLabel: STORAGE_LABELS[profile.passwordStorage],
    },
  });
  return (await firstValueFrom(ref.closed)) || undefined;
}
