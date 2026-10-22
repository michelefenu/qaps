import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Button } from './button';
import { DialogFrame } from './dialog';

export interface ConfirmData {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
}

/** Yes/no confirmation; closes with `true` only on the confirm button. */
@Component({
  selector: 'app-confirm-dialog',
  imports: [Button, DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame [title]="data.title">
    <p class="message">{{ data.message }}</p>
    <div dialog-actions>
      <button appButton (click)="ref.close(false)">Cancel</button>
      <button appButton [variant]="data.danger ? 'danger' : 'primary'" (click)="ref.close(true)">
        {{ data.confirmLabel }}
      </button>
    </div>
  </app-dialog-frame>`,
  styles: `
    .message {
      max-width: 44ch;
      margin: 0;
    }
  `,
})
export class ConfirmDialog {
  protected readonly data = inject<ConfirmData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
}
