import { checkStatement, describeStatementCheck, StatementCheck } from './statement-validator';

const single = (sql: string): StatementCheck => ({ kind: 'single', sql });

describe('checkStatement', () => {
  it('accepts one statement with or without a terminator', () => {
    expect(checkStatement('SELECT 1')).toEqual(single('SELECT 1'));
    expect(checkStatement('  SELECT 1 ;  \n')).toEqual(single('SELECT 1'));
    expect(checkStatement('SELECT 1;;')).toEqual(single('SELECT 1'));
    expect(checkStatement(';\n;SELECT 1')).toEqual(single(';\n;SELECT 1'));
  });

  it('drops comments after the terminator and keeps leading ones', () => {
    expect(checkStatement('SELECT 1; -- done\n# also\n/* and */')).toEqual(single('SELECT 1'));
    expect(checkStatement('-- note\nSELECT 1;')).toEqual(single('-- note\nSELECT 1'));
    expect(checkStatement('SELECT 1 -- trailing')).toEqual(single('SELECT 1 -- trailing'));
  });

  it('ignores semicolons inside strings, identifiers and comments', () => {
    const cases = [
      "SELECT 'a;b'",
      'SELECT "a;b"',
      'SELECT `odd;name` FROM t',
      "SELECT 'it''s; fine'",
      "SELECT 'back\\'slash;'",
      "SELECT 'ends with \\\\'",
      'SELECT `a``;b`',
      'SELECT 1 -- x; y\n',
      'SELECT 1 # x; y\n',
      'SELECT /* ; */ 1',
      'SELECT 1 /* multi\nline; */',
      'SELECT "x\\";"',
    ];
    for (const sql of cases) expect(checkStatement(sql)).toEqual(single(sql.trim()));
  });

  it('only treats -- followed by whitespace as a comment', () => {
    // MySQL reads `5--1` as 5 - (-1); the `;` after it is a real terminator.
    expect(checkStatement('SELECT 5--1; SELECT 2')).toMatchObject({ kind: 'multiple', count: 2 });
    expect(checkStatement('SELECT 5 --\tx; SELECT 2')).toEqual(single('SELECT 5 --\tx; SELECT 2'));
    expect(checkStatement('SELECT 1 --')).toEqual(single('SELECT 1 --'));
  });

  it('rejects several statements and points at the second', () => {
    expect(checkStatement('SELECT 1; SELECT 2')).toEqual({
      kind: 'multiple',
      count: 2,
      secondLine: 1,
    });
    expect(checkStatement('SELECT 1;\n\n-- next\nUPDATE t SET a = 1;\nDELETE FROM t')).toEqual({
      kind: 'multiple',
      count: 3,
      secondLine: 4,
    });
    expect(checkStatement("INSERT INTO t VALUES ('a;');\nSELECT 1", 10)).toMatchObject({
      secondLine: 11,
    });
  });

  it('treats executable and hint comments as statement text', () => {
    expect(checkStatement('SELECT 1; /*!40101 SET NAMES utf8 */')).toMatchObject({
      kind: 'multiple',
      count: 2,
    });
    expect(checkStatement('/*+ MAX_EXECUTION_TIME(1000) */ SELECT 1')).toEqual(
      single('/*+ MAX_EXECUTION_TIME(1000) */ SELECT 1'),
    );
  });

  it('reports text with nothing to run', () => {
    for (const sql of ['', '   \n\t', ';', '-- only\n', '/* x */ ; # y']) {
      expect(checkStatement(sql)).toEqual({ kind: 'empty' });
    }
  });

  it('reports unterminated strings, identifiers and comments with their line', () => {
    expect(checkStatement("SELECT 1;\nSELECT 'abc; SELECT 2")).toEqual({
      kind: 'unterminated',
      token: 'string',
      line: 2,
    });
    expect(checkStatement("SELECT 'a\\'")).toMatchObject({ token: 'string' });
    expect(checkStatement('SELECT `a')).toMatchObject({ token: 'identifier', line: 1 });
    expect(checkStatement('SELECT 1 /* open', 5)).toEqual({
      kind: 'unterminated',
      token: 'comment',
      line: 5,
    });
  });

  it('rejects mysql-client DELIMITER scripts', () => {
    const script =
      'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END$$\nDELIMITER ;\nCALL p()';
    expect(checkStatement(script)).toEqual({ kind: 'delimiter', line: 1 });
    expect(checkStatement('-- x\ndelimiter //')).toEqual({ kind: 'delimiter', line: 2 });
    // Only the leading keyword counts.
    expect(checkStatement('SELECT delimiter FROM t')).toEqual(single('SELECT delimiter FROM t'));
    expect(checkStatement('SELECT 1 AS delimiters')).toMatchObject({ kind: 'single' });
  });

  it('handles CRLF line endings', () => {
    expect(checkStatement('SELECT 1;\r\n-- c\r\nSELECT 2')).toMatchObject({ secondLine: 3 });
  });
});

describe('describeStatementCheck', () => {
  it('gives actionable wording that says nothing was sent', () => {
    const multi = describeStatementCheck({ kind: 'multiple', count: 3, secondLine: 4 });
    expect(multi.title).toContain('3 statements');
    expect(multi.detail).toContain('line 4');
    expect(multi.detail).toContain('Select the statement');
    expect(multi.detail).toContain('Nothing was sent');
    expect(describeStatementCheck({ kind: 'empty' }).title).toBe('Nothing to run');
    expect(
      describeStatementCheck({ kind: 'unterminated', token: 'identifier', line: 2 }).detail,
    ).toContain('line 2');
    expect(describeStatementCheck({ kind: 'delimiter', line: 1 }).title).toContain('DELIMITER');
  });
});
