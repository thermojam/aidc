//! Explicitly invoked, paid provider-only probe using the isolated QA Keychain entry.
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

const SERVICE: &str = "com.nikitamensky.ai-desktop-client.workspace-nav-qa-20261130";
const MODEL: &str = "gpt-oss-20b";
const URL: &str = "https://simple-claw.ru/v1/chat/completions";

#[derive(Default)]
struct Call { id: String, name: String, arguments: String }
#[derive(Default)]
struct Reply { calls: BTreeMap<u64, Call>, text: String, done: bool, usage: Option<Value> }

fn event(reply: &mut Reply, data: &str) -> Result<(), &'static str> {
    if data.trim() == "[DONE]" { reply.done = true; return Ok(()); }
    let value: Value = serde_json::from_str(data).map_err(|_| "invalid_event")?;
    if let Some(usage) = value.get("usage").filter(|v| !v.is_null()) { reply.usage = Some(usage.clone()); }
    let delta = &value["choices"][0]["delta"];
    if let Some(text) = delta["content"].as_str() { reply.text.push_str(text); }
    if let Some(calls) = delta["tool_calls"].as_array() {
        for call in calls {
            let index = call["index"].as_u64().ok_or("missing_call_index")?;
            let pending = reply.calls.entry(index).or_default();
            if let Some(id) = call["id"].as_str() { pending.id.push_str(id); }
            if let Some(name) = call["function"]["name"].as_str() { pending.name.push_str(name); }
            if let Some(args) = call["function"]["arguments"].as_str() { pending.arguments.push_str(args); }
        }
    }
    Ok(())
}

fn next_event(pending: &mut Vec<u8>) -> Option<Vec<u8>> {
    let (end, size) = pending.windows(2).position(|bytes| bytes == b"\n\n").map(|end| (end, 2))
        .into_iter().chain(pending.windows(4).position(|bytes| bytes == b"\r\n\r\n").map(|end| (end, 4)))
        .min_by_key(|(end, _)| *end)?;
    Some(pending.drain(..end + size).collect())
}

fn tools() -> Value {
    json!([
        {"type":"function","function":{"name":"search_project","description":"Search the synthetic project for a marker.","parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"],"additionalProperties":false}}},
        {"type":"function","function":{"name":"read_excerpt","description":"Read additional lines for a search result source_ref.","parameters":{"type":"object","properties":{"source_ref":{"type":"string"},"first_line":{"type":"integer"},"max_lines":{"type":"integer"}},"required":["source_ref","first_line","max_lines"],"additionalProperties":false}}}
    ])
}

