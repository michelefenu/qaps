import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Button } from '../../shared/ui/button';
import { DIALOG_DATA, DialogFrame } from '../../shared/ui/dialog';

/** What quitting now would lose, per tab (B27). */
export interface QuitRisks {
  unsaved: string[];
  running: string[];
  transactions: string[];
}

export type QuitChoice = 'cancel' | 'quit' | 'save-and-quit';

export interface QuitDialogData extends QuitRisks {
  /** Saves every unsaved tab; resolves with an error text, or `null` when all saved. */
  saveAll: () => Promise<string | null>;
}

export function hasRisks(r: QuitRisks): boolean {
  return r.unsaved.length + r.running.length + r.transactions.length > 0;
}

/**
 * Asked before the app quits with work at stake (B27, D038): unsaved tabs, running
 * statements (the server stops them when the connection closes; a write's outcome is
 * then unknown) and open transactions (rolled back). Cancel is focused first.
 */
@Component({
  selector: 'app-quit-dialog',
  imports: [Button, DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Quit Threshold SQL?">
    <div class="content">
      @if (data.unsaved.length) {
        <section>
          <h3>Unsaved tabs</h3>
          <p>Their text is lost unless you save the drafts.</p>
          <ul>
            @for (t of data.unsaved; track t) {
              <li>{{ t }}</li>
            }
          </ul>
        </section>
      }
      @if (data.running.length) {
        <section>
          <h3>Statements still running</h3>
          <p>
            Quitting closes their connections. A write may or may not have completed; check the data
            before running it again.
          </p>
          <ul>
            @for (t of data.running; track t) {
              <li>{{ t }}</li>
            }
          </ul>
        </section>
      }
      @if (data.transactions.length) {
        <section>
          <h3>Open transactions</h3>
          <p>MySQL rolls back every change not yet committed.</p>
          <ul>
            @for (t of data.transactions; track t) {
              <li>{{ t }}</li>
            }
          </ul>
        </section>
      }
      @if (error(); as e) {
        <p class="error" role="alert">{{ e }}</p>
      }
    </div>
    <div dialog-actions>
      <button appButton (click)="ref.close('cancel')">Cancel</button>
      <button appButton variant="danger" (click)="ref.close('quit')">
        {{ data.unsaved.length ? 'Quit without saving' : 'Quit' }}
      </button>
      @if (data.unsaved.length) {
        <button appButton variant="primary" [disabled]="saving()" (click)="saveAndQuit()">
          {{ saving() ? 'Saving…' : 'Save drafts and quit' }}
        </button>
      }
    </div>
  </app-dialog-frame>`,
  styles: `
    .content {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      width: min(460px, calc(100vw - 64px));
    }
    h3 {
      margin: 0 0 var(--space-1);
      font-size: var(--font-size-md);
    }
    p,
    ul {
      margin: 0;
    }
    p {
      color: var(--text-muted);
      font-size: var(--font-size-sm);
    }
    ul {
      padding-left: var(--space-4);
      font-family: var(--font-mono);
      font-size: var(--font-size-sm);
    }
    .error {
      color: var(--danger);
    }
  `,
})
export class QuitDialog {
  protected readonly data = inject<QuitDialogData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<QuitChoice>>(DialogRef);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async saveAndQuit(): Promise<void> {
    this.saving.set(true);
    const error = await this.data.saveAll();
    this.saving.set(false);
    if (error) this.error.set(error);
    else this.ref.close('save-and-quit');
  }
}
