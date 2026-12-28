use super::{AgentSource, Channel, Connection, ContextPreview, Db, OptionalExtension, StreamEvent};
use rusqlite::params;
use serde::Serialize;
use serde_json::Value;

pub(super) const POST_LIMIT: usize = 3;

#[derive(Serialize)]
pub(super) struct Snapshot {
    attempt_id: i64,
    seq: i64,
    status: String,
    text: String,
    post_count: usize,
    steps: Vec<Step>,
}

#[derive(Serialize)]
struct Step {
    step_id: String,
    tool: String,
    status: String,
    result: Option<Value>,
}

pub(super) fn snapshot(
    db: &Connection,
    id: i64,
    after: Option<i64>,
) -> rusqlite::Result<Option<Snapshot>> {
    let run = db.query_row("SELECT a.last_seq,a.status,m.content,a.post_count FROM attempts a JOIN messages m ON m.id=a.assistant_id
        WHERE a.id=?1 AND a.agent_contract IS NOT NULL AND (?2 IS NULL OR a.last_seq>?2)", params![id, after], |row| {
        Ok(Snapshot { attempt_id: id, seq: row.get(0)?, status: row.get(1)?, text: row.get(2)?, post_count: row.get(3)?, steps: vec![] })
    }).optional()?;
    let Some(mut run) = run else { return Ok(None) };
    let mut query = db.prepare(
        "SELECT step_id,tool,status,result FROM agent_run_steps WHERE attempt_id=?1 ORDER BY rowid",
    )?;
    run.steps = query
        .query_map([id], |row| {
            let json: Option<String> = row.get(3)?;
            Ok(Step {
                step_id: row.get(0)?,
                tool: row.get(1)?,
                status: row.get(2)?,
                result: json
                    .map(|v| serde_json::from_str(&v).map_err(|_| rusqlite::Error::InvalidQuery))
                    .transpose()?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(run))
}

pub(super) fn record_post(
    db: &Db,
    id: i64,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<bool, String> {
    let connection = db.lock().map_err(|_| "DATABASE_ERROR")?;
    if cancel.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(false);
    }
    let changed = connection
        .execute(
            "UPDATE attempts SET post_count=post_count+1 WHERE id=?1 AND post_count<?2",
            params![id, POST_LIMIT],
        )
        .map_err(|_| "DATABASE_ERROR")?;
    if changed != 1 {
        return Err("TOOL_LOOP_LIMIT".into());
    }
    Ok(true)
}

pub(super) enum Progress<'a> {
    Start,
    StepStart(&'a str, &'a str),
    StepEnd(&'a str, &'a str, &'a Value, Vec<String>, Vec<AgentSource>),
}

pub(super) fn progress(
    db: &Db,
    id: i64,
    seq: &mut i64,
    change: Progress<'_>,
    channel: &Channel<StreamEvent>,
) -> Result<(), String> {
    let conn = db.lock().map_err(|_| "DATABASE_ERROR")?;
    let tx = conn.unchecked_transaction().map_err(|_| "DATABASE_ERROR")?;
    let (kind, step_id, tool) = match change {
        Progress::Start => ("run_start", None, None),
        Progress::StepStart(step, tool) => {
            let changed = tx.execute("INSERT INTO agent_run_steps(attempt_id,step_id,tool,status) VALUES(?1,?2,?3,'running')
                ON CONFLICT(attempt_id,step_id) DO NOTHING", params![id,step,tool]).map_err(|_| "DATABASE_ERROR")?;
            if changed == 0 {
                return Err("DUPLICATE_TOOL_CALL".into());
            }
            ("step_start", Some(step), Some(tool))
        }
        Progress::StepEnd(step, tool, result, files, sources) => {
            if !files.is_empty() || !sources.is_empty() {
                save_sources(&tx, id, files, sources)?;
            }
            tx.execute("UPDATE agent_run_steps SET status='completed',result=?1 WHERE attempt_id=?2 AND step_id=?3",
                params![result.to_string(),id,step]).map_err(|_| "DATABASE_ERROR")?;
            ("step_end", Some(step), Some(tool))
        }
    };
    let next = *seq + 1;
    tx.execute(
        "UPDATE attempts SET last_seq=?1 WHERE id=?2",
        params![next, id],
    )
    .map_err(|_| "DATABASE_ERROR")?;
    tx.commit().map_err(|_| "DATABASE_ERROR")?;
    drop(conn);
    *seq = next;
    let _ = channel.send(StreamEvent::Agent {
        attempt_id: id,
        seq: next,
        kind,
        step_id: step_id.map(str::to_owned),
        tool: tool.map(str::to_owned),
    });
    Ok(())
}

pub(super) fn save_sources(
    db: &Connection,
    id: i64,
    files: Vec<String>,
    sources: Vec<AgentSource>,
) -> Result<(), String> {
    let json: String = db
        .query_row(
            "SELECT context_json FROM attempts WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .map_err(|_| "DATABASE_ERROR")?;
    let mut context: ContextPreview = serde_json::from_str(&json).map_err(|_| "DATABASE_ERROR")?;
    context.agent_sources.extend(sources);
    for file in files {
        if !context.agent_files_read.contains(&file) {
            context.agent_files_read.push(file)
        }
    }
    let json = serde_json::to_string(&context).map_err(|_| "DATABASE_ERROR")?;
    db.execute(
        "UPDATE attempts SET context_json=?1 WHERE id=?2",
        params![json, id],
    )
    .map_err(|_| "DATABASE_ERROR")?;
    Ok(())
}

pub(super) fn execute(
    db: &Db,
    attempt_id: i64,
    step_id: &str,
    tool: &str,
    arguments: &str,
    cancel: &std::sync::atomic::AtomicBool,
    excerpts: &mut super::agent_excerpt::Sources,
    project_search_enabled: bool,
    request: Option<&super::CheckedRequest>,
    seq: &mut i64,
    channel: &Channel<StreamEvent>,
) -> Result<Option<Value>, String> {
    use std::sync::atomic::Ordering;
    if cancel.load(Ordering::SeqCst) {
        return Ok(None);
    }
    progress(
        db,
        attempt_id,
        seq,
        Progress::StepStart(step_id, tool),
        channel,
    )?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(None);
    }
    let (result, files, sources) = match tool {
        "calculate" => (super::run_calculator_tool(arguments)?, vec![], vec![]),
        "search_project" if project_search_enabled => {
            let connection = db.lock().map_err(|_| "DATABASE_ERROR")?;
            excerpts.search(
                &connection,
                attempt_id,
                arguments,
                request.and_then(|r| r.project_scope.as_ref()),
                request.map(|r| r.materials.as_slice()).unwrap_or_default(),
            )?
        }
        "read_excerpt" if project_search_enabled => {
            let connection = db.lock().map_err(|_| "DATABASE_ERROR")?;
            excerpts.read(&connection, attempt_id, arguments)?
        }
        _ => return Err("UNKNOWN_TOOL".into()),
    };
    progress(
        db,
        attempt_id,
        seq,
        Progress::StepEnd(step_id, tool, &result, files, sources),
        channel,
    )?;
    Ok(Some(result))
}
