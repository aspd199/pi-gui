use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT_RECORD: &str = "bridge://record";
pub const EVENT_LOG: &str = "bridge://log";
pub const EVENT_STATUS: &str = "bridge://status";

const JOURNAL_LIMIT: usize = 500;
const MAX_RESTART: u32 = 3;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
const NODE_NAMES: &[&str] = &["node.exe", "node"];
#[cfg(not(windows))]
const NODE_NAMES: &[&str] = &["node"];

#[cfg(windows)]
const PI_NAMES: &[&str] = &["pi.cmd", "pi.exe", "pi.bat", "pi"];
#[cfg(not(windows))]
const PI_NAMES: &[&str] = &["pi"];

#[derive(Default)]
pub struct Bridge {
    inner: Mutex<Inner>,
    // 写管道单独一把锁：一次大 prompt 的阻塞写不能连带卡住状态查询与日志
    stdin: Mutex<Option<ChildStdin>>,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    node: Option<String>,
    script: Option<String>,
    pid: Option<u32>,
    error: Option<String>,
    stopping: bool,
    restarts: u32,
    seq: u64,
    journal: VecDeque<JournalEntry>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    seq: u64,
    record: Value,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    running: bool,
    pid: Option<u32>,
    node: Option<String>,
    script: Option<String>,
    error: Option<String>,
    restarts: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvReport {
    platform: &'static str,
    node: Option<String>,
    node_version: Option<String>,
    pi: Option<String>,
    script: Option<String>,
    script_ok: bool,
    home: Option<String>,
}

#[derive(Clone, Serialize)]
struct LogLine {
    level: &'static str,
    message: String,
}

pub fn status_of(app: &AppHandle) -> BridgeStatus {
    let state = app.state::<Bridge>();
    let inner = state.inner.lock().unwrap();
    BridgeStatus {
        running: inner.child.is_some(),
        pid: inner.pid,
        node: inner.node.clone(),
        script: inner.script.clone(),
        error: inner.error.clone(),
        restarts: inner.restarts,
    }
}

pub fn start(app: &AppHandle) {
    let handle = app.clone();
    thread::spawn(move || supervise(handle));
}

pub fn shutdown(app: &AppHandle) {
    let child = {
        let state = app.state::<Bridge>();
        let mut inner = state.inner.lock().unwrap();
        inner.stopping = true;
        inner.child.take()
    };
    let stdin = {
        let state = app.state::<Bridge>();
        // 守卫必须先落到局部变量：写在尾表达式里析构晚于 state，借用期拉长会报 E0597
        let mut slot = state.stdin.lock().unwrap();
        slot.take()
    };
    drop(stdin);

    if let Some(mut child) = child {
        for _ in 0..30 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        kill_tree(&mut child);
    }
}

// Windows 没有进程组语义，child.kill() 只终止 node，pi 及其工具子进程会残留在后台
fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("taskkill");
        cmd.arg("/PID")
            .arg(child.id().to_string())
            .arg("/T")
            .arg("/F")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        if cmd.status().map(|status| status.success()).unwrap_or(false) {
            let _ = child.wait();
            return;
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[tauri::command]
pub fn bridge_status(app: AppHandle) -> BridgeStatus {
    status_of(&app)
}

#[tauri::command]
pub fn bridge_records(app: AppHandle, since: u64) -> Vec<JournalEntry> {
    let state = app.state::<Bridge>();
    let inner = state.inner.lock().unwrap();
    inner
        .journal
        .iter()
        .filter(|entry| entry.seq > since)
        .cloned()
        .collect()
}

#[tauri::command]
pub fn bridge_start(app: AppHandle) -> Result<BridgeStatus, String> {
    {
        let state = app.state::<Bridge>();
        let mut inner = state.inner.lock().unwrap();
        inner.stopping = false;
        inner.restarts = 0;
        inner.error = None;
    }
    if let Err(err) = spawn(&app) {
        set_error(&app, err.clone());
        return Err(err);
    }
    Ok(status_of(&app))
}

#[tauri::command]
pub fn bridge_send(state: State<'_, Bridge>, request: Value) -> Result<(), String> {
    write_request(&state, &request)
}

fn write_request(state: &Bridge, body: &Value) -> Result<(), String> {
    let mut buffer = serde_json::to_vec(body).map_err(|err| format!("序列化请求失败: {err}"))?;
    buffer.push(b'\n');

    let mut guard = state.stdin.lock().unwrap();
    let stdin = guard.as_mut().ok_or("桥接未运行")?;
    stdin
        .write_all(&buffer)
        .map_err(|err| format!("写入桥接失败: {err}"))?;
    stdin.flush().map_err(|err| format!("刷新桥接失败: {err}"))
}

#[tauri::command]
pub fn env_check(app: AppHandle) -> EnvReport {
    let node = resolve_node(&app).ok();
    let node_version = node.as_ref().and_then(|path| node_version(path));
    let script = resolve_script(&app).ok();
    let script_ok = script.as_ref().map(|p| p.is_file()).unwrap_or(false);

    EnvReport {
        platform: std::env::consts::OS,
        node: node.map(|p| p.display().to_string()),
        node_version,
        pi: find_in_path(PI_NAMES).map(|p| p.display().to_string()),
        script: script.map(|p| p.display().to_string()),
        script_ok,
        home: home_dir().map(|p| p.display().to_string()),
    }
}

// 冒烟：无窗口跑通 Rust ↔ 桥接 ↔ pi 的完整请求响应，把过程写成 JSON 供外部断言
pub fn smoke(app: &AppHandle, out: String) {
    let handle = app.clone();
    thread::spawn(move || {
        let mut steps: Vec<Value> = Vec::new();
        let outcome = smoke_flow(&handle, &mut steps);
        let payload = json!({
            "ok": outcome.is_ok(),
            "error": outcome.err(),
            "steps": steps,
        });
        if cfg!(debug_assertions) {
            eprintln!("[smoke] payload {payload}");
        }
        let _ = std::fs::write(&out, serde_json::to_vec_pretty(&payload).unwrap_or_default());
        shutdown(&handle);
        handle.exit(0);
    });
}

fn smoke_flow(app: &AppHandle, steps: &mut Vec<Value>) -> Result<(), String> {
    steps.push(json!({"step": "env", "env": env_check(app.clone())}));

    // 冒烟使用独立会话目录，写入与索引共用同一路径，避免污染用户 ~/.pi
    let session_dir = std::env::var("PI_GUI_SMOKE_SESSIONS").ok();
    let index_params = match &session_dir {
        Some(dir) => json!({ "sessionDir": dir }),
        None => json!({}),
    };
    let open_params = match &session_dir {
        Some(dir) => json!({ "key": "smoke", "options": { "sessionDir": dir } }),
        None => json!({ "key": "smoke", "options": {} }),
    };

    let ready = wait_record(app, |rec| rec.get("type").and_then(Value::as_str) == Some("ready"), 40);
    steps.push(json!({"step": "ready", "record": ready}));
    if ready.is_none() {
        let fatal = wait_record(app, |rec| rec.get("type").and_then(Value::as_str) == Some("fatal"), 1);
        return Err(format!("未收到 ready: {fatal:?}"));
    }

    let open = request(app, "open", open_params, 40)?;
    steps.push(json!({"step": "open", "response": open}));

    let listed = request(app, "sessions", index_params.clone(), 60)?;
    steps.push(json!({"step": "sessions", "response": listed}));

    let prompt = request(app, "prompt", json!({"key": "smoke", "message": "Reply with exactly: M4"}), 60)?;
    steps.push(json!({"step": "prompt", "response": prompt}));

    let settled = wait_record(
        app,
        |rec| {
            rec.get("type").and_then(Value::as_str) == Some("event")
                && rec.pointer("/event/kind").and_then(Value::as_str) == Some("settled")
        },
        180,
    );
    steps.push(json!({"step": "settled", "record": settled.clone()}));
    if settled.is_none() {
        return Err("未收到 settled".into());
    }

    let text: String = journal(app)
        .iter()
        .filter(|rec| rec.pointer("/event/kind").and_then(Value::as_str) == Some("text"))
        .filter_map(|rec| rec.pointer("/event/delta").and_then(Value::as_str))
        .collect();
    steps.push(json!({"step": "text", "text": text}));

    let state = request(app, "state", json!({"key": "smoke"}), 30)?;
    steps.push(json!({"step": "state", "response": state}));

    let close = request(app, "close", json!({"key": "smoke"}), 30)?;
    steps.push(json!({"step": "close", "response": close}));

    let listed_after = request(app, "sessions", index_params, 60)?;
    steps.push(json!({"step": "sessions_after", "response": listed_after}));
    Ok(())
}

fn request(app: &AppHandle, method: &str, params: Value, secs: u64) -> Result<Value, String> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let id = format!("s{}", SEQ.fetch_add(1, Ordering::Relaxed));
    let body = json!({"id": id, "method": method, "params": params});

    {
        let state = app.state::<Bridge>();
        write_request(&state, &body)?;
    }

    let hit = wait_record(
        app,
        |rec| {
            rec.get("type").and_then(Value::as_str) == Some("response")
                && rec.get("id").and_then(Value::as_str) == Some(id.as_str())
        },
        secs,
    );
    match hit {
        Some(rec) if rec.get("ok").and_then(Value::as_bool) == Some(true) => Ok(rec),
        Some(rec) => Err(format!("{} 失败: {}", method, rec.get("error").cloned().unwrap_or(Value::Null))),
        None => Err(format!("{} 超时", method)),
    }
}

fn journal(app: &AppHandle) -> Vec<Value> {
    let state = app.state::<Bridge>();
    let inner = state.inner.lock().unwrap();
    inner.journal.iter().map(|entry| entry.record.clone()).collect()
}

fn wait_record<F>(app: &AppHandle, pred: F, secs: u64) -> Option<Value>
where
    F: Fn(&Value) -> bool,
{
    let started = Instant::now();
    loop {
        if let Some(hit) = journal(app).into_iter().find(|rec| pred(rec)) {
            return Some(hit);
        }
        if started.elapsed() > Duration::from_secs(secs) {
            return None;
        }
        thread::sleep(Duration::from_millis(200));
    }
}

fn supervise(app: AppHandle) {
    if let Err(err) = spawn(&app) {
        set_error(&app, err);
    }

    loop {
        thread::sleep(Duration::from_millis(250));

        let mut exited: Option<Option<i32>> = None;
        let stopping: bool;
        let restarts: u32;

        {
            let state = app.state::<Bridge>();
            let mut inner = state.inner.lock().unwrap();
            stopping = inner.stopping;
            restarts = inner.restarts;
            if let Some(child) = inner.child.as_mut() {
                exited = match child.try_wait() {
                    Ok(Some(status)) => Some(status.code()),
                    Ok(None) => None,
                    Err(_) => Some(None),
                };
                if exited.is_some() {
                    inner.child = None;
                    inner.pid = None;
                }
            }
        }

        if exited.is_some() {
            let state = app.state::<Bridge>();
            let _ = state.stdin.lock().unwrap().take();
        }

        if stopping {
            return;
        }

        let Some(code) = exited else { continue };

        emit_log(
            &app,
            "warn",
            format!("桥接进程已退出 code={}", code.map(|c| c.to_string()).unwrap_or_else(|| "?".into())),
        );
        publish(&app);

        if restarts >= MAX_RESTART {
            set_error(
                &app,
                format!("桥接进程连续 {} 次异常退出，已停止自动重启", restarts),
            );
            continue;
        }

        let next = restarts + 1;
        {
            let state = app.state::<Bridge>();
            state.inner.lock().unwrap().restarts = next;
        }
        let delay = Duration::from_millis(500u64 << next.min(4));
        emit_log(&app, "warn", format!("{} ms 后尝试第 {} 次重启", delay.as_millis(), next));
        thread::sleep(delay);

        if is_stopping(&app) {
            return;
        }
        if let Err(err) = spawn(&app) {
            set_error(&app, err);
        }
    }
}

fn is_stopping(app: &AppHandle) -> bool {
    let state = app.state::<Bridge>();
    let inner = state.inner.lock().unwrap();
    inner.stopping
}

fn spawn(app: &AppHandle) -> Result<(), String> {
    {
        let state = app.state::<Bridge>();
        let mut inner = state.inner.lock().unwrap();
        if inner.child.is_some() {
            return Ok(());
        }
        inner.stopping = false;
    }

    let script = resolve_script(app)?;
    let node = resolve_node(app)?;

    let mut cmd = Command::new(&node);
    cmd.arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PI_GUI_HOST", "tauri");

    if let Some(home) = home_dir() {
        cmd.current_dir(home);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("无法启动 node（{}）: {err}", node.display()))?;
    let pid = child.id();
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    {
        let state = app.state::<Bridge>();
        let mut inner = state.inner.lock().unwrap();
        inner.pid = Some(pid);
        inner.node = Some(node.display().to_string());
        inner.script = Some(script.display().to_string());
        inner.error = None;
        inner.child = Some(child);
    }
    {
        let state = app.state::<Bridge>();
        *state.stdin.lock().unwrap() = stdin;
    }

    emit_log(
        app,
        "info",
        format!("桥接已启动 pid={pid} node={}", node.display()),
    );
    publish(app);

    if let Some(out) = stdout {
        read_stdout(app.clone(), out);
    }
    if let Some(err) = stderr {
        read_stderr(app.clone(), err);
    }
    Ok(())
}

fn read_stdout(app: AppHandle, out: std::process::ChildStdout) {
    thread::spawn(move || {
        let mut reader = BufReader::new(out);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(_) => {}
                Err(err) => {
                    emit_log(&app, "warn", format!("读取桥接输出失败: {err}"));
                    break;
                }
            }
            // 子进程可能输出 GBK 等非 UTF-8 字节：坏字节按替换符处理，不能让一次解码失败断掉整条流
            let text = String::from_utf8_lossy(&buf);
            let line = text.trim_end_matches(|c| c == '\r' || c == '\n');
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(line) {
                Ok(record) => {
                    let is_ready = record.get("type").and_then(Value::as_str) == Some("ready");
                    let entry = {
                        let state = app.state::<Bridge>();
                        let mut inner = state.inner.lock().unwrap();
                        inner.seq += 1;
                        if is_ready {
                            inner.restarts = 0;
                        }
                        let entry = JournalEntry {
                            seq: inner.seq,
                            record,
                        };
                        inner.journal.push_back(entry.clone());
                        while inner.journal.len() > JOURNAL_LIMIT {
                            inner.journal.pop_front();
                        }
                        entry
                    };
                    let _ = app.emit(EVENT_RECORD, entry);
                }
                Err(err) => emit_log(&app, "warn", format!("桥接输出无法解析: {err}")),
            }
        }
        emit_log(&app, "info", "桥接输出流结束".to_string());
    });
}

