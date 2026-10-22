import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ThemeMode, ThemeService } from '../../../core/theme/theme.service';
import { Button, IconButton, Input, Select } from '../../../shared/ui/button';
import { AppDialog } from '../../../shared/ui/dialog';
import { EnvBadge, Environment } from '../../../shared/ui/env-badge';
import { Icon } from '../../../shared/ui/icon';
import { TabItem, TabStrip } from '../../../shared/ui/tab-strip';
import { ProfileDialog } from '../../connections/profile-dialog';
import { SettingsDialog } from '../../settings/settings-dialog';
import { TreePreview } from './tree-preview';

/** Dev-only gallery of the base components, for checking both themes (B08). */
@Component({
  selector: 'app-ui-gallery',
  imports: [Button, IconButton, Input, Select, EnvBadge, Icon, TabStrip, TreePreview],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ui-gallery.html',
  styleUrl: './ui-gallery.scss',
})
export class UiGallery {
  protected readonly theme = inject(ThemeService);
  private readonly dialog = inject(AppDialog);
  protected readonly modes: ThemeMode[] = ['system', 'light', 'dark'];
  protected readonly envs: Environment[] = ['local', 'development', 'staging', 'production'];
  protected readonly tabs = signal<TabItem[]>([
    { id: 'a', label: 'orders.sql', closable: true },
    { id: 'b', label: 'users.sql', closable: true, badge: 'running' },
    { id: 'c', label: 'scratch.sql', closable: true },
  ]);
  protected readonly selected = signal('a');

  protected openDialog(): void {
    this.dialog.open(SettingsDialog, { label: 'Settings' });
  }

  protected openProfileDialog(): void {
    this.dialog.open(ProfileDialog, { label: 'New connection', data: {} });
  }

  protected close(id: string): void {
    this.tabs.update((tabs) => tabs.filter((t) => t.id !== id));
  }
}
