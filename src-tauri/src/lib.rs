mod bridge;

use std::io::Write;

use tauri::Manager;

// 壳层 trace：~/.pi/gui/config.json 的 log.enabled 默认 true；仅显式为 false 时停止写入 ~/.pi/gui/logs/shell.log
fn shell_log_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)?;
    let dir = home.join(".pi").join("gui");
    if dir.join("config.json").exists() {
        let text = std::fs::read_to_string(dir.join("config.json")).ok()?;
        let doc: serde_json::Value = serde_json::from_str(&text).ok()?;
        if doc
            .get("log")
            .and_then(|log| log.get("enabled"))
            .and_then(|enabled| enabled.as_bool())
            == Some(false)
        {
            return None;
        }
    }
    Some(dir.join("logs").join("shell.log"))
}

fn trace(msg: &str) {
    let Some(path) = shell_log_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(file, "{msg}");
        let _ = file.flush();
    }
}

#[tauri::command]
async fn pick_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_files())
        .await
        .map_err(|err| err.to_string())?;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| entry.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
        .await
        .map_err(|err| err.to_string())?;
    Ok(picked
        .and_then(|entry| entry.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(&path);
    if !target.is_dir() {
        return Err(format!("目录不存在: {path}"));
    }
    let mut command = if cfg!(target_os = "windows") {
        std::process::Command::new("explorer")
    } else if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else {
        std::process::Command::new("xdg-open")
    };
    command
        .arg(&target)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开文件夹失败: {err}"))
}

#[cfg(target_os = "windows")]
fn open_external_url(url: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    let wide = |value: &str| -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let operation = wide("open");
    let file = wide(url);
    let result = unsafe {
        ShellExecuteW(
            0,
            operation.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result > 32 {
        Ok(())
    } else {
        Err(format!("打开链接失败（错误码 {result}）"))
    }
}

#[cfg(target_os = "macos")]
fn open_external_url(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开链接失败: {err}"))
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn open_external_url(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开链接失败: {err}"))
}

#[cfg(target_os = "windows")]
fn reveal_in_explorer(path: &std::path::Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;

    type Hr = i32;
    const S_OK: Hr = 0;
    const S_FALSE: Hr = 1;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;

    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(psz_path: *const u16) -> *mut c_void;
        fn ILFree(pidl: *mut c_void);
        fn SHOpenFolderAndSelectItems(
            pidl_folder: *const c_void,
            cidl: u32,
            apidl: *const *const c_void,
            flags: u32,
        ) -> Hr;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, coinit: u32) -> Hr;
        fn CoUninitialize();
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let init = unsafe { CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED) };
    let com_ready = init == S_OK || init == S_FALSE;

    if com_ready {
        let mut opened = false;
        let pidl = unsafe { ILCreateFromPathW(wide.as_ptr()) };
        if !pidl.is_null() {
            let hr = unsafe { SHOpenFolderAndSelectItems(pidl, 0, std::ptr::null(), 0) };
            unsafe { ILFree(pidl) };
            opened = hr == S_OK;
        }
        unsafe { CoUninitialize() };
        if opened {
            return Ok(());
        }
    }

    let arg = format!("/select,\"{}\"", path.display());
    std::process::Command::new("explorer.exe")
        .raw_arg(arg)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开资源管理器失败: {err}"))
}

#[cfg(target_os = "macos")]
fn reveal_in_explorer(path: &std::path::Path) -> Result<(), String> {
    std::process::Command::new("open")
        .arg("-R")
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开资源管理器失败: {err}"))
}

#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
fn reveal_in_explorer(path: &std::path::Path) -> Result<(), String> {
    let target = path.parent().unwrap_or(path);
    std::process::Command::new("xdg-open")
        .arg(target)
        .spawn()
        .map(|_| ())
        .map_err(|err| format!("打开资源管理器失败: {err}"))
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&target).map_err(|err| format!("路径不存在: {err}"))?;
    if !meta.is_file() && !meta.is_dir() {
        return Err(format!("不是文件或文件夹: {path}"));
    }
    if target.parent().is_none() {
        return Err("不能操作磁盘根目录".to_string());
    }
    reveal_in_explorer(&target)
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err(format!("不支持的链接: {url}"));
    }
    if url.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err(format!("链接包含非法字符: {url}"));
    }
    open_external_url(url)
}

