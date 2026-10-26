import {
  Completion,
  CompletionContext,
  CompletionResult,
  snippetCompletion,
} from '@codemirror/autocomplete';
import { MYSQL_RESERVED } from './mysql-reserved';

export interface TableName {
  name: string;
  view: boolean;
  comment?: string;
}

export interface QualifiedTable extends TableName {
  schema: string;
}

export interface ColumnName {
  name: string;
  type: string;
  nullable?: boolean;
  /** `PRI`, `UNI`, `MUL` or empty. */
  key?: string;
  default?: string | null;
  comment?: string;
  /** Filled by the server (auto_increment or generated): left out of INSERT snippets. */
  generated?: boolean;
}

/** A foreign key of a table: its `columns` reference `referencedTable`'s columns. */
export interface ForeignKeyLink {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}

/**
 * Names for the current tab (B22): the tab's schema's tables and their columns, from
 * the explorer's metadata connection. Every call may be slow or fail; sources return
 * `[]` rather than throwing, and the editor never waits on them while typing.
 */
export interface NameSource {
  /** The tab's schema; `null` = none known yet (tables come qualified then, D049). */
  schema: string | null;
  schemas(): string[];
  tables(schema: string): Promise<TableName[]>;
  columns(schema: string, table: string): Promise<ColumnName[]>;
  /** Tables of every non-system schema already loaded; no I/O. */
  cachedTables(): QualifiedTable[];
  /** Loads every schema's tables not loaded yet; resolves at once when all are. */
  prefetch(): Promise<void>;
  /** The table's foreign keys; read once per table, only when a JOIN reaches ON (D050). */
  foreignKeys(schema: string, table: string): Promise<ForeignKeyLink[]>;
}

type Ref = ReturnType<typeof referencedTables>[number];

