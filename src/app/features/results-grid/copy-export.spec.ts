import { CellValue, ColumnInfo } from '../../core/ipc/cell-value';
import { cellRaw, isPartial } from './cell-display';
import { CHUNK_CHARS, csvHeader, csvRow, RowSource, toTsv, writeCsv } from './copy-export';
import vectors from './csv-vectors.json';

const col = (name: string): ColumnInfo => ({
  name,
  table: 't',
  schema: 's',
  dbType: 'VARCHAR',
  kind: 'text',
  unsigned: false,
  nullable: true,
  decimals: 0,
  length: 0,
});

// The codec fixture's edge values (dev/seed/01_codec_values.sql), as the backend sends them.
const exact: CellValue[] = [
  { t: 'decimal', v: '99999999999999999999999999999999999.999999999999999999999999999999' },
  { t: 'decimal', v: '1.10' },
  { t: 'bigIntStr', v: '18446744073709551615' },
  { t: 'bigIntStr', v: '-9223372036854775808' },
  { t: 'int', v: 9007199254740991 },
  { t: 'dateTime', v: { raw: '2024-02-29 23:59:59.123456', precision: 6 } },
  { t: 'time', v: { raw: '-838:59:59.000000', precision: 6 } },
  { t: 'float', v: '1e-300' },
  { t: 'null' },
  { t: 'text', v: '' },
];

describe('raw values', () => {
  it('keeps the server text and tells NULL from the empty string', () => {
    expect(exact.map(cellRaw)).toEqual([
      '99999999999999999999999999999999999.999999999999999999999999999999',
      '1.10',
      '18446744073709551615',
      '-9223372036854775808',
      '9007199254740991',
      '2024-02-29 23:59:59.123456',
      '-838:59:59.000000',
      '1e-300',
      null,
      '',
    ]);
  });

  it('flags previews', () => {
    expect(isPartial({ t: 'truncated', v: { bytes: 9000, preview: 'ab' } })).toBe(true);
    expect(isPartial({ t: 'binary', v: { len: 64, preview: '00ff' } })).toBe(true);
    expect(isPartial({ t: 'binary', v: { len: 2, preview: '00ff' } })).toBe(false);
    expect(isPartial({ t: 'text', v: 'x' })).toBe(false);
  });
});

describe('CSV', () => {
  it('writes exact values, NULL as an empty field and the empty string as ""', () => {
    expect(csvRow(exact)).toBe(
      '99999999999999999999999999999999999.999999999999999999999999999999,1.10,' +
        '18446744073709551615,-9223372036854775808,9007199254740991,' +
        '2024-02-29 23:59:59.123456,-838:59:59.000000,1e-300,,""\r\n',
    );
  });

  it('quotes separators, quotes, line breaks and edge spaces', () => {
    const t = (v: string): CellValue => ({ t: 'text', v });
    expect(csvRow([t('a,b'), t('say "hi"'), t('l1\nl2'), t(' pad'), t('Grüße 🪨')])).toBe(
      '"a,b","say ""hi""","l1\nl2"," pad",Grüße 🪨\r\n',
    );
    expect(csvHeader([col('id'), col('a,b'), col('')])).toBe('id,"a,b",\r\n');
  });

  it('streams in bounded chunks and never splits a surrogate pair', async () => {
    const wide = '🪨'.repeat(CHUNK_CHARS); // one row far over a chunk
    const rows: CellValue[][] = [[{ t: 'text', v: 'x' }], [{ t: 'text', v: wide }]];
    const source: RowSource = { columns: [col('v')], count: 2, rowAt: (i) => rows[i] };
    const chunks: string[] = [];
    const result = await writeCsv(source, async (c) => void chunks.push(c));
    expect(result).toEqual({ rows: 2, partialCells: 0 });
    expect(chunks.every((c) => c.length <= CHUNK_CHARS)).toBe(true);
    expect(chunks.every((c) => !/[\ud800-\udbff]$/.test(c))).toBe(true);
    expect(chunks.join('')).toBe(`v\r\nx\r\n${wide}\r\n`);
  });
});

describe('TSV', () => {
  it('copies raw values tab-separated, NULL as NULL, quoting tabs and line breaks', () => {
    expect(
      toTsv([
        [{ t: 'decimal', v: '1.10' }, { t: 'null' }, { t: 'text', v: '' }],
        [
          { t: 'text', v: 'a\tb' },
          { t: 'text', v: 'q"' },
          { t: 'int', v: 7 },
        ],
      ]),
    ).toBe('1.10\tNULL\t\n"a\tb"\t"q"""\t7');
  });
});

describe('shared CSV vectors (B28: the Rust writer reads the same file)', () => {
  it('writes every vector row and header exactly', () => {
    for (const { cells, line } of vectors.rows) {
      expect(csvRow(cells as CellValue[])).toBe(line);
    }
    for (const { names, line } of vectors.headers) {
      expect(csvHeader(names.map((n) => col(n)))).toBe(line);
    }
  });
});

