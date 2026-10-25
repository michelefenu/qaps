import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { AppError } from '../../core/errors/app-error';
import { describeError } from '../../core/errors/error-messages';
import { copyText } from '../../core/clipboard';
import { ColumnMeta, ExplorerIpc, TableDetails } from '../../core/ipc/explorer.ipc';
import { TableTabState } from '../query-workspace/query-tabs.store';
import { Button } from '../../shared/ui/button';
import { Icon } from '../../shared/ui/icon';

export const quoteId = (name: string): string => '`' + name.replaceAll('`', '``') + '`';

/**
 * The column's definition exactly as `SHOW CREATE TABLE` prints it, so an edit keeps its
 * comment, charset and `ON UPDATE` (D047). `null` when it isn't there.
 */
export function columnLine(createSql: string, column: string): string | null {
  const start = quoteId(column) + ' ';
  const line = createSql
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(start));
  return line ? line.replace(/,$/, '') : null;
}

/** ALTER templates the table tab opens in a SQL tab (D047); the user edits and runs them. */
export const alterSql = {
  addColumn: (t: string, after?: string) =>
    `ALTER TABLE ${t}\n  ADD COLUMN \`new_column\` varchar(255) NULL${after ? ` AFTER ${quoteId(after)}` : ''};`,
  modifyColumn: (t: string, line: string) => `ALTER TABLE ${t}\n  MODIFY COLUMN ${line};`,
  dropColumn: (t: string, column: string) => `ALTER TABLE ${t}\n  DROP COLUMN ${quoteId(column)};`,
  addIndex: (t: string) => `ALTER TABLE ${t}\n  ADD INDEX \`idx_name\` (\`column\`);`,
  dropIndex: (t: string, index: string) =>
    `ALTER TABLE ${t}\n  ${index === 'PRIMARY' ? 'DROP PRIMARY KEY' : `DROP INDEX ${quoteId(index)}`};`,
  addForeignKey: (t: string, schema: string) =>
    `ALTER TABLE ${t}\n  ADD CONSTRAINT \`fk_name\` FOREIGN KEY (\`column\`)\n  REFERENCES ${quoteId(schema)}.\`other_table\` (\`id\`)\n  ON DELETE RESTRICT ON UPDATE RESTRICT;`,
  dropForeignKey: (t: string, key: string) =>
    `ALTER TABLE ${t}\n  DROP FOREIGN KEY ${quoteId(key)};`,
};

/**
 * Header and Structure view of a table tab (D047). Data is the shell's results grid. The
 * structure is read-only: every change opens as ALTER in a SQL tab, run with Run.
 */
@Component({
  selector: 'app-table-tab',
  imports: [Button, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './table-tab.html',
  styleUrl: './table-tab.scss',
  host: { '[class.structure]': "state().mode === 'structure'" },
})
export class TableTab {
  private readonly ipc = inject(ExplorerIpc);
  readonly profileId = input.required<string>();
  readonly state = input.required<TableTabState>();
  /** The tab's rows are loading; Refresh becomes Stop. */
  readonly running = input(false);
  readonly modeChange = output<TableTabState['mode']>();
  readonly reloadData = output<void>();
  readonly stop = output<void>();
  readonly openSql = output<string>();

  protected readonly details = signal<TableDetails | null>(null);
  /** A view's columns (no indexes, keys or CREATE TABLE). */
  protected readonly columns = signal<ColumnMeta[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly loading = signal(false);

  private readonly target = computed(() => {
    const { schema, table } = this.state();
    return `${this.profileId()}\n${schema}\n${table}`;
  });

  constructor() {
    // Each time the tab is shown (or another table tab replaces it), so an ALTER run
    // elsewhere shows up.
    effect(() => {
      this.target();
      untracked(() => {
        this.details.set(null);
        this.columns.set([]);
        void this.load();
      });
    });
  }

  protected qualified(): string {
    const { schema, table } = this.state();
    return `${quoteId(schema)}.${quoteId(table)}`;
  }

  protected async load(): Promise<void> {
    const { schema, table, view } = this.state();
    this.loading.set(true);
    this.error.set(null);
    try {
      if (view) {
        this.columns.set((await this.ipc.columns(this.profileId(), schema, table)).items);
      } else {
        const details = await this.ipc.tableDetails(this.profileId(), schema, table);
        this.details.set(details);
        this.columns.set(details.columns.items);
      }
    } catch (err) {
      this.error.set(describeError(err as AppError).title);
    } finally {
      this.loading.set(false);
    }
  }

  protected refresh(): void {
    if (this.state().mode === 'data') this.reloadData.emit();
    else void this.load();
  }

  protected editLine(column: string): string | null {
    const sql = this.details()?.createSql;
    return sql ? columnLine(sql, column) : null;
  }

  protected copy(text: string): void {
    void copyText(text);
  }

  protected readonly alter = alterSql;
}
