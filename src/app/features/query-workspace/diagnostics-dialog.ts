import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { copyText } from '../../core/clipboard';
import { Button } from '../../shared/ui/button';
import { DIALOG_DATA, DialogFrame } from '../../shared/ui/dialog';
import { buildDiagnostics, DiagnosticInput } from './diagnostics';

/**
 * Copy diagnostics (B17, UX_SPEC §4): shows exactly what will be copied and what is
 * left out. Host/user and server messages are off unless the user ticks them.
 */
@Component({
  selector: 'app-diagnostics-dialog',
  imports: [Button, DialogFrame],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Copy diagnostics">
    <div class="content">
      <p class="lead">
        This text helps troubleshoot the problem: categories, codes, timings, ids and versions. It
        never contains your SQL, passwords or result values. Review it before sharing.
      </p>
      <label class="option">
        <input
          type="checkbox"
          [checked]="includeTarget()"
          (change)="includeTarget.set($any($event.target).checked)"
        />
        Include host and user names
      </label>
      <label class="option">
        <input
          type="checkbox"
          [checked]="includeServerMessage()"
          (change)="includeServerMessage.set($any($event.target).checked)"
        />
        Include the server's message (it can quote your SQL and account names)
      </label>
      <pre class="preview" tabindex="0" aria-label="Diagnostics to copy">{{ text() }}</pre>
      @if (status(); as s) {
        <p class="status" role="status">{{ s }}</p>
      }
    </div>
    <div dialog-actions>
      <button appButton (click)="ref.close()">Close</button>
      <button appButton variant="primary" (click)="copy()">Copy</button>
    </div>
  </app-dialog-frame>`,
  styles: `
    .content {
      display: flex;
      flex-direction: column;
      gap: var(--space-2);
      width: min(560px, calc(100vw - 64px));
    }
    .lead,
    .status {
      margin: 0;
    }
    .status {
      color: var(--text-muted);
      font-size: var(--font-size-sm);
    }
    .option {
      display: flex;
      align-items: center;
      gap: var(--space-2);
      font-size: var(--font-size-sm);
    }
    .preview {
      max-height: 280px;
      margin: 0;
      padding: var(--space-2) var(--space-3);
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface-0);
      font-family: var(--font-mono);
      font-size: var(--font-size-xs);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class DiagnosticsDialog {
  protected readonly data = inject<DiagnosticInput>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<void>>(DialogRef);
  protected readonly includeTarget = signal(false);
  protected readonly includeServerMessage = signal(false);
  protected readonly status = signal<string | null>(null);
  protected readonly text = computed(() =>
    buildDiagnostics(this.data, {
      includeTarget: this.includeTarget(),
      includeServerMessage: this.includeServerMessage(),
    }),
  );

  protected async copy(): Promise<void> {
    const ok = await copyText(this.text());
    this.status.set(ok ? 'Copied.' : 'The clipboard is not available.');
  }
}
