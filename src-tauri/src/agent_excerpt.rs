//! Grants live for one run. History stores the returned text, so reopening it needs no file access.
use super::{decode_text, is_secret_attachment, supported_text_extension, AgentSource};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io::Read, path::Path};

const CHANGED: &str = "SOURCE_CHANGED";
const INVALID: &str = "INVALID_TOOL_ARGUMENTS";
const MAX_FILE: usize = 256 * 1024;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Material {
    pub(super) id: i64,
    project_id: i64,
    pub(super) name: String,
    pub(super) version: i64,
    sha256: String,
}

impl Material {
    fn source_ref(&self) -> String {
        hash(
            format!(
                "material/{}/{}/{}/{}",
                self.project_id, self.id, self.version, self.sha256
            )
            .as_bytes(),
        )
    }

    pub(super) fn descriptor(&self) -> Value {
        json!({"name":self.name,"version":self.version,"source_ref":self.source_ref()})
    }
}

pub(super) fn selected_materials(
    db: &Connection,
    conversation: i64,
    ids: &[i64],
) -> Result<Vec<Material>, String> {
    if ids.len() > 5 || ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id)) {
        return Err(INVALID.into());
    }
    ids.iter().map(|id| {
        let (material, bytes) = db.query_row("SELECT m.project_id,m.name,m.version,m.sha256,m.content
            FROM conversations c JOIN projects p ON p.id=c.project_id JOIN project_materials m ON m.project_id=p.id
            WHERE c.id=?1 AND m.id=?2 AND NOT c.archived AND NOT p.archived", params![conversation,id], |r|
                Ok((Material { id:*id, project_id:r.get(0)?, name:r.get(1)?, version:r.get(2)?, sha256:r.get(3)? },r.get::<_,Vec<u8>>(4)?)))
            .map_err(|_| CHANGED)?;
        if material.sha256 != hash(&bytes) || !allowed_text(&material.name) { return Err(CHANGED.into()); }
        Ok(material)
    }).collect()
}

pub(super) fn tool() -> Value {
    json!({"type":"function","function":{"name":"read_excerpt","description":"Читает строки по source_ref из search_project или списка selected_materials. Номера строк начинаются с 1.","parameters":{"type":"object","properties":{"source_ref":{"type":"string"},"first_line":{"type":"integer","minimum":1},"max_lines":{"type":"integer","minimum":1,"maximum":80}},"required":["source_ref","first_line","max_lines"],"additionalProperties":false}}})
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    query: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Range {
    source_ref: String,
    first_line: usize,
    max_lines: usize,
}

#[derive(Clone, Serialize)]
enum Origin {
    File { root: String, name: String },
    Material(Material),
}

#[derive(Clone, Serialize)]
struct Grant {
    attempt: i64,
    project: i64,
    origin: Origin,
    hash: String,
}

#[derive(Default)]
pub(super) struct Sources(HashMap<String, Grant>);
type ToolOutput = (Value, Vec<String>, Vec<AgentSource>);

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn allowed_text(name: &str) -> bool {
    let path = Path::new(name);
    !name.contains(['/', '\\'])
        && !is_secret_attachment(&name.to_ascii_lowercase(), path)
        && supported_text_extension(path)
}

// Resolve each component relative to its open parent. Replacing a component with a symlink
// between validation and open cannot redirect the descriptor.
#[cfg(unix)]
fn file_bytes(root: &str, name: &str) -> Result<Vec<u8>, String> {
    use std::{
        ffi::CString,
        fs::File,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::ffi::OsStrExt,
        },
        path::Component,
    };
    fn open_at(parent: &File, component: &[u8], flags: i32) -> Result<File, String> {
        let component = CString::new(component).map_err(|_| CHANGED)?;
        // SAFETY: component lives through openat, and a successful call returns an owned fd.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                component.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK | libc::O_RDONLY,
            )
        };
        if fd < 0 {
            return Err(CHANGED.into());
        }
        Ok(unsafe { File::from_raw_fd(fd) })
    }
    let path = Path::new(root);
    if !path.is_absolute() || !allowed_text(name) {
        return Err(CHANGED.into());
    }
    let mut dir = File::open("/").map_err(|_| CHANGED)?;
    for component in path.components().skip(1) {
        let Component::Normal(part) = component else {
            return Err(CHANGED.into());
        };
        dir = open_at(&dir, part.as_bytes(), libc::O_DIRECTORY)?;
    }
    let file = open_at(&dir, name.as_bytes(), 0)?;
    let info = file.metadata().map_err(|_| CHANGED)?;
    if !info.is_file() || info.len() > MAX_FILE as u64 {
        return Err(CHANGED.into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| CHANGED)?;
    if bytes.len() > MAX_FILE {
        return Err(CHANGED.into());
    }
    Ok(bytes)
}

