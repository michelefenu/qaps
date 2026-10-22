import { ChangeDetectionStrategy, Component, inject, OnInit } from '@angular/core';
import { AppError } from '../../../core/errors/app-error';
import { ExplorerIpc } from '../../../core/ipc/explorer.ipc';
import { DEFAULT_PROFILE, Profile } from '../../../core/ipc/profiles.ipc';
import { ConnectionsStore } from '../../connections/connections.store';
import { ExplorerStore } from '../../connections/explorer.store';
import { SchemaTree } from '../../connections/schema-tree';

const profiles: Profile[] = [
  {
    ...DEFAULT_PROFILE,
    id: 'a',
    name: 'local dev',
    username: 'app',
    environment: 'local',
    sortOrder: 0,
    createdAtMs: 0,
    updatedAtMs: 0,
  },
  {
    ...DEFAULT_PROFILE,
    id: 'b',
    name: 'staging',
    host: 'db.staging.example',
    username: 'ro',
    environment: 'staging',
    sortOrder: 1,
    createdAtMs: 0,
    updatedAtMs: 0,
  },
  {
    ...DEFAULT_PROFILE,
    id: 'c',
    name: 'production',
    host: 'db.prod.example',
    username: 'ops',
    environment: 'production',
    protected: true,
    sortOrder: 2,
    createdAtMs: 0,
    updatedAtMs: 0,
  },
];

const refused: AppError = {
  category: 'connection',
  reason: 'refused',
  summary: 's',
  phase: 'connect',
  retrySafety: 'safe',
};

/** Fake backend so the tree can be reviewed in the browser preview. */
const fakeIpc: Partial<ExplorerIpc> = {
  open: (id) =>
    id === 'b'
      ? Promise.reject(refused)
      : Promise.resolve({
          serverVersion: '8.4.11',
          currentUser: 'app@%',
          connectionId: 1,
          tlsMode: 'verify_identity',
          tlsCipher: 'TLS_AES_256_GCM_SHA384',
        }),
  schemas: async () => ({
    items: [
      { name: 'app_db', system: false },
      { name: 'information_schema', system: true },
      { name: 'performance_schema', system: true },
    ],
    truncated: false,
  }),
  tables: async () => ({
    items: [
      { name: 'customers', kind: 'table', engine: 'InnoDB', comment: '' },
      { name: 'orders', kind: 'table', engine: 'InnoDB', comment: '' },
      { name: 'v_open_orders', kind: 'view', engine: null, comment: '' },
    ],
    truncated: false,
  }),
  columns: async () => ({
    items: [
      {
        name: 'id',
        columnType: 'bigint unsigned',
        nullable: false,
        key: 'PRI',
        default: null,
        extra: 'auto_increment',
      },
      {
        name: 'customer_id',
        columnType: 'bigint unsigned',
        nullable: false,
        key: 'MUL',
        default: null,
        extra: '',
      },
      {
        name: 'total',
        columnType: 'decimal(12,2)',
        nullable: true,
        key: '',
        default: null,
        extra: '',
      },
      {
        name: 'created_at',
        columnType: 'datetime(6)',
        nullable: false,
        key: '',
        default: 'CURRENT_TIMESTAMP(6)',
        extra: '',
      },
    ],
    truncated: false,
  }),
};

/** Dev-only: the schema tree on fake data (B11). */
@Component({
  selector: 'app-tree-preview',
  imports: [SchemaTree],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: ExplorerIpc, useValue: fakeIpc },
    { provide: ConnectionsStore, useValue: { profiles: () => profiles, available: true } },
    ExplorerStore,
  ],
  template: `<div class="frame"><app-schema-tree /></div>`,
  styles: `
    .frame {
      width: 300px;
      border: 1px solid var(--border);
      background: var(--surface-1);
      padding: 4px 0;
    }
  `,
})
export class TreePreview implements OnInit {
  private readonly explorer = inject(ExplorerStore);

  async ngOnInit(): Promise<void> {
    await this.explorer.connect('a');
    await this.explorer.toggleSchema('a', 'app_db');
    await this.explorer.toggleTable('a', 'app_db', 'orders');
    await this.explorer.connect('b');
  }
}