/** At most this many tables named in FROM/JOIN contribute their columns to a bare word. */
const MAX_REFERENCED = 5;
/** shortcut: other schemas' tables are capped; upgrade to a server-side prefix search if large servers need more. */
const MAX_QUALIFIED = 2000;
/** Right after FROM/JOIN/… (or a comma in that list): only tables and schemas fit there. */
const TABLE_POSITION = /\b(?:FROM|JOIN|UPDATE|INTO|TABLE)\s+(?:[\w$`.]+\s*,\s*)*$/i;
const VALID_FOR = /^[\w$]*$/;
/** `INSERT [IGNORE] INTO <table> (` with the list still open; group 1 = the list so far. */
const INSERT_COLUMNS = /\b(?:INSERT|REPLACE)\s+(?:IGNORE\s+)?INTO\s+[\w$`.]+\s*\(([^)]*)$/i;
/** Right after `ON` (or `ON a = b AND`) in a join. */
const ON_CLAUSE = /\bJOIN\b[^;]*\b(?:ON|AND)\s+$/i;
/** Where `*` means "all columns": after SELECT [DISTINCT] or a comma in the select list. */
const STAR_POSITION = /(?:\bSELECT\s+(?:DISTINCT\s+)?|,\s*)$/i;

const unquote = (name: string) =>
  name.startsWith('`') && name.endsWith('`') ? name.slice(1, -1).replaceAll('``', '`') : name;

/**
 * Tables named after FROM/JOIN/UPDATE/INTO and their aliases, including comma lists, e.g.
 * `FROM orders o, app.users AS u JOIN items i`. A light scan, not a parser: good enough
 * for suggestions, never used to run anything.
 */
export function referencedTables(sql: string): {
  table: string;
  schema: string | null;
  alias: string | null;
}[] {
  const out: { table: string; schema: string | null; alias: string | null }[] = [];
  const name = '`(?:[^`]|``)+`|[\\w$]+';
  const stop =
    '(?!(?:ON|USING|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|GROUP|ORDER|LIMIT|SET|VALUES|SELECT|UNION|HAVING|WINDOW|FOR|LOCK)\\b)';
  // `table`, `schema.table`, each with an optional `[AS] alias`; `n` wraps a name.
  const item = (n: (s: string) => string) =>
    `${n(name)}(?:\\.${n(name)})?(?:\\s+(?:AS\\s+)?${stop}${n(name)})?`;
  const plain = item((s) => `(?:${s})`);
  const clause = new RegExp(
    `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(${plain}(?:\\s*,\\s*${plain})*)`,
    'gi',
  );
  const one = new RegExp(`(?:^|,)\\s*${item((s) => `(${s})`)}`, 'gi');
  for (const c of sql.matchAll(clause)) {
    for (const m of c[1].matchAll(one)) {
      const [first, second, alias] = [m[1], m[2], m[3]].map((v) => (v ? unquote(v) : null));
      out.push(
        second ? { schema: first, table: second, alias } : { schema: null, table: first!, alias },
      );
    }
  }
  return out;
}

/** A CodeMirror completion source over `names()`; `null` = this tab has no connection. */
export function schemaCompletionSource(names: () => NameSource | null) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const source = names();
    if (!source) return null;
    const doc = ctx.state.doc.toString();

    // `qualifier.part`: columns of a table or alias, or tables of a schema.
    const dotted = ctx.matchBefore(/(`(?:[^`]|``)+`|[\w$]+)\.[\w$]*$/);
    if (dotted) {
      const dot = dotted.text.lastIndexOf('.');
      const qualifier = unquote(dotted.text.slice(0, dot));
      const from = dotted.from + dot + 1;
      // An alias first, then a schema name, then a table (named in the text or not).
      const refs = referencedTables(statementAt(doc, ctx.pos));
      const same = (a: string | null) => a?.toLowerCase() === qualifier.toLowerCase();
      const aliased = refs.find((r) => same(r.alias));
      const isSchema = source.schemas().some(same);
      const ref = aliased ?? (isSchema ? undefined : refs.find((r) => same(r.table)));
      let options: Completion[] = [];
      if (ref || !isSchema) {
        // Not referenced (yet): try it as a table of the tab's schema.
        const schema = ref?.schema ?? source.schema;
        const name = schema && (await knownTable(source, schema, ref?.table ?? qualifier));
        if (schema && name)
          options = (await source.columns(schema, name)).map((c) => column(c, name));
      } else {
        options = (await source.tables(qualifier)).map((t) => table(t, null));
      }
      if (ctx.aborted || options.length === 0) return null;
      return { from, options, validFor: VALID_FOR };
    }

    // Not inside a string or a comment.
    if (scan(doc.slice(0, ctx.pos)).open) return null;

    // `SELECT *` or `alias.*`: one option that expands it to the column list.
    const star = ctx.matchBefore(/(?:(`(?:[^`]|``)+`|[\w$]+)\.)?\*$/);
    if (star) {
      const options = await expandStar(source, doc, ctx.pos, star.from, star.text);
      if (ctx.aborted || !options) return null;
      return { from: star.from, options, filter: false };
    }

    const word = ctx.matchBefore(/[\w$]+$/);
    const from = word?.from ?? ctx.pos;
    // The statement up to the word being typed.
    const head = statementAt(doc.slice(0, from), from);

    // Inside `INSERT INTO t (…`: that table's columns, and a snippet with all of them.
    const insert = INSERT_COLUMNS.exec(head);
    if (insert) {
      const options = await insertColumns(source, head, insert[1], doc.slice(ctx.pos));
      if (ctx.aborted || options.length === 0) return null;
      return { from, options, validFor: VALID_FOR };
    }

    // `JOIN t x ON |`: join conditions from foreign keys, ahead of everything else.
    const joins = ON_CLAUSE.test(head) ? await joinConditions(source, head) : [];
    if (!word && !ctx.explicit && joins.length === 0) return null;
    // Where a table name goes, tables outrank keywords (`FROM ord` → `orders`, not ORDER).
    const tablesOnly = TABLE_POSITION.test(doc.slice(0, from));
    const options: Completion[] = [];
    if (source.schema) {
      const boost = tablesOnly ? 20 : 2;
      options.push(...(await source.tables(source.schema)).map((t) => table(t, null, boost)));
      const statement = statementAt(doc, ctx.pos);
      const refs = tablesOnly ? [] : referencedTables(statement).slice(0, MAX_REFERENCED);
      for (const r of refs) {
        const schema = r.schema ?? source.schema;
        const name = await knownTable(source, schema, r.table);
        if (!name) continue;
        options.push(...(await source.columns(schema, name)).map((c) => column(c, name)));
      }
    } else {
      // Keywords show meanwhile; the tables join the popup when the first load lands.
      await source.prefetch();
    }
    // Other schemas' tables, qualified: the main list without a tab schema, extras with one.
    const others = source
      .cachedTables()
      .filter((t) => t.schema !== source.schema)
      .slice(0, MAX_QUALIFIED);
    const otherBoost = source.schema ? (tablesOnly ? 10 : -1) : tablesOnly ? 20 : 2;
    options.push(...others.map((t) => table(t, t.schema, otherBoost)));
    options.push(...source.schemas().map(schemaOption));
    options.unshift(...joins);
    if (ctx.aborted || options.length === 0) return null;
    // Nothing loaded (a load still running for another query): ask again on the next keystroke.
    // Join conditions hold spaces and dots, so typing must ask again as well.
    const settled = (source.schema !== null || others.length > 0) && joins.length === 0;
    return { from, options: dedupe(options), ...(settled ? { validFor: VALID_FOR } : {}) };
  };
}

