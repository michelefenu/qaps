import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Button, Input } from '../../shared/ui/button';
import { DialogFrame } from '../../shared/ui/dialog';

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