fn read_stderr(app: AppHandle, err: std::process::ChildStderr) {
    thread::spawn(move || {
        let mut reader = BufReader::new(err);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) => break,
                Ok(_) => {}
                Err(read_err) => {
                    emit_log(&app, "warn", format!("读取桥接错误输出失败: {read_err}"));
                    break;
                }
            }
            let text = String::from_utf8_lossy(&buf);
            let line = text.trim_end_matches(|c| c == '\r' || c == '\n');
            if line.trim().is_empty() {
                continue;
            }
            emit_log(&app, "host", line.to_string());
        }
    });
}

fn emit_log(app: &AppHandle, level: &'static str, message: String) {
    if cfg!(debug_assertions) {
        eprintln!("[bridge/{level}] {message}");
    }
    let _ = app.emit(
        EVENT_LOG,
        LogLine {
            level,
            message,
        },
    );
}

fn publish(app: &AppHandle) {
    let _ = app.emit(EVENT_STATUS, status_of(app));
}

fn set_error(app: &AppHandle, message: String) {
    emit_log(app, "error", message.clone());
    {
        let state = app.state::<Bridge>();
        let mut inner = state.inner.lock().unwrap();
        inner.error = Some(message);
    }
    publish(app);
}

fn resolve_script(app: &AppHandle) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("bridge")
            .join("host.js");
        if dev.is_file() {
            return Ok(dev);
        }
        return Err(format!("开发模式下找不到桥接脚本: {}", dev.display()));
    }

    let dir = app
        .path()
        .resource_dir()
        .map_err(|err| format!("资源目录不可用: {err}"))?;
    for candidate in [
        dir.join("bridge").join("host.js"),
        dir.join("_up_").join("bridge").join("host.js"),
    ] {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(format!("安装包内缺少桥接脚本: {}", dir.display()))
}

fn resolve_node(app: &AppHandle) -> Result<PathBuf, String> {
    let node = find_in_path(NODE_NAMES)
        .ok_or("PATH 中找不到 node，请先安装 Node.js 并确保其在 PATH 中")?;

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    if let Some(dir) = exe_dir {
        if node.starts_with(&dir) {
            return Err("解析到的 node 位于应用目录内，禁止使用随包运行时".into());
        }
    }

    let _ = app;
    Ok(node)
}

fn node_version(node: &Path) -> Option<String> {
    let mut cmd = Command::new(node);
    cmd.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}