/** The schema and table a reference names, as the cached table list spells it. */
async function resolve(
  source: NameSource,
  ref: Ref,
): Promise<{ schema: string; table: string } | null> {
  const schema = ref.schema ?? source.schema;
  const table = schema && (await knownTable(source, schema, ref.table));
  return schema && table ? { schema, table } : null;
}

/** The `*` expansion: the referenced tables' columns, alias-prefixed when there are several. */
async function expandStar(
  source: NameSource,
  doc: string,
  pos: number,
  from: number,
  text: string,
): Promise<Completion[] | null> {
  if (!STAR_POSITION.test(doc.slice(0, from))) return null;
  const refs = referencedTables(statementAt(doc, pos)).slice(0, MAX_REFERENCED);
  const qualifier = text.includes('.') ? unquote(text.slice(0, text.lastIndexOf('.'))) : null;
  const same = (a: string | null) => a?.toLowerCase() === qualifier?.toLowerCase();
  const picked = qualifier
    ? refs.filter((r) => same(r.alias) || (!r.alias && same(r.table))).slice(0, 1)
    : refs;
  const parts: string[] = [];
  for (const ref of picked) {
    const found = await resolve(source, ref);
    if (!found) return null; // an unknown table: a partial list would mislead
    const prefix = qualifier || picked.length > 1 ? `${quote(ref.alias ?? ref.table)}.` : '';
    for (const c of await source.columns(found.schema, found.table))
      parts.push(prefix + quote(c.name));
  }
  if (parts.length === 0) return null;
  return [
    {
      label: text,
      displayLabel: `Expand ${text}`,
      detail: `${parts.length} column${parts.length === 1 ? '' : 's'}`,
      info: parts.join(', '),
      apply: parts.join(', '),
      type: 'text',
    },
  ];
}

/** Columns of the INSERT target not listed yet, and (on an empty list) a full snippet. */
async function insertColumns(
  source: NameSource,
  head: string,
  listed: string,
  after: string,
): Promise<Completion[]> {
  const ref = referencedTables(head).at(-1);
  const found = ref && (await resolve(source, ref));
  if (!found) return [];
  const columns = await source.columns(found.schema, found.table);
  const used = new Set(listed.split(',').map((c) => unquote(c.trim()).toLowerCase()));
  const options = columns
    .filter((c) => !used.has(c.name.toLowerCase()))
    .map((c) => column(c, found.table));
  const fill = columns.filter((c) => !c.generated);
  if (listed.trim() === '' && fill.length > 0) {
    // The closing `)` may already be there (auto-closed bracket); VALUES reuses it.
    const close = after.trimStart().startsWith(')') ? '' : ')';
    const names = fill.map((c) => quote(c.name).replace(/[{}]/g, '\\$&'));
    const template = `${names.join(', ')}) VALUES (${names.map((n) => `\${${n}}`).join(', ')}${close}`;
    options.unshift(
      snippetCompletion(template, {
        label: 'all columns',
        displayLabel: 'All columns + VALUES',
        detail: `${fill.length} column${fill.length === 1 ? '' : 's'}`,
        type: 'text',
        boost: 50,
      }),
    );
  }
  return options;
}

/** `j.col = t.ref` for each foreign key between the joined table and an earlier one. */
async function joinConditions(source: NameSource, head: string): Promise<Completion[]> {
  const refs = referencedTables(head);
  const joined = refs.at(-1);
  if (!joined || refs.length < 2) return [];
  const target = await resolve(source, joined);
  if (!target) return [];
  const name = (r: Ref) => quote(r.alias ?? r.table);
  const is = (fk: ForeignKeyLink, t: { schema: string; table: string }) =>
    fk.referencedSchema.toLowerCase() === t.schema.toLowerCase() &&
    fk.referencedTable.toLowerCase() === t.table.toLowerCase();
  const pairs = (fk: ForeignKeyLink, from: Ref, to: Ref) =>
    fk.columns
      .map((c, i) => `${name(from)}.${quote(c)} = ${name(to)}.${quote(fk.referencedColumns[i])}`)
      .join(' AND ');
  const out: Completion[] = [];
  const joinedFks = await source.foreignKeys(target.schema, target.table);
  for (const other of refs.slice(0, -1).slice(-MAX_REFERENCED)) {
    const found = await resolve(source, other);
    if (!found) continue;
    for (const fk of joinedFks.filter((k) => is(k, found)))
      out.push(joinOption(pairs(fk, joined, other), fk.name));
    for (const fk of (await source.foreignKeys(found.schema, found.table)).filter((k) =>
      is(k, target),
    ))
      out.push(joinOption(pairs(fk, other, joined), fk.name));
  }
  return out;
}

