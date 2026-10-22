import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { describeError } from '../../core/errors/error-messages';
import { HistoryPolicy } from '../../core/ipc/history.ipc';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { AppDialog, DialogFrame } from '../../shared/ui/dialog';
import { HistoryStore } from '../query-history/history.store';
import { ThemeMode, ThemeService } from '../../core/theme/theme.service';
import { Icon, IconName } from '../../shared/ui/icon';
import { Select } from '../../shared/ui/button';
import {
  MAX_MIB_OPTIONS,
  MAX_ROWS_OPTIONS,
  ResultLimitsStore,
} from '../results-grid/result-limits';

const OPTIONS: { mode: ThemeMode; label: string; icon: IconName }[] = [
  { mode: 'system', label: 'System', icon: 'monitor' },
  { mode: 'light', label: 'Light', icon: 'sun' },
  { mode: 'dark', label: 'Dark', icon: 'moon' },
];

/** App settings: appearance (B08), result limits (B15) and query history (B16). */
@Component({
  selector: 'app-settings-dialog',
  imports: [DialogFrame, Icon, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-dialog-frame title="Settings">
    <fieldset class="group">
      <legend>Theme</legend>
      @for (o of options; track o.mode) {
        <label class="option">
          <input
            type="radio"
            name="theme"
            [value]="o.mode"
            [checked]="theme.mode() === o.mode"
            (change)="theme.set(o.mode)"
          />
          <app-icon [name]="o.icon" />
          {{ o.label }}
        </label>
      }
    </fieldset>
    <p class="hint">
      System follows your operating system. Animations follow its reduced-motion setting.
    </p>
    <fieldset class="group results">
      <legend>Result limits</legend>
      <label class="field">
        <span>Rows kept per query</span>
        <select
          appSelect
          [value]="limits.maxRows()"
          (change)="limits.setMaxRows(+$any($event.target).value)"
        >
          @for (n of rowOptions; track n) {
            <option [value]="n" [selected]="n === limits.maxRows()">
              {{ n.toLocaleString('en-US') }}
            </option>
          }
        </select>
      </label>
      <label class="field">
        <span>Memory for rows</span>
        <select
          appSelect
          [value]="limits.maxMiB()"
          (change)="limits.setMaxMiB(+$any($event.target).value)"
        >
          @for (n of mibOptions; track n) {
            <option [value]="n" [selected]="n === limits.maxMiB()">{{ n }} MiB</option>
          }
        </select>
      </label>
    </fieldset>
    <p class="hint">
      Past either limit, the rest of a result is read from the server and discarded, and the grid
      says so. Copy and export cover the loaded rows only. Applies to the next run.
    </p>
  </app-dialog-frame>`,
  styles: `
    .group {
      display: flex;
      gap: var(--space-4);
      margin: 0;
      padding: 0;
      border: 0;
    }
    legend {
      margin-bottom: var(--space-2);
      font-weight: 600;
    }
    .option {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
      cursor: pointer;
    }
    .results {
      margin-top: var(--space-4);
      flex-wrap: wrap;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: var(--space-1);
      font-size: var(--font-size-sm);
    }
    .hint.error {
      color: var(--danger);
    }
    .hint {
      margin: var(--space-3) 0 0;
      color: var(--text-muted);
      font-size: var(--font-size-sm);
    }
  `,
})
export class SettingsDialog {
  protected readonly theme = inject(ThemeService);
  protected readonly options = OPTIONS;
  protected readonly limits = inject(ResultLimitsStore);
  protected readonly rowOptions = MAX_ROWS_OPTIONS;
  protected readonly mibOptions = MAX_MIB_OPTIONS;
  protected readonly history = inject(HistoryStore);
  private readonly dialog = inject(AppDialog);
  protected readonly entryOptions = HISTORY_ENTRY_OPTIONS;
  protected readonly ageOptions = HISTORY_AGE_OPTIONS;
  protected readonly historyError = signal<string | null>(null);

  constructor() {
    void this.history.loadPolicy();
  }

  protected setAge(value: string): void {
    void this.setHistory({ maxAgeDays: value === '' ? null : Number(value) });
  }

  /** Turning SQL retention off wipes existing text, so it asks first. */
  protected async setRetainSql(box: HTMLInputElement): Promise<void> {
    if (!box.checked) {
      const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
        label: 'Stop keeping SQL text',
        data: {
          title: 'Stop keeping SQL text',
          message:
            'The SQL text of every existing history entry is removed now. The entries stay, without their SQL.',
          confirmLabel: 'Remove SQL text',
          danger: true,
        },
      });
      if (!(await firstValueFrom(ref.closed))) {
        box.checked = true;
        return;
      }
    }
    await this.setHistory({ retainSql: box.checked });
  }

  protected async setHistory(change: Partial<HistoryPolicy>): Promise<void> {
    const current = this.history.policy();
    if (!current) return;
    const error = await this.history.setPolicy({ ...current, ...change });
    this.historyError.set(error ? `Not saved: ${describeError(error).title}` : null);
  }
}

const HISTORY_ENTRY_OPTIONS = [100, 500, 1000, 5000, 10_000];
const HISTORY_AGE_OPTIONS: { days: number | null; label: string }[] = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
  { days: null, label: 'Never' },
];