const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ImagePayload {
    mime_type: String,
    data: String,
    name: String,
    size: usize,
}

// 不引第三方 crate：pi 只认裸 base64，自己编码二十行够了
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

// 前端拿不到本地文件字节（没开 fs 插件），图片附件由这里读成 base64 交给 pi
#[tauri::command]
fn read_image(path: String) -> Result<ImagePayload, String> {
    let target = std::path::PathBuf::from(&path);
    let meta = std::fs::metadata(&target).map_err(|err| format!("读取图片失败: {err}"))?;
    if !meta.is_file() {
        return Err(format!("不是文件: {path}"));
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!("图片超过 8 MB: {path}"));
    }
    let ext = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => return Err(format!("不支持的图片格式: {path}")),
    };
    let bytes = std::fs::read(&target).map_err(|err| format!("读取图片失败: {err}"))?;
    let size = bytes.len();
    Ok(ImagePayload {
        mime_type: mime.to_string(),
        data: base64_encode(&bytes),
        name: target
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("image")
            .to_string(),
        size,
    })
}

pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        trace(&format!("PANIC: {info}"));
    }));

    trace("1 run: enter");

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(bridge::Bridge::default())
        .invoke_handler(tauri::generate_handler![
            bridge::bridge_status,
            bridge::bridge_start,
            bridge::bridge_send,
            bridge::bridge_records,
            bridge::env_check,
            pick_files,
            pick_folder,
            open_folder,
            open_url,
            reveal_path,
            read_image,
        ])
        .setup(|app| {
            trace("2 setup: enter");

            if let Ok(out) = std::env::var("PI_GUI_SMOKE_OUT") {
                trace("3 setup: smoke mode");
                bridge::start(app.handle());
                bridge::smoke(app.handle(), out);
                trace("4 setup: smoke done");
                return Ok(());
            }

            match app.get_webview_window("main") {
                Some(window) => {
                    let size = window
                        .inner_size()
                        .map(|s| format!("{}x{}", s.width, s.height))
                        .unwrap_or_else(|err| format!("err:{err}"));
                    let visible = window.is_visible().unwrap_or(false);
                    trace(&format!("3 setup: window found size={size} visible={visible}"));

                    if cfg!(debug_assertions) {
                        if let Ok(out) = std::env::var("PI_GUI_DIAG") {
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_secs(6));
                                trace("6 diag: eval start");
                                let eval = window.eval(
                                    r#"document.title='DIAG:'+JSON.stringify({href:location.href,ready:document.readyState,root:(document.getElementById('root')?document.getElementById('root').children.length:-1),body:document.body.innerHTML.length,sheets:document.styleSheets.length})"#,
                                );
                                trace(&format!("7 diag: eval ret={:?}", eval.is_ok()));
                                std::thread::sleep(std::time::Duration::from_millis(800));
                                let title = window.title().unwrap_or_else(|_| "?".into());
                                trace(&format!("8 diag: title(len={})", title.len()));
                                let _ = std::fs::write(&out, title);
                                trace("9 diag: written");
                            });
                        }
                    }
                }
                None => trace("3 setup: window MISSING"),
            }

            trace("4 setup: before bridge start");
            bridge::start(app.handle());
            trace("5 setup: exit");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败");

    trace("5 run: build ok, entering event loop");

    app.run(|handle, event| {
        if matches!(
            event,
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
        ) {
            trace("run: exit event, shutting bridge");
            bridge::shutdown(handle);
        }
    });

    trace("run: event loop exited");
}
