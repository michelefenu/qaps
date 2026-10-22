import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Profile } from '../../core/ipc/profiles.ipc';
import { Button } from '../../shared/ui/button';
import { AppDialog, DIALOG_DATA, DialogFrame } from '../../shared/ui/dialog';
import { EnvBadge } from '../../shared/ui/env-badge';

export interface RunConfirmData {
  profile: Profile;
  sql: string;
}

/** Longest preview shown; the rest is summarised, never silently dropped. */
export const PREVIEW_CHARS = 4000;

/**
 * Confirmation before every run on a protected profile (UX_SPEC §7, B14): the exact
 * profile and environment and the statement as it will be sent. No SQL classifier
 * decides that a statement is harmless. Cancel is focused first.
 */
@Component({
  selector: 'app-run-confirm-dialog',
  imports: [Button, DialogFrame, EnvBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Run on a protected connection">
    <div class="content">
      <p class="target">
        <app-env-badge [env]="data.profile.environment" [name]="data.profile.name" />
        <span class="where"
          >{{ data.profile.username }}&#64;{{ data.profile.host }}:{{ data.profile.port }}</span
        >
      </p>
      <p class="lead">This connection asks for confirmation before every statement.</p>
      <pre class="sql" tabindex="0" aria-label="Statement to run">{{ preview }}</pre>
      @if (hidden > 0) {
        <p class="note">
          … and {{ hidden.toLocaleString('en-US') }} more characters, not shown. The whole statement
          runs.
        </p>
      }
    </div>
    <div dialog-actions>
      <button appButton (click)="ref.close(false)">Cancel</button>
      <button
        appButton
        [variant]="data.profile.environment === 'production' ? 'danger' : 'primary'"
        (click)="ref.close(true)"
      >
        Run on {{ data.profile.name }}
      </button>
    </div>
  </app-dialog-frame>`,
  styles: `
    .content {
      display: flex;
      flex-direction: column;
      gap: var(--space-3);
      width: min(560px, calc(100vw - 64px));
    }
    .target,
    .lead,
    .note {
      margin: 0;
    }
    .target {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-2);
    }
    .where {
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-size: var(--font-size-sm);
    }
    .sql {
      max-height: 240px;
      margin: 0;
      padding: var(--space-2) var(--space-3);
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      background: var(--surface-0);
      font-family: var(--font-mono);
      font-size: var(--font-size-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .note {
      color: var(--text-muted);
      font-size: var(--font-size-xs);
    }
  `,
})
export class RunConfirmDialog {
  protected readonly data = inject<RunConfirmData>(DIALOG_DATA);
  protected readonly ref = inject<DialogRef<boolean>>(DialogRef);
  protected readonly preview = this.data.sql.slice(0, PREVIEW_CHARS);
  protected readonly hidden = Math.max(0, this.data.sql.length - PREVIEW_CHARS);
}

/** Asks before running `sql` on protected `profile`; `true` only on the Run button. */
export async function confirmRun(
  dialog: AppDialog,
  profile: Profile,
  sql: string,
): Promise<boolean> {
  const ref = dialog.open<RunConfirmDialog, RunConfirmData, boolean>(RunConfirmDialog, {
    label: 'Run on a protected connection',
    data: { profile, sql },
  });
  return (await firstValueFrom(ref.closed)) === true;
}
