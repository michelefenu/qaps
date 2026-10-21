/**
 * Mirrors `db::value_codec` in src-tauri. Values stay in their server representation;
 * never convert `bigIntStr`/`decimal` to `number` or temporal values to `Date` for storage.
 */
export type CellValue =
  | { t: 'null' }
  | { t: 'int'; v: number }
  | { t: 'bigIntStr'; v: string }
  | { t: 'decimal'; v: string }
  | { t: 'float'; v: string }
  | { t: 'text'; v: string }
  | { t: 'date'; v: string }
  | { t: 'dateTime'; v: { raw: string; precision: number } }
  | { t: 'time'; v: { raw: string; precision: number } }
  | { t: 'bit'; v: string }
  | { t: 'json'; v: string }
  | { t: 'binary'; v: { len: number; preview: string } }
  | { t: 'truncated'; v: { bytes: number; preview: string } };

export type ColumnKind =
  | 'integer'
  | 'decimal'
  | 'float'
  | 'date'
  | 'dateTime'
  | 'time'
  | 'year'
  | 'bit'
  | 'json'
  | 'text'
  | 'binary';

export interface ColumnInfo {
  name: string;
  table: string;
  schema: string;
  dbType: string;
  kind: ColumnKind;
  unsigned: boolean;
  nullable: boolean;
  decimals: number;
  length: number;
}
