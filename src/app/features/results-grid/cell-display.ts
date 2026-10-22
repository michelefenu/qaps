import { CellValue } from '../../core/ipc/cell-value';

/**
 * Display text for a cell. Formatting is view-only: copy/export use the original
 * `CellValue`, so nothing here may round, reformat dates or drop digits.
 */
export function cellText(cell: CellValue): string {
  switch (cell.t) {
    case 'null':
      return 'NULL';
    case 'int':
      return String(cell.v);
    case 'dateTime':
    case 'time':
      return cell.v.raw;
    case 'binary':
      return cell.v.len === 0
        ? '0x'
        : `0x${cell.v.preview}${cell.v.len * 2 > cell.v.preview.length ? '…' : ''}`;
    case 'truncated':
      return `${cell.v.preview}…`;
    default:
      return cell.v;
  }
}

/** CSS classes that make NULL, empty strings and partial values visually distinct. */
export function cellClasses(cell: CellValue): string[] {
  switch (cell.t) {
    case 'null':
      return ['cell-null'];
    case 'text':
      return cell.v === '' ? ['cell-empty'] : [];
    case 'int':
    case 'bigIntStr':
    case 'decimal':
    case 'float':
      return ['cell-number'];
    case 'binary':
    case 'truncated':
      return ['cell-partial'];
    default:
      return [];
  }
}

/**
 * The value as the server sent it, for copy and export. `null` is SQL NULL, kept
 * apart from the empty string. Binary and truncated cells only carry a preview in the
 * grid; `isPartial` tells callers so they can say so.
 */
export function cellRaw(cell: CellValue): string | null {
  switch (cell.t) {
    case 'null':
      return null;
    case 'int':
      return String(cell.v);
    case 'dateTime':
    case 'time':
      return cell.v.raw;
    case 'binary':
      return `0x${cell.v.preview}`;
    case 'truncated':
      return cell.v.preview;
    default:
      return cell.v;
  }
}

/** The grid holds only a preview of this value (binary data, text over 8 KiB). */
export function isPartial(cell: CellValue): boolean {
  return cell.t === 'truncated' || (cell.t === 'binary' && cell.v.len * 2 > cell.v.preview.length);
}
