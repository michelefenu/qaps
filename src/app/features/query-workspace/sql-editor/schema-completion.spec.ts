import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { NameSource, referencedTables, schemaCompletionSource } from './schema-completion';

const COLUMNS: Record<string, string[]> = {
  'app.orders': ['id', 'total', 'customer_id'],
  'app.customers': ['id', 'name'],
  'reports.daily': ['day', 'amount'],
};

function names(schema: string | null = 'app'): NameSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    schema,
    schemas: () => ['app', 'reports'],
    tables: async (s) => {
      calls.push(`tables ${s}`);
      return s === 'app' ? ['orders', 'customers'] : s === 'reports' ? ['daily'] : [];
    },
    columns: async (s, t) => {
      calls.push(`columns ${s}.${t}`);
      return COLUMNS[`${s}.${t}`] ?? [];
    },
  };
}

/** Completes at `|` in `doc`. */
async function complete(doc: string, source: NameSource | null, explicit = false) {
  const pos = doc.indexOf('|');
  const state = EditorState.create({ doc: doc.replace('|', '') });
  const result = await schemaCompletionSource(() => source)(
    new CompletionContext(state, pos, explicit),
  );
  return result && { from: result.from, labels: result.options.map((o) => o.label) };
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
});

describe('schema completion', () => {
  it('offers tables, referenced columns and schemas for a bare word', async () => {
    const r = await complete('SELECT to| FROM orders', names());
    expect(r?.from).toBe(7);
    expect(r?.labels).toEqual([
      'orders',
      'customers',
      'id',
      'total',
      'customer_id',
      'app',
      'reports',
    ]);
  });

  it('resolves aliases and tables before a dot', async () => {
    const doc = 'SELECT c.| FROM orders o JOIN customers c ON c.id = o.customer_id';
    expect((await complete(doc, names()))?.labels).toEqual(['id', 'name']);
    expect((await complete('SELECT orders.to|', names()))?.labels).toEqual([
      'id',
      'total',
      'customer_id',
    ]);
  });

  it('lists a schema’s tables after `schema.`, and a qualified table’s columns', async () => {
    expect((await complete('SELECT * FROM reports.|', names()))?.labels).toEqual(['daily']);
    const doc = 'SELECT d.| FROM reports.daily d';
    expect((await complete(doc, names()))?.labels).toEqual(['day', 'amount']);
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
    // Without a known schema only schema names are offered.
    expect((await complete('SELECT to|', names(null)))?.labels).toEqual(['app', 'reports']);
  });
});