#[cfg(not(unix))]
fn file_bytes(_root: &str, _name: &str) -> Result<Vec<u8>, String> {
    Err("Чтение папки агентом доступно в сборке для Mac".into())
}

fn scope(db: &Connection, attempt: i64) -> Result<(i64, Option<String>), String> {
    db.query_row("SELECT p.id, f.path FROM attempts a JOIN conversations c ON c.id=a.conversation_id JOIN projects p ON p.id=c.project_id
        LEFT JOIN project_folders f ON f.project_id=p.id WHERE a.id=?1 AND NOT c.archived AND NOT p.archived", [attempt], |r|Ok((r.get(0)?,r.get(1)?)))
        .map_err(|_| "PROJECT_SCOPE_CHANGED".into())
}

impl Origin {
    fn name(&self) -> &str {
        match self {
            Self::File { name, .. } => name,
            Self::Material(m) => &m.name,
        }
    }
    fn bytes(
        &self,
        db: &Connection,
        project: i64,
        current_root: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        match self {
            Self::File { root, name } if Some(root.as_str()) == current_root => {
                file_bytes(root, name)
            }
            Self::Material(m) if m.project_id == project => {
                let bytes: Vec<u8> = db.query_row("SELECT content FROM project_materials WHERE id=?1 AND project_id=?2 AND name=?3 AND version=?4 AND sha256=?5",
                    params![m.id,project,m.name,m.version,m.sha256], |r|r.get(0)).map_err(|_| CHANGED)?;
                if bytes.len() > MAX_FILE || hash(&bytes) != m.sha256 {
                    return Err(CHANGED.into());
                }
                Ok(bytes)
            }
            _ => Err("PROJECT_SCOPE_CHANGED".into()),
        }
    }
}

impl Sources {
    pub(super) fn selected(attempt: i64, materials: &[Material]) -> Self {
        let mut sources = Self::default();
        for m in materials {
            sources.0.insert(
                m.source_ref(),
                Grant {
                    attempt,
                    project: m.project_id,
                    hash: m.sha256.clone(),
                    origin: Origin::Material(m.clone()),
                },
            );
        }
        sources
    }

    pub(super) fn search(
        &mut self,
        db: &Connection,
        attempt: i64,
        args: &str,
        expected: Option<&(i64, String)>,
        materials: &[Material],
    ) -> Result<ToolOutput, String> {
        let search: Search = serde_json::from_str(args).map_err(|_| INVALID)?;
        let query = search.query.trim().to_lowercase();
        if query.is_empty() || query.chars().count() > 200 {
            return Err(INVALID.into());
        }
        let (project, folder) = scope(db, attempt)?;
        if expected.map(|(id, path)| (*id, path.as_str()))
            != folder.as_deref().map(|root| (project, root))
        {
            return Err("PROJECT_SCOPE_CHANGED".into());
        }
        let mut origins: Vec<_> = materials.iter().cloned().map(Origin::Material).collect();
        if let Some(root) = &folder {
            for (i, entry) in std::fs::read_dir(root).map_err(|_| CHANGED)?.enumerate() {
                if i >= 500 {
                    return Err("В выбранной папке больше 500 элементов".into());
                }
                let entry = entry.map_err(|_| CHANGED)?;
                let name = entry.file_name().into_string().map_err(|_| CHANGED)?;
                let ty = entry.file_type().map_err(|_| CHANGED)?;
                if ty.is_symlink() {
                    return Err("В выбранной папке есть символическая ссылка".into());
                }
                if !ty.is_file() {
                    continue;
                }
                if is_secret_attachment(&name.to_ascii_lowercase(), Path::new(&name)) {
                    return Err("В выбранной папке найден файл с возможными секретами".into());
                }
                if allowed_text(&name) {
                    origins.push(Origin::File {
                        root: root.clone(),
                        name,
                    });
                }
            }
        }
        let mut files = Vec::new();
        let mut sources = Vec::new();
        let mut total = 0;
        for origin in origins {
            let bytes = origin.bytes(db, project, folder.as_deref())?;
            total += bytes.len();
            if total > 1024 * 1024 {
                return Err("Поиск ограничен суммарным размером файлов 1 МиБ".into());
            }
            let text = decode_text(&bytes)?;
            if text.contains('\0') {
                return Err("Файл не похож на текстовый".into());
            }
            files.push(origin.name().to_owned());
            let grant = Grant {
                attempt,
                project,
                hash: hash(&bytes),
                origin,
            };
            let reference = hash(&serde_json::to_vec(&grant).map_err(|_| INVALID)?);
            for (i, line) in text.lines().enumerate() {
                if sources.len() == 8 {
                    break;
                }
                if line.to_lowercase().contains(&query) {
                    self.0.insert(reference.clone(), grant.clone());
                    let excerpt: String = line.chars().take(500).collect();
                    sources.push(AgentSource {
                        relative_path: grant.origin.name().into(),
                        line: i + 1,
                        last_line: Some(i + 1),
                        source_ref: Some(reference.clone()),
                        truncated: excerpt.len() < line.len(),
                        excerpt,
                    });
                }
            }
        }
        let matches: Vec<_> = sources.iter().map(|s|json!({"file":s.relative_path,"line":s.line,"excerpt":s.excerpt,"source_ref":s.source_ref})).collect();
        Ok((
            json!({"files_read":files,"matches":matches}),
            files,
            sources,
        ))
    }

    pub(super) fn read(
        &self,
        db: &Connection,
        attempt: i64,
        args: &str,
    ) -> Result<ToolOutput, String> {
        let range: Range = serde_json::from_str(args).map_err(|_| INVALID)?;
        let grant = self
            .0
            .get(&range.source_ref)
            .filter(|g| g.attempt == attempt)
            .ok_or(INVALID)?;
        let (project, folder) = scope(db, attempt)?;
        if project != grant.project {
            return Err("PROJECT_SCOPE_CHANGED".into());
        }
        let bytes = grant.origin.bytes(db, project, folder.as_deref())?;
        if hash(&bytes) != grant.hash {
            return Err(CHANGED.into());
        }
        let (text, last, truncated) =
            slice(&decode_text(&bytes)?, range.first_line, range.max_lines)?;
        let source = AgentSource {
            relative_path: grant.origin.name().into(),
            line: range.first_line,
            last_line: Some(last),
            excerpt: text.clone(),
            source_ref: Some(range.source_ref.clone()),
            truncated,
        };
        Ok((
            json!({"source_ref":range.source_ref,"first_line":range.first_line,"last_line":last,"text":text,"truncated":truncated}),
            vec![source.relative_path.clone()],
            vec![source],
        ))
    }
}

fn slice(text: &str, first: usize, count: usize) -> Result<(String, usize, bool), String> {
    if first == 0 || count == 0 {
        return Err(INVALID.into());
    }
    let mut lines = text.split_inclusive('\n').skip(first - 1).peekable();
    if lines.peek().is_none() {
        return Err(INVALID.into());
    }
    let mut result = String::new();
    let mut last = first;
    for i in 0..count.min(80) {
        let Some(line) = lines.next() else {
            break;
        };
        let mut n = line.len().min(8192 - result.len());
        while !line.is_char_boundary(n) {
            n -= 1;
        }
        if n > 0 {
            result.push_str(&line[..n]);
            last = first + i;
        }
        if n < line.len() {
            return Ok((result, last, true));
        }
    }
    Ok((result, last, lines.peek().is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        create_attempt_for_conversation, create_project_in_db, init_db, move_conversation_in_db,
    };

    fn fixture() -> (Connection, i64, i64) {
        let mut db = Connection::open_in_memory().unwrap();
        init_db(&db).unwrap();
        let project = create_project_in_db(&db).unwrap();
        move_conversation_in_db(&db, 1, Some(project)).unwrap();
        let attempt =
            create_attempt_for_conversation(&mut db, 1, "question", &[], "local-mock").unwrap();
        (db, project, attempt)
    }

    fn read_args(reference: &str) -> String {
        json!({"source_ref":reference,"first_line":2,"max_lines":1}).to_string()
    }

    #[test]
    fn excerpt_bounds_preserve_utf8_and_count_original_lines() {
        let (text, last, truncated) = slice(&format!("skip\n{}я", "a".repeat(8191)), 2, 1).unwrap();
        assert_eq!((text.len(), last, truncated), (8191, 2, true));
        let (text, last, truncated) = slice(&"a\r\n".repeat(82), 2, 100).unwrap();
        assert_eq!((text, last, truncated), ("a\r\n".repeat(80), 81, true));
        assert_eq!(slice("one\ntwo", 2, 5).unwrap(), ("two".into(), 2, false));
        assert!(slice("one", 0, 1).is_err());
        assert!(slice("one", 2, 1).is_err());
    }

    #[test]
    fn selected_material_requires_same_attempt_project_version_and_hash() {
        let (db, project, attempt) = fixture();
        let bytes = b"marker\n2040-08-12";
        let digest = hash(bytes);
        db.execute("INSERT INTO project_materials(project_id,name,version,size,sha256,content) VALUES(?1,'plan.md',1,?2,?3,?4)",
            params![project,bytes.len(),digest,bytes.as_slice()]).unwrap();
        let id = db.last_insert_rowid();
        let materials = selected_materials(&db, 1, &[id]).unwrap();
        let mut sources = Sources::selected(attempt, &materials);
        let args = read_args(&materials[0].source_ref());
        assert_eq!(
            sources.read(&db, attempt, &args).unwrap().0["text"],
            "2040-08-12"
        );
        let (search, _, _) = sources
            .search(&db, attempt, r#"{"query":"marker"}"#, None, &materials)
            .unwrap();
        assert!(!search.to_string().contains("2040-08-12"));
        let args = read_args(search["matches"][0]["source_ref"].as_str().unwrap());
        assert_eq!(sources.read(&db, attempt + 1, &args).unwrap_err(), INVALID);
        assert!(sources.read(&db, attempt, &read_args("plan.md")).is_err());
        db.execute("UPDATE project_materials SET version=2", [])
            .unwrap();
        assert_eq!(sources.read(&db, attempt, &args).unwrap_err(), CHANGED);
        db.execute("UPDATE project_materials SET version=1,content=X'00'", [])
            .unwrap();
        assert_eq!(sources.read(&db, attempt, &args).unwrap_err(), CHANGED);
        move_conversation_in_db(&db, 1, Some(create_project_in_db(&db).unwrap())).unwrap();
        assert_eq!(
            sources.read(&db, attempt, &args).unwrap_err(),
            "PROJECT_SCOPE_CHANGED"
        );
    }

    #[test]
    #[cfg(unix)]
    fn file_grant_rejects_replacement_and_symlink_after_search() {
        use std::os::unix::fs::symlink;
        let (db, project, attempt) = fixture();
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("aidc-excerpt-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("plan.md");
        std::fs::write(&file, "marker\n2040-08-12").unwrap();
        db.execute(
            "INSERT INTO project_folders(project_id,path) VALUES(?1,?2)",
            params![project, root.to_str().unwrap()],
        )
        .unwrap();
        let mut sources = Sources::default();
        let (result, _, _) = sources
            .search(
                &db,
                attempt,
                r#"{"query":"marker"}"#,
                Some(&(project, root.to_str().unwrap().into())),
                &[],
            )
            .unwrap();
        let args = read_args(result["matches"][0]["source_ref"].as_str().unwrap());
        std::fs::write(&file, "replacement").unwrap();
        assert_eq!(sources.read(&db, attempt, &args).unwrap_err(), CHANGED);
        std::fs::rename(&file, root.join("other.md")).unwrap();
        symlink("other.md", &file).unwrap();
        assert_eq!(sources.read(&db, attempt, &args).unwrap_err(), CHANGED);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
