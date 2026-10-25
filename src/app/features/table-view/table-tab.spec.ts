import { TestBed } from '@angular/core/testing';
import { ExplorerIpc, TableDetails } from '../../core/ipc/explorer.ipc';
import { TableTabState } from '../query-workspace/query-tabs.store';
import { alterSql, columnLine, quoteId, TableTab } from './table-tab';

const createSql = [
  'CREATE TABLE `orders` (',
  '  `id` int unsigned NOT NULL AUTO_INCREMENT,',
  "  `status` enum('new','paid') NOT NULL DEFAULT 'new',",
  "  `note` varchar(255) DEFAULT NULL COMMENT 'internal, keep',",
  '  PRIMARY KEY (`id`)',
  ') ENGINE=InnoDB',
].join('\n');

const details: TableDetails = {
  engine: 'InnoDB',
  collation: 'utf8mb4_0900_ai_ci',
  comment: '',
  columns: {
    items: [
      {
        name: 'id',
        columnType: 'int unsigned',
        nullable: false,
        key: 'PRI',
        default: null,
        extra: 'auto_increment',
      },
      {
        name: 'status',
        columnType: "enum('new','paid')",
        nullable: false,
        key: '',
        default: 'new',
        extra: '',
      },
      {
        name: 'note',
        columnType: 'varchar(255)',
        nullable: true,
        key: '',
        default: null,
        extra: '',
      },
    ],
    truncated: false,
  },
  indexes: [{ name: 'PRIMARY', primary: true, unique: true, indexType: 'BTREE', columns: ['id'] }],
  foreignKeys: [],
  createSql,
};

describe('table tab SQL', () => {
  it('quotes identifiers, doubling backticks', () => {
    expect(quoteId('a`b')).toBe('`a``b`');
  });

  it("takes a column's exact definition from SHOW CREATE TABLE", () => {
    expect(columnLine(createSql, 'status')).toBe(
      "`status` enum('new','paid') NOT NULL DEFAULT 'new'",
    );
    expect(columnLine(createSql, 'note')).toBe(
      "`note` varchar(255) DEFAULT NULL COMMENT 'internal, keep'",
    );
    expect(columnLine(createSql, 'missing')).toBeNull();
    // `id` must not match a column whose name only starts with "id".
    expect(columnLine('  `idx` int,\n  `id` int', 'id')).toBe('`id` int');
  });

  it('builds DROP for the primary key and for named indexes', () => {
    expect(alterSql.dropIndex('`a`.`t`', 'PRIMARY')).toBe(
      'ALTER TABLE `a`.`t`\n  DROP PRIMARY KEY;',
    );
    expect(alterSql.dropIndex('`a`.`t`', 'idx`x')).toBe(
      'ALTER TABLE `a`.`t`\n  DROP INDEX `idx``x`;',
    );
  });
});

describe('TableTab', () => {
  async function render(state: Partial<TableTabState> = {}) {
    const ipc = {
      tableDetails: vi.fn(async () => details),
      columns: vi.fn(async () => details.columns),
    };
    TestBed.configureTestingModule({
      imports: [TableTab],
      providers: [{ provide: ExplorerIpc, useValue: ipc }],
    });
    const fixture = TestBed.createComponent(TableTab);
    fixture.componentRef.setInput('profileId', 'p1');
    fixture.componentRef.setInput('state', {
      schema: 'app',
      table: 'orders',
      view: false,
      mode: 'structure',
      ...state,
    });
    const opened: string[] = [];
    fixture.componentInstance.openSql.subscribe((sql) => opened.push(sql));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const button = (label: string) =>
      el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    return { ipc, el, opened, button };
  }

  it('opens Edit as MODIFY with the full server definition, comment included', async () => {
    const { el, opened, button } = await render();
    expect(el.textContent).toContain('Indexes');
    button('Edit column note')!.click();
    expect(opened).toEqual([
      "ALTER TABLE `app`.`orders`\n  MODIFY COLUMN `note` varchar(255) DEFAULT NULL COMMENT 'internal, keep';",
    ]);
    button('Drop column status')!.click();
    expect(opened[1]).toBe('ALTER TABLE `app`.`orders`\n  DROP COLUMN `status`;');
  });

  it('shows a view read-only, from its columns alone', async () => {
    const { ipc, el, button } = await render({ view: true });
    expect(ipc.tableDetails).not.toHaveBeenCalled();
    expect(ipc.columns).toHaveBeenCalledWith('p1', 'app', 'orders');
    expect(el.textContent).toContain('status');
    expect(el.textContent).not.toContain('Indexes');
    expect(button('Drop column status')).toBeNull();
  });
});
