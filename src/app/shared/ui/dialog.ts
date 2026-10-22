import { Dialog, DialogRef, DIALOG_DATA } from '@angular/cdk/dialog';
import { ComponentType } from '@angular/cdk/portal';
import { ChangeDetectionStrategy, Component, inject, Injectable, input } from '@angular/core';
import { IconButton } from './button';
import { Icon } from './icon';

/** Opens CDK dialogs with Threshold SQL's panel style; CDK provides focus trap and restore. */
@Injectable({ providedIn: 'root' })
export class AppDialog {
  private readonly dialog = inject(Dialog);

  /** `label` is the dialog's accessible name; keep it equal to the visible title. */
  open<T, D = unknown, R = unknown>(
    component: ComponentType<T>,
    options: { label: string; data?: D },
  ): DialogRef<R, T> {
    return this.dialog.open<R, D, T>(component, {
      data: options.data,
      ariaLabel: options.label,
      panelClass: 'app-dialog',
      hasBackdrop: true,
      backdropClass: 'cdk-overlay-dark-backdrop',
      // First field of the body; otherwise the first footer button (Cancel comes first,
      // the safe default for confirmations). Never the close button.
      autoFocus: '.body :is(input, select, textarea, button):not([disabled]), .foot button',
      restoreFocus: true,
    });
  }
}

/** Standard dialog layout: titled header with a close button, body, footer actions. */
@Component({
  selector: 'app-dialog-frame',
  imports: [Icon, IconButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<header class="head">
      <h2 class="title">{{ title() }}</h2>
      <button appIconButton label="Close dialog" (click)="ref.close()">
        <app-icon name="close" />
      </button>
    </header>
    <div class="body"><ng-content /></div>
    <footer class="foot"><ng-content select="[dialog-actions]" /></footer>`,
  styles: `
    :host {
      display: block;
      min-width: 320px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
      border-bottom: 1px solid var(--border);
    }
    .title {
      margin: 0;
      font-size: var(--font-size-lg);
      font-weight: 600;
    }
    .body {
      padding: var(--space-4);
    }
    .foot {
      display: flex;
      justify-content: flex-end;
      gap: var(--space-2);
      padding: var(--space-2) var(--space-4) var(--space-4);
    }
    .foot:empty {
      display: none;
    }
    /* Projected [dialog-actions] wrapper: lay its buttons out like the footer itself. */
    .foot ::ng-deep > [dialog-actions] {
      display: flex;
      flex: 1;
      align-items: center;
      justify-content: flex-end;
      gap: var(--space-2);
    }
  `,
})
export class DialogFrame {
  protected readonly ref = inject(DialogRef);
  readonly title = input.required<string>();
}

export { DIALOG_DATA };