async fn run() -> Result<(), String> {
    let entry = keyring::Entry::new(SERVICE, "simpleclaw").map_err(|_| "keychain_entry".to_string())?;
    let key = entry.get_password().map_err(|_| "isolated_key_missing_or_inaccessible".to_string())?;
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(8)).read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|_| "client".to_string())?;
    let mut messages = vec![json!({"role":"user","content":"Найди в проекте маркер ВЫПУСК-17 с помощью search_project. Затем обязательно вызови read_excerpt по source_ref, прочитай строки начиная с 41 и скажи указанный там дедлайн. Не угадывай ответ и не вызывай несколько инструментов одновременно."})];
    for turn in 0..3 {
        let mut payload = json!({"model":MODEL,"messages":messages,"max_tokens":1024,"stream":true});
        if turn < 2 { payload["tools"] = tools(); payload["tool_choice"] = json!("auto"); }
        eprintln!("POST {} из 3", turn + 1);
        let mut response = client.post(URL).bearer_auth(&key).json(&payload).send().await.map_err(|_| "network_result_unknown".to_string())?;
        let status = response.status().as_u16();
        eprintln!("HTTP {status}");
        if status != 200 { return Err(format!("http_{status}")); }
        let mut pending = Vec::new();
        let mut reply = Reply::default();
        while let Some(chunk) = response.chunk().await.map_err(|_| "stream_interrupted".to_string())? {
            pending.extend_from_slice(&chunk);
            if pending.len() > 1024 * 1024 { return Err("event_too_large".into()); }
            while let Some(bytes) = next_event(&mut pending) {
                let text = std::str::from_utf8(&bytes).map_err(|_| "invalid_utf8")?;
                for line in text.lines().filter_map(|line| line.strip_prefix("data:")) { event(&mut reply, line.trim()).map_err(str::to_owned)?; }
            }
        }
        if !reply.done { return Err("stream_missing_done".into()); }
        if let Some(usage) = &reply.usage { eprintln!("usage: {usage}"); }
        if turn == 2 {
            println!("final_answer={:?}; unexpected_calls={}", reply.text, reply.calls.len());
            return if !reply.text.trim().is_empty() && reply.calls.is_empty() { Ok(()) } else { Err("missing_final_answer_or_unexpected_call".into()) };
        }
        if reply.calls.len() != 1 { return Err(format!("turn_{}_tool_count_{}", turn + 1, reply.calls.len())); }
        let call = reply.calls.into_values().next().unwrap();
        if call.id.is_empty() { return Err("missing_call_id".into()); }
        let args: Value = serde_json::from_str(&call.arguments).map_err(|_| "invalid_tool_arguments")?;
        let result = match turn {
            0 if call.name == "search_project" && args["query"].as_str().is_some_and(|q| q.contains("ВЫПУСК-17")) =>
                json!({"source_ref":"ref-test-17","line":12,"excerpt":"ВЫПУСК-17 — план выпуска. Подробности ниже."}),
            1 if call.name == "read_excerpt" && args["source_ref"] == "ref-test-17" && args["first_line"].as_i64().is_some_and(|n| n <= 45) && args["max_lines"].as_i64().is_some_and(|n| (1..=80).contains(&n)) =>
                json!({"source_ref":"ref-test-17","first_line":41,"last_line":45,"text":"Дедлайн: 17 декабря 2026 года.","truncated":false}),
            _ => return Err(format!("unexpected_tool_or_arguments_turn_{}", turn + 1)),
        };
        println!("tool_{}={} result_returned=true", turn + 1, call.name);
        messages.push(json!({"role":"assistant","content":null,"tool_calls":[{"id":call.id,"type":"function","function":{"name":call.name,"arguments":call.arguments}}]}));
        messages.push(json!({"role":"tool","tool_call_id":call.id,"content":result.to_string()}));
    }
    Err("unreachable".into())
}

fn main() {
    if std::env::args().nth(1).as_deref() != Some("--live") {
        eprintln!("Requires --live: sends up to three paid requests using the isolated QA Keychain entry.");
        std::process::exit(2);
    }
    if let Err(error) = tauri::async_runtime::block_on(run()) { eprintln!("probe_failed={error}"); std::process::exit(1); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separates_lf_and_crlf_events_across_chunks() {
        let mut pending = b"data: one\r\n\r".to_vec();
        assert!(next_event(&mut pending).is_none());
        pending.extend_from_slice(b"\ndata: two\n\n");
        assert_eq!(next_event(&mut pending).unwrap(), b"data: one\r\n\r\n");
        assert_eq!(next_event(&mut pending).unwrap(), b"data: two\n\n");
        assert!(pending.is_empty());
    }
    #[test]
    fn joins_streamed_tool_call_fragments_and_done() {
        let mut reply = Reply::default();
        event(&mut reply, r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call1","function":{"name":"search_","arguments":"{\"query\":"}}]}}]}"#).unwrap();
        event(&mut reply, r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"project","arguments":"\"ВЫПУСК-17\"}"}}]}}]}"#).unwrap();
        event(&mut reply, "[DONE]").unwrap();
        let call = &reply.calls[&0];
        assert_eq!(call.name, "search_project");
        assert_eq!(serde_json::from_str::<Value>(&call.arguments).unwrap()["query"], "ВЫПУСК-17");
        assert!(reply.done);
    }
}
