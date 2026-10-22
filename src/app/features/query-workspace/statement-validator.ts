/**
 * Single-statement check before Run (B12, D021). The MVP runs one statement at a time
 * (PRODUCT_SPEC: no multi-statement scripts), and the driver would accept several
 * (D007), so anything else is rejected here, before any IPC.
 *
 * Lexing follows MySQL's defaults: `'…'` and `"…"` strings with backslash escapes and
 * doubled quotes, `` `…` `` identifiers with doubled backticks, `#` and `-- ` (dash dash
 * plus whitespace or end of text) line comments, and non-nesting `/* … *\/` comments,
 * including `/*! … *\/` and `/*+ … *\/`. `NO_BACKSLASH_ESCAPES` is not modelled.
 */
export type StatementCheck =
  /** `sql` is the statement without its terminating `;` and anything after it. */
  | { kind: 'single'; sql: string }
  /** Only whitespace and comments. */
  | { kind: 'empty' }
  /** `secondLine` is where the second statement starts. */
  | { kind: 'multiple'; count: number; secondLine: number }
  /** A string, quoted identifier or block comment that never closes. */
  | { kind: 'unterminated'; token: 'string' | 'identifier' | 'comment'; line: number }
  /** A mysql-client `DELIMITER` command, which is not SQL. */
  | { kind: 'delimiter'; line: number };

/** Statement spans: first token offset and terminator offset (or text length). */
interface Segment {
  start: number;
  end: number;
}

/**
 * Checks that `text` holds exactly one statement. `firstLine` is the editor line where
 * `text` starts (for a selection), so reported lines match the editor.
 */
export function checkStatement(text: string, firstLine = 1): StatementCheck {
  const segments: Segment[] = [];
  const lineAt = (offset: number) => firstLine + countNewlines(text, offset);
  let start = -1;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '#' || (c === '-' && next === '-' && isCommentSpace(text[i + 2]))) {
      const eol = text.indexOf('\n', i);
      i = eol === -1 ? n : eol + 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) return { kind: 'unterminated', token: 'comment', line: lineAt(i) };
      // Executable (`/*!`) and hint (`/*+`) comments are part of a statement.
      if (start === -1 && (text[i + 2] === '!' || text[i + 2] === '+')) start = i;
      i = close + 2;
      continue;
    }
    if (c === ';') {
      if (start !== -1) segments.push({ start, end: i });
      start = -1;
      i++;
      continue;
    }
    if (isSpace(c)) {
      i++;
      continue;
    }
    if (start === -1) start = i;
    if (c === "'" || c === '"' || c === '`') {
      const close = closingQuote(text, i);
      if (close === -1) {
        const token = c === '`' ? 'identifier' : 'string';
        return { kind: 'unterminated', token, line: lineAt(i) };
      }
      i = close + 1;
      continue;
    }
    i++;
  }
  if (start !== -1) segments.push({ start, end: n });

  const delimiter = segments.find((s) => /^delimiter(\s|$)/i.test(text.slice(s.start, s.end)));
  if (delimiter) return { kind: 'delimiter', line: lineAt(delimiter.start) };
  if (segments.length === 0) return { kind: 'empty' };
  if (segments.length > 1) {
    return { kind: 'multiple', count: segments.length, secondLine: lineAt(segments[1].start) };
  }
  // Keep leading comments (they may carry hints for the server); drop the terminator.
  return { kind: 'single', sql: text.slice(0, segments[0].end).trim() };
}

/** Index of the quote closing the one at `open`, or -1. */
function closingQuote(text: string, open: number): number {
  const q = text[open];
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && q !== '`') {
      i++;
    } else if (c === q) {
      if (text[i + 1] !== q) return i;
      i++; // Doubled quote: an escaped quote character.
    }
  }
  return -1;
}

function isSpace(c: string): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v';
}

/** MySQL treats `--` as a comment only when followed by whitespace, a control char or the end. */
function isCommentSpace(c: string | undefined): boolean {
  return c === undefined || c <= ' ';
}

function countNewlines(text: string, end: number): number {
  let count = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1)) count++;
  return count;
}

export interface StatementMessage {
  title: string;
  detail: string;
}

/** User-facing wording for every check result except `single`. */
export function describeStatementCheck(
  check: Exclude<StatementCheck, { kind: 'single' }>,
): StatementMessage {
  switch (check.kind) {
    case 'empty':
      return {
        title: 'Nothing to run',
        detail: 'The editor (or the selection) contains only whitespace and comments.',
      };
    case 'multiple':
      return {
        title: `${check.count} statements found; Threshold SQL runs one at a time`,
        detail:
          `Running scripts is not supported yet. Select the statement you want and press Run; ` +
          `the second statement starts on line ${check.secondLine}. Nothing was sent to the server.`,
      };
    case 'unterminated': {
      const what = {
        string: 'A quoted string',
        identifier: 'A backtick-quoted name',
        comment: 'A /* comment',
      }[check.token];
      return {
        title: `${what} is not closed`,
        detail: `${what} starting on line ${check.line} has no closing mark, so the statement's end can't be found. Nothing was sent to the server.`,
      };
    }
    case 'delimiter':
      return {
        title: 'DELIMITER is a mysql client command, not SQL',
        detail: `Line ${check.line} uses DELIMITER. Stored-routine scripts with custom delimiters are not supported; run each statement on its own. Nothing was sent to the server.`,
      };
  }
}
