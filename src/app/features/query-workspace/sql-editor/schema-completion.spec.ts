import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import {
  NameSource,
  referencedTables,
  schemaCompletionSource,
  statementAt,
} from './schema-completion';

const TABLES: Record<string, string[]> = {
  app: ['orders', 'customers', 'v_big'],
  reports: ['daily'],
};
const COLUMNS: Record<string, string[]> = {
  'app.orders': ['id', 'total', 'customer_id'],
  'app.customers': ['id', 'name'],
  'reports.daily': ['day', 'amount'],
};

const tableNames = (s: string) =>
  (TABLES[s] ?? []).map((name) => ({ name, view: name.startsWith('v_') }));

/** `cached = false`: the background table load hasn't landed yet. */
function names(schema: string | null = 'app', cached = true): NameSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    schema,
    schemas: () => ['app', 'reports'],
    tables: async (s) => {
      calls.push(`tables ${s}`);
      return tableNames(s);
    },
    columns: async (s, t) => {
      calls.push(`columns ${s}.${t}`);
      return (COLUMNS[`${s}.${t}`] ?? []).map((name) => ({ name, type: 'int' }));
    },
    cachedTables: () =>
      cached
        ? Object.keys(TABLES).flatMap((s) => tableNames(s).map((t) => ({ ...t, schema: s })))
        : [],
    prefetch: async () => void calls.push('prefetch'),
  };
}

/** Completes at `|` in `doc`. */
async function complete(doc: string, source: NameSource | null, explicit = false) {
  const pos = doc.indexOf('|');
  const state = EditorState.create({ doc: doc.replace('|', '') });
  const result = await schemaCompletionSource(() => source)(
    new CompletionContext(state, pos, explicit),
  );
  return (
    result && {
      from: result.from,
      labels: result.options.map((o) => o.label),
      options: result.options,
      validFor: result.validFor,
    }
  );
}

describe('referencedTables', () => {
  it('finds tables, schemas and aliases after FROM/JOIN', () => {
    expect(
      referencedTables(
        'SELECT * FROM orders o JOIN app.customers AS c ON c.id = o.customer_id LEFT JOIN `we``ird` WHERE 1',
      ),
    ).toEqual([
      { schema: null, table: 'orders', alias: 'o' },
      { schema: 'app', table: 'customers', alias: 'c' },
      { schema: null, table: 'we`ird', alias: null },
    ]);
  });

  it('follows comma lists in FROM, and stops at the next clause', () => {
    expect(
      referencedTables('SELECT a, b FROM orders o, app.customers AS c, `x,y` WHERE o.id = 1'),
    ).toEqual([
      { schema: null, table: 'orders', alias: 'o' },
      { schema: 'app', table: 'customers', alias: 'c' },
      { schema: null, table: 'x,y', alias: null },
    ]);
    expect(referencedTables('UPDATE orders SET a = 1, b = 2')).toEqual([
      { schema: null, table: 'orders', alias: null },
    ]);
    expect(referencedTables('INSERT INTO orders (a, b) VALUES (1, 2)')).toEqual([
      { schema: null, table: 'orders', alias: null },
    ]);
  });
});

