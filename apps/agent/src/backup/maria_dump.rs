use super::{BackupError, Result};
use std::io::{BufRead, Read, Write};

// MariaDB 11.8 emits SHOW CREATE routine headers after changing its client
// delimiter. Views and triggers use versioned comments for the definer.
pub(super) fn scope_definers(mut input: impl BufRead, mut output: impl Write) -> Result<()> {
    let mut chunk = Vec::with_capacity(8192);
    let mut line_start = true;
    let mut delimited_header = false;
    let mut in_definition = false;
    let mut view_header = false;
    loop {
        chunk.clear();
        if input
            .by_ref()
            .take(8192)
            .read_until(b'\n', &mut chunk)
            .map_err(|_| BackupError::Storage)?
            == 0
        {
            return Ok(());
        }
        let mut account = None;
        let mut event_status = None;
        if line_start {
            if delimited_header {
                if chunk.starts_with(b"/*!50106 CREATE") {
                    let clause = account_clause(
                        &chunk,
                        b"/*!50106 CREATE*/ /*!50117 DEFINER=",
                        &[b"*/ /*!50106 EVENT ", b" */ /*!50106 EVENT "],
                    )
                    .ok_or(BackupError::Integrity)?;
                    event_status = Some(event_status_range(&chunk, clause.1)?);
                    account = Some(clause);
                }
                account = account.or_else(|| {
                    account_clause(&chunk, b"CREATE DEFINER=", &[b" PROCEDURE ", b" FUNCTION "])
                });
                for prefix in [
                    b"/*!50003 CREATE*/ /*!50017 DEFINER=".as_slice(),
                    b"/*!50003 CREATE */ /*!50017 DEFINER=",
                ] {
                    account = account.or_else(|| {
                        account_clause(
                            &chunk,
                            prefix,
                            &[b"*/ /*!50003 TRIGGER ", b" */ /*!50003 TRIGGER "],
                        )
                    });
                }
            }
            if !in_definition && view_header {
                account = account_clause(&chunk, b"/*!50013 DEFINER=", &[b" SQL SECURITY "]);
            }
            delimited_header = !in_definition && chunk == b"DELIMITER ;;\n";
            if delimited_header {
                in_definition = true;
            } else if chunk == b"DELIMITER ;\n" {
                in_definition = false;
            }
            view_header = !in_definition && chunk.starts_with(b"/*!50001 CREATE ALGORITHM=");
        }
        if let Some((start, end)) = account {
            output
                .write_all(&chunk[..start])
                .map_err(|_| BackupError::Storage)?;
            output
                .write_all(b"CURRENT_USER")
                .map_err(|_| BackupError::Storage)?;
            if let Some((status, tail)) = event_status {
                output
                    .write_all(&chunk[end..status])
                    .map_err(|_| BackupError::Storage)?;
                output
                    .write_all(b"DISABLE")
                    .map_err(|_| BackupError::Storage)?;
                output
                    .write_all(&chunk[tail..])
                    .map_err(|_| BackupError::Storage)?;
            } else {
                output
                    .write_all(&chunk[end..])
                    .map_err(|_| BackupError::Storage)?;
            }
        } else {
            output.write_all(&chunk).map_err(|_| BackupError::Storage)?;
        }
        line_start = chunk.ends_with(b"\n");
    }
}

fn event_status_range(line: &[u8], account_end: usize) -> Result<(usize, usize)> {
    let tail = &line[account_end..];
    let event = tail
        .strip_prefix(b"*/ /*!50106 EVENT ")
        .or_else(|| tail.strip_prefix(b" */ /*!50106 EVENT "))
        .ok_or(BackupError::Integrity)?;
    let name_end = quoted_identifier(event).ok_or(BackupError::Integrity)?;
    let schedule = event[name_end..]
        .strip_prefix(b" ON SCHEDULE ")
        .ok_or(BackupError::Integrity)?;
    const COMPLETION: &[u8] = b" ON COMPLETION ";
    let completion = schedule
        .windows(COMPLETION.len())
        .position(|part| part == COMPLETION)
        .ok_or(BackupError::Integrity)?;
    let after_completion = &schedule[completion + COMPLETION.len()..];
    let status = after_completion
        .strip_prefix(b"NOT PRESERVE ")
        .or_else(|| after_completion.strip_prefix(b"PRESERVE "))
        .ok_or(BackupError::Integrity)?;
    let status_length = [b"DISABLE ON SLAVE".as_slice(), b"DISABLE", b"ENABLE"]
        .iter()
        .find_map(|keyword| {
            let tail = status.strip_prefix(*keyword)?;
            (tail.starts_with(b" COMMENT ") || tail.starts_with(b" DO ")).then_some(keyword.len())
        })
        .ok_or(BackupError::Integrity)?;
    let start = line.len() - status.len();
    Ok((start, start + status_length))
}

fn account_clause(line: &[u8], prefix: &[u8], suffixes: &[&[u8]]) -> Option<(usize, usize)> {
    let account = line.strip_prefix(prefix)?;
    let user_end = quoted_identifier(account)?;
    let host = account.get(user_end..)?.strip_prefix(b"@")?;
    let host_end = quoted_identifier(host)?;
    let tail = &host[host_end..];
    suffixes
        .iter()
        .any(|suffix| tail.starts_with(suffix))
        .then_some((prefix.len(), prefix.len() + user_end + 1 + host_end))
}

fn quoted_identifier(input: &[u8]) -> Option<usize> {
    let mut cursor = 1;
    if input.first() != Some(&b'`') {
        return None;
    }
    while let Some(byte) = input.get(cursor) {
        cursor += 1;
        if *byte == b'`' {
            if input.get(cursor) != Some(&b'`') {
                return Some(cursor);
            }
            cursor += 1;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disables_an_archived_event_without_editing_its_body() {
        let input = b"DELIMITER ;;\n/*!50106 CREATE*/ /*!50117 DEFINER=`old`@`%`*/ /*!50106 EVENT `event` ON SCHEDULE EVERY 1 DAY ON COMPLETION PRESERVE ENABLE COMMENT ' ENABLE ' DO SELECT ' ENABLE ' \n*/ ;;\nDELIMITER ;\n";
        let mut output = Vec::new();
        scope_definers(input.as_slice(), &mut output).unwrap();
        let output = String::from_utf8(output).unwrap();
        assert!(output.contains("DEFINER=CURRENT_USER"));
        assert!(output.contains("PRESERVE DISABLE COMMENT ' ENABLE ' DO SELECT ' ENABLE '"));
    }

    #[test]
    fn rewrites_dump_headers_and_preserves_definer_text_in_insert_values() {
        let input = b"DELIMITER ;;\nCREATE DEFINER=`old``owner`@`%` PROCEDURE `proof`() SELECT 1\n;;\nDELIMITER ;\nINSERT INTO proof VALUES ('CREATE DEFINER=`old`@`%`');\nDELIMITER ;;\n/*!50003 CREATE*/ /*!50017 DEFINER=`old`@`%`*/ /*!50003 TRIGGER `proof` BEFORE INSERT ON t FOR EACH ROW SET @proof=1 */;;\nDELIMITER ;\n";
        let mut output = Vec::new();
        scope_definers(input.as_slice(), &mut output).unwrap();
        let output = String::from_utf8(output).unwrap();
        assert!(output.contains("CREATE DEFINER=CURRENT_USER PROCEDURE"));
        assert!(output.contains("DEFINER=CURRENT_USER*/ /*!50003 TRIGGER"));
        assert!(output.contains("VALUES ('CREATE DEFINER=`old`@`%`')"));
    }
}
