//! Single-statement guard for user SQL (B13, D022). The driver enables
//! `CLIENT_MULTI_STATEMENTS` (D007), so the backend refuses anything but one statement
//! even if the WebView's own check (`statement-validator.ts`, D021) was bypassed.
//!
//! Same lexing as the frontend: `'…'`/`"…"` with backslash escapes and doubled quotes,
//! `` `…` `` with doubled backticks, `#` and `-- ` line comments (`--` only before
//! whitespace, a control character or the end), and non-nesting `/* … */`. Keep the two
//! implementations in step; their tests share the same cases.

use crate::errors::AppError;

/// Why the text is not exactly one statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatementError {
    Empty,
    Multiple,
    Unterminated,
    Delimiter,
}

impl From<StatementError> for AppError {
    fn from(err: StatementError) -> Self {
        let (reason, message) = match err {
            StatementError::Empty => ("empty_statement", "There is no statement to run"),
            StatementError::Multiple => (
                "multiple_statements",
                "Only one statement can run at a time",
            ),
            StatementError::Unterminated => (
                "unterminated_statement",
                "A quoted string, name or comment is not closed",
            ),
            StatementError::Delimiter => (
                "delimiter_statement",
                "DELIMITER is a mysql client command, not SQL",
            ),
        };
        AppError::validation(reason, message)
    }
}

/// Returns the single statement in `sql`, without its terminating `;` and anything
/// after it (leading comments are kept).
pub fn single_statement(sql: &str) -> Result<&str, StatementError> {
    let b = sql.as_bytes();
    let n = b.len();
    // (start, end) of each statement: first token byte, terminator byte or end.
    let mut segments: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    let mut i = 0;
    while i < n {
        let c = b[i];
        let next = b.get(i + 1).copied();
        if c == b'#' || (c == b'-' && next == Some(b'-') && b.get(i + 2).is_none_or(|&c| c <= b' '))
        {
            i = memchr(b'\n', &b[i..]).map_or(n, |off| i + off + 1);
            continue;
        }
        if c == b'/' && next == Some(b'*') {
            let close = find(&b[i + 2..], b"*/").ok_or(StatementError::Unterminated)?;
            if start.is_none() && matches!(b.get(i + 2), Some(b'!' | b'+')) {
                start = Some(i);
            }
            i += 2 + close + 2;
            continue;
        }
        if c == b';' {
            if let Some(s) = start.take() {
                segments.push((s, i));
            }
            i += 1;
            continue;
        }
        if c.is_ascii_whitespace() || c == 0x0b {
            i += 1;
            continue;
        }
        start.get_or_insert(i);
        if matches!(c, b'\'' | b'"' | b'`') {
            i = closing_quote(b, i).ok_or(StatementError::Unterminated)? + 1;
            continue;
        }
        i += 1;
    }
    if let Some(s) = start {
        segments.push((s, n));
    }
    if segments.iter().any(|&(s, e)| is_delimiter(&sql[s..e])) {
        return Err(StatementError::Delimiter);
    }
    match segments.as_slice() {
        [] => Err(StatementError::Empty),
        [(_, end)] => Ok(sql[..*end].trim()),
        _ => Err(StatementError::Multiple),
    }
}

/// The statement's first keyword (upper-cased), after leading whitespace and comments;
/// `None` if it starts with something else (a quote, a parenthesis…). Used to notice a
/// typed `USE`, which changes the session's schema (B21).
pub fn leading_keyword(sql: &str) -> Option<String> {
    let b = sql.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        if c.is_ascii_whitespace() || c == 0x0b {
            i += 1;
        } else if c == b'#' || (c == b'-' && b.get(i + 1) == Some(&b'-')) {
            i = memchr(b'\n', &b[i..]).map_or(b.len(), |off| i + off + 1);
        } else if c == b'/' && b.get(i + 1) == Some(&b'*') {
            i = find(&b[i + 2..], b"*/").map_or(b.len(), |close| i + 2 + close + 2);
        } else {
            break;
        }
    }
    let word: String = sql[i..]
        .chars()
        .take_while(|c| c.is_ascii_alphabetic() || *c == '_')
        .collect();
    (!word.is_empty()).then(|| word.to_ascii_uppercase())
}

