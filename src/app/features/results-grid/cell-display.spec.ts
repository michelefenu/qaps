import { cellClasses, cellText } from './cell-display';

describe('cellText', () => {
  it('keeps exact server representations', () => {
    expect(cellText({ t: 'bigIntStr', v: '18446744073709551615' })).toBe('18446744073709551615');
    expect(cellText({ t: 'decimal', v: '1.10' })).toBe('1.10');
    expect(
      cellText({ t: 'dateTime', v: { raw: '2024-02-29 23:59:59.123456', precision: 6 } }),
    ).toBe('2024-02-29 23:59:59.123456');
    expect(cellText({ t: 'time', v: { raw: '-838:59:59.000000', precision: 6 } })).toBe(
      '-838:59:59.000000',
    );
  });

  it('distinguishes NULL from empty text', () => {
    expect(cellText({ t: 'null' })).toBe('NULL');
    expect(cellText({ t: 'text', v: '' })).toBe('');
    expect(cellClasses({ t: 'null' })).toEqual(['cell-null']);
    expect(cellClasses({ t: 'text', v: '' })).toEqual(['cell-empty']);
    expect(cellText({ t: 'text', v: 'NULL' })).toBe('NULL');
    expect(cellClasses({ t: 'text', v: 'NULL' })).toEqual([]);
  });

  it('marks partial binary and truncated values', () => {
    expect(cellText({ t: 'binary', v: { len: 3, preview: '00FF10' } })).toBe('0x00FF10');
    expect(cellText({ t: 'binary', v: { len: 100, preview: 'AB'.repeat(32) } })).toBe(
      `0x${'AB'.repeat(32)}…`,
    );
    expect(cellText({ t: 'binary', v: { len: 0, preview: '' } })).toBe('0x');
    expect(cellText({ t: 'truncated', v: { bytes: 9000, preview: 'abc' } })).toBe('abc…');
  });
});
