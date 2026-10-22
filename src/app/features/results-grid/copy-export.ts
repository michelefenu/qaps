import { CellValue, ColumnInfo } from '../../core/ipc/cell-value';
import { cellRaw, isPartial } from './cell-display';

type Row = CellValue[];

/**
 * Clipboard text (B15, D024): tab-separated, one line per row, raw values. NULL is
 * written as `NULL` and the empty string as nothing. A field with a tab, line break or
 * quote is quoted, with quotes doubled, as spreadsheets expect.
 */
export function toTsv(rows: readonly Row[]): string {
  return rows.map((row) => row.map(tsvField).join('\t')).join('\n');
}

function tsvField(cell: CellValue): string {
  const raw = cellRaw(cell);
  if (raw === null) return 'NULL';
  return /[\t\n\r"]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw;
}

/**
 * RFC 4180 CSV (D024): comma-separated, CRLF line ends, UTF-8 without BOM, a header
 * line of column names. NULL is an empty unquoted field and the empty string is `""`,
 * so the two stay distinct. Values are written exactly as the server sent them.
 */
export function csvHeader(columns: readonly ColumnInfo[]): string {
  return columns.map((c) => csvQuote(c.name)).join(',') + '\r\n';
}

export function csvRow(row: Row): string {
  return row.map(csvField).join(',') + '\r\n';
}

function csvField(cell: CellValue): string {
  const raw = cellRaw(cell);
  if (raw === null) return '';
  return raw === '' ? '""' : csvQuote(raw);
}

function csvQuote(value: string): string {
  return /[",\r\n]/.test(value) || value !== value.trim()
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

/** Cells among `rows` the grid holds only as previews. */
export function countPartial(rows: Iterable<Row>): number {
  let n = 0;
  for (const row of rows) for (const cell of row) if (isPartial(cell)) n++;
  return n;
}

/** What an export reads: the grid's loaded rows, in display order. */
export interface RowSource {
  columns: readonly ColumnInfo[];
  count: number;
  rowAt(index: number): Row | undefined;
}

/** Writes one chunk; resolves when it was accepted. */
export type ChunkWriter = (chunk: string) => Promise<unknown>;

/** Target chunk size; the backend accepts up to 4 MiB per write. */
export const CHUNK_CHARS = 512 * 1024;

/**
 * Streams `source` as CSV through `write`, in chunks, yielding to the event loop between
 * chunks so the UI stays responsive. Returns the rows and partial cells written.
 */
export async function writeCsv(
  source: RowSource,
  write: ChunkWriter,
  onProgress?: (rows: number) => void,
): Promise<{ rows: number; partialCells: number }> {
  let chunk = csvHeader(source.columns);
  let partialCells = 0;
  for (let i = 0; i < source.count; i++) {
    const row = source.rowAt(i);
    if (!row) continue;
    chunk += csvRow(row);
    partialCells += countPartial([row]);
    if (chunk.length >= CHUNK_CHARS) {
      for (const piece of split(chunk)) await write(piece);
      chunk = '';
      onProgress?.(i + 1);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  for (const piece of split(chunk)) await write(piece);
  return { rows: source.count, partialCells };
}

/** Pieces of at most `CHUNK_CHARS`, never splitting a surrogate pair (very wide rows). */
function* split(text: string): Generator<string> {
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_CHARS, text.length);
    const code = text.charCodeAt(end - 1);
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--;
    yield text.slice(start, end);
    start = end;
  }
}