describe('schema completion', () => {
  it('offers tables, referenced columns and schemas for a bare word', async () => {
    const r = await complete('SELECT to| FROM orders', names());
    expect(r?.from).toBe(7);
    expect(r?.labels).toEqual([
      'orders',
      'customers',
      'v_big',
      'id',
      'total',
      'customer_id',
      'daily',
      'app',
      'reports',
    ]);
    // Another schema's table is inserted qualified and ranks below the tab schema's own.
    const daily = r?.options.find((o) => o.label === 'daily');
    expect(daily).toMatchObject({ apply: 'reports.daily', detail: 'reports · table', boost: -1 });
  });

  it('resolves aliases and tables before a dot', async () => {
    const doc = 'SELECT c.| FROM orders o JOIN customers c ON c.id = o.customer_id';
    expect((await complete(doc, names()))?.labels).toEqual(['id', 'name']);
    const listed = 'SELECT c.| FROM orders o, customers c';
    expect((await complete(listed, names()))?.labels).toEqual(['id', 'name']);
    expect((await complete('SELECT orders.to|', names()))?.labels).toEqual([
      'id',
      'total',
      'customer_id',
    ]);
  });

  it('lists a schema’s tables after `schema.`, and a qualified table’s columns', async () => {
    expect((await complete('SELECT * FROM reports.|', names()))?.labels).toEqual(['daily']);
    const doc = 'SELECT d.| FROM reports.daily d';
    const r = await complete(doc, names());
    expect(r?.labels).toEqual(['day', 'amount']);
    expect(r?.options[0].detail).toBe('daily · int');
  });

  it('offers tables for a half-typed FROM name without querying its columns', async () => {
    const source = names();
    expect((await complete('SELECT * FROM cu|', source))?.labels).toContain('customers');
    expect(source.calls.filter((c) => c.startsWith('columns'))).toEqual([]);
    expect(await complete('SELECT x.| FROM nope x', source)).toBeNull();
    expect(source.calls.filter((c) => c.startsWith('columns'))).toEqual([]);
  });

  it('stays quiet without a connection, inside strings and comments, and on nothing', async () => {
    expect(await complete('SELECT to|', null)).toBeNull();
    expect(await complete("SELECT 'to|", names())).toBeNull();
    expect(await complete('SELECT 1 -- to|', names())).toBeNull();
    expect(await complete('SELECT x.|', names(null))).toBeNull();
    expect(await complete('SELECT |', names())).toBeNull();
  });

  it('offers qualified tables without a tab schema, from the cache (D049)', async () => {
    const source = names(null);
    const r = await complete('SELECT * FROM ord|', source);
    expect(r?.labels).toEqual(['orders', 'customers', 'v_big', 'daily', 'app', 'reports']);
    expect(r?.options[0].apply).toBe('app.orders');
    expect(r?.options.find((o) => o.label === 'v_big')?.detail).toBe('app · view');
    expect(r?.validFor).toBeDefined();
    expect(source.calls).toEqual(['prefetch']); // no metadata reads while typing

    // Nothing cached yet: schemas only, and asked again on the next keystroke.
    const cold = await complete('SELECT * FROM ord|', names(null, false));
    expect(cold?.labels).toEqual(['app', 'reports']);
    expect(cold?.validFor).toBeUndefined();
  });

  it('offers no columns right after FROM, JOIN or a comma in the FROM list', async () => {
    for (const doc of ['SELECT * FROM orders JOIN cu|', 'SELECT * FROM orders, cu|']) {
      const source = names();
      expect((await complete(doc, source))?.labels).not.toContain('id');
      expect(source.calls.some((c) => c.startsWith('columns'))).toBe(false);
    }
  });

  it('ranks tables above keywords where a table name goes', async () => {
    const at = async (doc: string) => (await complete(doc, names()))?.options[0].boost;
    expect(await at('SELECT * FROM ord|')).toBe(20);
    expect(await at('SELECT ord|')).toBe(2);
  });

  it('takes aliases from the statement under the cursor only', async () => {
    const doc =
      "SELECT * FROM customers o WHERE o.name = 'a;b';\nSELECT o.| FROM orders o;\nSELECT 1";
    expect((await complete(doc, names()))?.labels).toEqual(['id', 'total', 'customer_id']);
    expect(statementAt('a; b /* ; */ c; d', 5)).toBe(' b /* ; */ c');
  });

  it('shows a column’s type, nullability, key and default beside it', async () => {
    const source: NameSource = {
      ...names(),
      columns: async () => [
        { name: 'id', type: 'int', nullable: false, key: 'PRI', default: null },
        { name: 'note', type: 'text', nullable: true, key: '', default: "''", comment: 'free' },
      ],
    };
    const r = await complete('SELECT o.| FROM orders o', source);
    const text = (i: number) => {
      const info = r?.options[i].info as () => HTMLElement;
      return [...info().children].map((c) => c.textContent);
    };
    expect(text(0)).toEqual(['int · NOT NULL · primary key']);
    expect(text(1)).toEqual(['text · NULL', "default ''", 'free']);
  });

  it('backticks reserved words', async () => {
    const source: NameSource = {
      ...names(),
      tables: async () => [{ name: 'order', view: false }],
      cachedTables: () => [],
    };
    const r = await complete('SELECT * FROM ord|', source);
    expect(r?.options.find((o) => o.label === 'order')?.apply).toBe('`order`');
  });

  it('backticks names that are not plain identifiers', async () => {
    const source: NameSource = {
      ...names(),
      tables: async () => [{ name: 'my table', view: false }],
      cachedTables: () => [],
    };
    const r = await complete('SELECT * FROM my|', source);
    const option = r?.options.find((o) => o.label === 'my table');
    expect(option?.apply).toBe('`my table`');
  });
});
