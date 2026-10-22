import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ThemeMode, ThemeService } from '../../core/theme/theme.service';
import { DialogFrame } from '../../shared/ui/dialog';
import { Icon, IconName } from '../../shared/ui/icon';

const OPTIONS: { mode: ThemeMode; label: string; icon: IconName }[] = [
  { mode: 'system', label: 'System', icon: 'monitor' },
  { mode: 'light', label: 'Light', icon: 'sun' },
  { mode: 'dark', label: 'Dark', icon: 'moon' },
];

/** App settings (B08: appearance only). */
@Component({
  selector: 'app-settings-dialog',
  imports: [DialogFrame, Icon],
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
}