function joinOption(condition: string, fk: string): Completion {
  return { label: condition, detail: `FK ${fk}`, type: 'text', boost: 50 };
}

/**
 * `name` as the schema's (cached) table list spells it, or `undefined`. Columns are only
 * fetched for real tables: the word being typed (`FROM co|`) would otherwise cost a
 * metadata query per keystroke and hold back the whole completion.
 */
async function knownTable(
  source: NameSource,
  schema: string,
  name: string,
): Promise<string | undefined> {
  const lower = name.toLowerCase();
  return (await source.tables(schema)).find((t) => t.name.toLowerCase() === lower)?.name;
}

/** `name` as typed SQL: backticked unless a plain identifier that isn't reserved. */
export function quote(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) && !MYSQL_RESERVED.has(name.toUpperCase())
    ? name
    : `\`${name.replaceAll('`', '``')}\``;
}

/**
 * A table of the tab's schema (`schema` null) or of another one: labelled by its own name
 * so typing it matches as a prefix, inserted qualified (D049).
 */
function table(t: TableName, schema: string | null, boost = 2): Completion {
  const apply = schema ? `${quote(schema)}.${quote(t.name)}` : quote(t.name);
  const kind = t.view ? 'view' : 'table';
  return {
    label: t.name,
    ...(apply !== t.name ? { apply } : {}),
    type: t.view ? 'interface' : 'type',
    detail: schema ? `${schema} · ${kind}` : kind,
    ...(t.comment ? { info: t.comment } : {}),
    boost,
  };
}

function column(c: ColumnName, table: string): Completion {
  const apply = quote(c.name);
  return {
    label: c.name,
    ...(apply !== c.name ? { apply } : {}),
    type: 'property',
    detail: `${table} · ${c.type}`,
    info: () => columnInfo(c),
    boost: 3,
  };
}

/** The side panel for a column: type, nullability, key, default and comment. */
function columnInfo(c: ColumnName): HTMLElement {
  const key = { PRI: 'primary key', UNI: 'unique', MUL: 'indexed' }[c.key ?? ''];
  const lines = [
    [c.type, c.nullable === undefined ? '' : c.nullable ? 'NULL' : 'NOT NULL', key ?? '']
      .filter(Boolean)
      .join(' · '),
    c.default != null ? `default ${c.default}` : '',
    c.comment ?? '',
  ].filter(Boolean);
  const el = document.createElement('div');
  for (const line of lines) el.appendChild(document.createElement('div')).textContent = line;
  return el;
}

function schemaOption(name: string): Completion {
  return { label: name, type: 'namespace', detail: 'schema', boost: -1 };
}

function dedupe(options: Completion[]): Completion[] {
  const seen = new Set<string>();
  return options.filter((o) => {
    const key = `${o.label}\u0000${o.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The statement around `pos`: the text between the `;` before and after it. */
export function statementAt(doc: string, pos: number): string {
  const { semicolons } = scan(doc);
  const end = semicolons.find((s) => s >= pos);
  const start = semicolons.filter((s) => s < pos).pop();
  return doc.slice(start === undefined ? 0 : start + 1, end ?? doc.length);
}

/**
 * The `;` outside strings, quoted names and comments, and whether the end of `text` is
 * inside one of those.
 */
function scan(text: string): { semicolons: number[]; open: boolean } {
  const semicolons: number[] = [];
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote !== '`') i++;
      else if (c === quote) quote = text[i + 1] === quote ? (i++, quote) : null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === ';') semicolons.push(i);
    else if (c === '#' || (c === '-' && text[i + 1] === '-' && /\s|$/.test(text[i + 2] ?? ''))) {
      const nl = text.indexOf('\n', i);
      if (nl === -1) return { semicolons, open: true };
      i = nl;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) return { semicolons, open: true };
      i = close + 1;
    }
  }
  return { semicolons, open: quote !== null };
}