/// A MySQL identifier in backticks, with any backtick inside doubled.
pub fn quote_identifier(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

fn closing_quote(b: &[u8], open: usize) -> Option<usize> {
    let q = b[open];
    let mut i = open + 1;
    while i < b.len() {
        let c = b[i];
        if c == b'\\' && q != b'`' {
            i += 2;
            continue;
        }
        if c == q {
            if b.get(i + 1) != Some(&q) {
                return Some(i);
            }
            i += 1; // Doubled quote: an escaped quote character.
        }
        i += 1;
    }
    None
}

fn is_delimiter(segment: &str) -> bool {
    let word = segment
        .split(|c: char| c.is_ascii_whitespace())
        .next()
        .unwrap_or("");
    word.eq_ignore_ascii_case("delimiter")
}

fn memchr(needle: u8, hay: &[u8]) -> Option<usize> {
    hay.iter().position(|&c| c == needle)
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::StatementError::*;
    use super::*;

    #[test]
    fn finds_the_leading_keyword_past_comments() {
        assert_eq!(leading_keyword("use app").as_deref(), Some("USE"));
        assert_eq!(
            leading_keyword("  -- hi\n/* x */ # y\n  Use `a``b`").as_deref(),
            Some("USE")
        );
        assert_eq!(leading_keyword("SELECT 1").as_deref(), Some("SELECT"));
        assert_eq!(leading_keyword("(SELECT 1)"), None);
        assert_eq!(leading_keyword("   "), None);
        assert_eq!(leading_keyword("user_var = 1").as_deref(), Some("USER_VAR"));
    }

    #[test]
    fn quotes_identifiers() {
        assert_eq!(quote_identifier("app"), "`app`");
        assert_eq!(quote_identifier("a`b"), "`a``b`");
        assert_eq!(quote_identifier("x; DROP"), "`x; DROP`");
    }

    #[test]
    fn accepts_one_statement_and_strips_the_terminator() {
        assert_eq!(single_statement("SELECT 1"), Ok("SELECT 1"));
        assert_eq!(single_statement("  SELECT 1 ;  \n"), Ok("SELECT 1"));
        assert_eq!(single_statement("SELECT 1;;"), Ok("SELECT 1"));
        assert_eq!(
            single_statement("SELECT 1; -- done\n# also\n/* and */"),
            Ok("SELECT 1")
        );
        assert_eq!(
            single_statement("-- note\nSELECT 1;"),
            Ok("-- note\nSELECT 1")
        );
    }

    #[test]
    fn semicolons_inside_quotes_and_comments_do_not_split() {
        for sql in [
            "SELECT 'a;b'",
            "SELECT \"a;b\"",
            "SELECT `odd;name` FROM t",
            "SELECT 'it''s; fine'",
            "SELECT 'back\\'slash;'",
            "SELECT 'ends with \\\\'",
            "SELECT `a``;b`",
            "SELECT 1 -- x; y",
            "SELECT 1 # x; y",
            "SELECT /* ; */ 1",
            "SELECT 'é;✓'",
        ] {
            assert_eq!(single_statement(sql), Ok(sql), "{sql}");
        }
    }

    #[test]
    fn rejects_everything_else() {
        assert_eq!(single_statement("SELECT 1; SELECT 2"), Err(Multiple));
        assert_eq!(single_statement("SELECT 5--1; SELECT 2"), Err(Multiple));
        assert_eq!(
            single_statement("SELECT 1; /*!40101 SET NAMES utf8 */"),
            Err(Multiple)
        );
        for sql in ["", " \n", ";", "-- only\n", "/* x */ ; # y"] {
            assert_eq!(single_statement(sql), Err(Empty), "{sql:?}");
        }
        for sql in [
            "SELECT 'abc",
            "SELECT `a",
            "SELECT 1 /* open",
            "SELECT 'a\\'",
        ] {
            assert_eq!(single_statement(sql), Err(Unterminated), "{sql:?}");
        }
        assert_eq!(
            single_statement("DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END$$"),
            Err(Delimiter)
        );
        assert_eq!(
            single_statement("SELECT delimiter FROM t"),
            Ok("SELECT delimiter FROM t")
        );
    }

    #[test]
    fn rejection_maps_to_a_validation_error() {
        let e = AppError::from(Multiple);
        assert_eq!(e.reason, Some("multiple_statements"));
    }
}
