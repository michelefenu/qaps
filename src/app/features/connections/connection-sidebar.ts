import { ChangeDetectionStrategy, Component, inject, OnInit, output, signal } from '@angular/core';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { Button, Input } from '../../shared/ui/button';
import { AppDialog } from '../../shared/ui/dialog';
import { Icon } from '../../shared/ui/icon';
import { ConnectionsStore } from './connections.store';
import { ProfileDialog, ProfileDialogData } from './profile-dialog';
import { SchemaTree, TableRef } from './schema-tree';

/** Connection sidebar: saved profiles and their schema trees (B10, B11). */
@Component({
  selector: 'app-connection-sidebar',
  imports: [Button, Input, Icon, SchemaTree],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './connection-sidebar.html',
  styleUrl: './connection-sidebar.scss',
})
export class ConnectionSidebar implements OnInit {
  protected readonly store = inject(ConnectionsStore);
  private readonly dialog = inject(AppDialog);
  protected readonly filter = signal('');
  /** A table's first rows were asked for in the tree (B29). */
  readonly openTable = output<TableRef>();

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
}
