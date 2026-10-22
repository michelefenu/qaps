import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { Profile } from '../../core/ipc/profiles.ipc';
import { Button, IconButton, Input } from '../../shared/ui/button';
import { ConfirmData, ConfirmDialog } from '../../shared/ui/confirm-dialog';
import { AppDialog } from '../../shared/ui/dialog';
import { EnvBadge } from '../../shared/ui/env-badge';
import { Icon } from '../../shared/ui/icon';
import { ConnectionsStore } from './connections.store';
import { ProfileDialog, ProfileDialogData } from './profile-dialog';

/** Connection sidebar: saved profiles (B10). Connecting and the schema tree are B11. */
@Component({
  selector: 'app-connection-sidebar',
  imports: [Button, IconButton, Input, Icon, EnvBadge],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './connection-sidebar.html',
  styleUrl: './connection-sidebar.scss',
})
export class ConnectionSidebar implements OnInit {
  protected readonly store = inject(ConnectionsStore);
  private readonly dialog = inject(AppDialog);
  protected readonly filter = signal('');
  protected readonly notice = signal<string | null>(null);

  protected readonly visible = computed(() => {
    const q = this.filter().trim().toLowerCase();
    const list = this.store.profiles();
    return q
      ? list.filter((p) => `${p.name} ${p.host} ${p.username}`.toLowerCase().includes(q))
      : list;
  });

  ngOnInit(): void {
    void this.store.load();
  }

  protected loadError(error: AppError): string {
    return describeError(error).title;
  }

  protected openNew(): void {
    this.dialog.open<ProfileDialog, ProfileDialogData>(ProfileDialog, {
      label: 'New connection',
      data: {},
    });
  }

  protected edit(profile: Profile): void {
    this.dialog.open<ProfileDialog, ProfileDialogData>(ProfileDialog, {
      label: 'Edit connection',
      data: { profile },
    });
  }

  protected remove(profile: Profile): void {
    const ref = this.dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, {
      label: 'Delete connection',
      data: {
        title: 'Delete connection',
        message: `Delete “${profile.name}”? Its saved password is removed from the system keychain too. Query history is kept.`,
        confirmLabel: 'Delete',
        danger: true,
      },
    });
    ref.closed.subscribe(async (confirmed) => {
      if (!confirmed) return;
      try {
        const outcome = await this.store.remove(profile.id);
        this.notice.set(
          outcome.secretError
            ? `“${profile.name}” was deleted, but its saved password could not be removed: ${describeError(outcome.secretError).title}.`
            : null,
        );
      } catch (err) {
        this.notice.set(describeError(err as AppError).title);
      }
    });
  }
}
