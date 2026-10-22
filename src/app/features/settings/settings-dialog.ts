import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ThemeMode, ThemeService } from '../../core/theme/theme.service';
import { DialogFrame } from '../../shared/ui/dialog';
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

/** App settings: appearance (B08) and result limits (B15). */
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
}
