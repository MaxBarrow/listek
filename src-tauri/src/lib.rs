use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, Manager, State, Wry,
};

/// Soubory, které systém požádal otevřít dřív, než bylo rozhraní připravené.
#[derive(Default)]
struct Pending(Mutex<Vec<String>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
struct FileData {
    content: String,
    mtime: f64,
}

#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    text: String,
}

const MAX_FILE: u64 = 20 * 1024 * 1024;
const TEXT_EXT: &[&str] = &[
    "md", "markdown", "mdown", "mkd", "txt", "text", "log", "csv", "tsv", "json", "yaml", "yml",
    "toml", "ini", "conf", "xml", "html", "htm", "css", "js", "ts", "py", "rs", "sh", "tex", "org",
];
const SKIP_DIRS: &[&str] = &["node_modules", "target", "dist", "build", "__pycache__"];

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn mtime_of(path: &Path) -> Option<f64> {
    let m = fs::metadata(path).ok()?.modified().ok()?;
    Some(m.duration_since(UNIX_EPOCH).ok()?.as_millis() as f64)
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn is_text_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| TEXT_EXT.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

#[tauri::command]
async fn read_dir(path: String) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    for item in fs::read_dir(&path).map_err(err)? {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().to_string();
        if is_hidden(&name) {
            continue;
        }
        // metadata() následuje symbolické odkazy, takže odkaz na složku je složka.
        let is_dir = fs::metadata(item.path()).map(|m| m.is_dir()).unwrap_or(false);
        out.push(Entry {
            name,
            path: item.path().to_string_lossy().to_string(),
            is_dir,
        });
    }
    out.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(out)
}

#[tauri::command]
async fn read_file(path: String) -> Result<FileData, String> {
    let p = Path::new(&path);
    let meta = fs::metadata(p).map_err(err)?;
    if meta.is_dir() {
        return Err("is-directory".into());
    }
    if meta.len() > MAX_FILE {
        return Err("too-large".into());
    }
    let bytes = fs::read(p).map_err(err)?;
    let content = String::from_utf8(bytes).map_err(|_| "not-text".to_string())?;
    Ok(FileData {
        content,
        mtime: mtime_of(p).unwrap_or(0.0),
    })
}

#[tauri::command]
async fn write_file(path: String, content: String) -> Result<f64, String> {
    let p = Path::new(&path);
    let mut f = fs::File::create(p).map_err(err)?;
    f.write_all(content.as_bytes()).map_err(err)?;
    f.sync_all().ok();
    Ok(mtime_of(p).unwrap_or(0.0))
}

#[tauri::command]
async fn stat(path: String) -> Option<f64> {
    mtime_of(Path::new(&path))
}

#[tauri::command]
async fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
async fn create_file(path: String) -> Result<(), String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map(|_| ())
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => "exists".to_string(),
            _ => e.to_string(),
        })
}

#[tauri::command]
async fn create_dir(path: String) -> Result<(), String> {
    if Path::new(&path).exists() {
        return Err("exists".into());
    }
    fs::create_dir_all(&path).map_err(err)
}

#[tauri::command]
async fn rename_path(from: String, to: String) -> Result<(), String> {
    let same = from.to_lowercase() == to.to_lowercase();
    if Path::new(&to).exists() && !same {
        return Err("exists".into());
    }
    fs::rename(&from, &to).map_err(err)
}

/// Zapíše binární soubor (např. obrázek vložený ze schránky); data přicházejí jako base64.
#[tauri::command]
async fn write_base64(path: String, data: String, overwrite: Option<bool>) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(err)?;
    if Path::new(&path).exists() && !overwrite.unwrap_or(false) {
        return Err("exists".into());
    }
    fs::write(&path, bytes).map_err(err)
}

#[tauri::command]
async fn copy_file(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err("exists".into());
    }
    fs::copy(&from, &to).map(|_| ()).map_err(err)
}

#[tauri::command]
async fn trash_path(path: String) -> Result<(), String> {
    trash::delete(&path).map_err(err)
}

#[tauri::command]
fn reveal(path: String) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(err)
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let lower = url.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err("unsupported-url".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(err)
}

fn walk(root: &str) -> impl Iterator<Item = walkdir::DirEntry> {
    walkdir::WalkDir::new(root)
        .max_depth(12)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !is_hidden(&name) && !(e.file_type().is_dir() && SKIP_DIRS.contains(&name.as_ref()))
        })
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && is_text_ext(e.path()))
}

#[tauri::command]
async fn list_files(root: String) -> Vec<String> {
    walk(&root)
        .take(8000)
        .map(|e| e.path().to_string_lossy().to_string())
        .collect()
}

#[tauri::command]
async fn search(root: String, query: String) -> Vec<Hit> {
    let needle = query.to_lowercase();
    let mut hits = Vec::new();
    if needle.is_empty() {
        return hits;
    }
    for entry in walk(&root).take(8000) {
        let big = entry.metadata().map(|m| m.len() > 2 * 1024 * 1024).unwrap_or(true);
        if big {
            continue;
        }
        let Ok(text) = fs::read_to_string(entry.path()) else { continue };
        for (i, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(Hit {
                    path: entry.path().to_string_lossy().to_string(),
                    line: i + 1,
                    text: line.trim().chars().take(220).collect(),
                });
                if hits.len() >= 500 {
                    return hits;
                }
            }
        }
    }
    hits
}

// ───────── historie verzí ─────────

#[derive(Serialize)]
struct Version {
    id: f64,
    size: u64,
}

const HISTORY_KEEP: usize = 60;

/// Stabilní otisk cesty (FNV-1a), podle kterého se jmenuje složka s verzemi souboru.
fn path_key(path: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in path.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn history_dir(app: &AppHandle, path: &str) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(err)?.join("history").join(path_key(path)))
}

fn history_ids(dir: &Path) -> Vec<u64> {
    let mut ids: Vec<u64> = fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| e.path().file_stem()?.to_str()?.parse::<u64>().ok())
                .collect()
        })
        .unwrap_or_default();
    ids.sort_unstable();
    ids
}

/// Uloží verzi souboru, pokud se liší od poslední uložené. Vrací, zda vznikla nová.
#[tauri::command]
async fn history_add(app: AppHandle, path: String, content: String) -> Result<bool, String> {
    let dir = history_dir(&app, &path)?;
    fs::create_dir_all(&dir).map_err(err)?;
    let ids = history_ids(&dir);
    if let Some(last) = ids.last() {
        if fs::read_to_string(dir.join(format!("{last}.txt"))).ok().as_deref() == Some(content.as_str()) {
            return Ok(false);
        }
    }
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(err)?
        .as_millis() as u64;
    fs::write(dir.join(format!("{now}.txt")), content).map_err(err)?;
    if ids.len() + 1 > HISTORY_KEEP {
        for old in &ids[..ids.len() + 1 - HISTORY_KEEP] {
            let _ = fs::remove_file(dir.join(format!("{old}.txt")));
        }
    }
    Ok(true)
}

#[tauri::command]
async fn history_list(app: AppHandle, path: String) -> Result<Vec<Version>, String> {
    let dir = history_dir(&app, &path)?;
    Ok(history_ids(&dir)
        .into_iter()
        .rev()
        .map(|id| Version {
            id: id as f64,
            size: fs::metadata(dir.join(format!("{id}.txt"))).map(|m| m.len()).unwrap_or(0),
        })
        .collect())
}

#[tauri::command]
async fn history_get(app: AppHandle, path: String, id: f64) -> Result<String, String> {
    let dir = history_dir(&app, &path)?;
    fs::read_to_string(dir.join(format!("{}.txt", id as u64))).map_err(err)
}

/// Po přejmenování nebo přesunu souboru jde historie s ním.
#[tauri::command]
async fn history_move(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let src = history_dir(&app, &from)?;
    let dst = history_dir(&app, &to)?;
    if src.is_dir() && !dst.exists() {
        fs::rename(src, dst).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
fn home_dir(app: AppHandle) -> Option<String> {
    app.path().home_dir().ok().map(|p| p.to_string_lossy().to_string())
}

/// Restart po instalaci aktualizace.
#[tauri::command]
fn restart_app(app: AppHandle) {
    app.restart();
}

#[tauri::command]
fn take_pending(pending: State<Pending>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

fn build_menu(app: &AppHandle, labels: &HashMap<String, String>) -> tauri::Result<Menu<Wry>> {
    let t = |k: &str| labels.get(k).cloned().unwrap_or_else(|| k.to_string());
    let item = |id: &str, accel: Option<&str>| MenuItem::with_id(app, id, t(id), true, accel);
    let sep = || PredefinedMenuItem::separator(app);

    let file = Submenu::with_id(app, "m_file", t("m_file"), true)?;
    file.append(&item("new_md", Some("CmdOrCtrl+N"))?)?;
    file.append(&item("new_txt", Some("CmdOrCtrl+Shift+N"))?)?;
    file.append(&sep()?)?;
    file.append(&item("open_file", Some("CmdOrCtrl+O"))?)?;
    file.append(&item("open_folder", Some("CmdOrCtrl+Shift+O"))?)?;
    file.append(&sep()?)?;
    file.append(&item("save", Some("CmdOrCtrl+S"))?)?;
    file.append(&item("save_as", Some("CmdOrCtrl+Shift+S"))?)?;
    file.append(&item("history", None)?)?;
    file.append(&sep()?)?;
    file.append(&item("export_pdf", None)?)?;
    file.append(&item("export_html", None)?)?;
    file.append(&item("print", Some("CmdOrCtrl+Shift+P"))?)?;
    file.append(&sep()?)?;
    file.append(&item("close_tab", Some("CmdOrCtrl+W"))?)?;

    let edit = Submenu::with_id(app, "m_edit", t("m_edit"), true)?;
    edit.append(&PredefinedMenuItem::undo(app, Some(&t("undo")))?)?;
    edit.append(&PredefinedMenuItem::redo(app, Some(&t("redo")))?)?;
    edit.append(&sep()?)?;
    edit.append(&PredefinedMenuItem::cut(app, Some(&t("cut")))?)?;
    edit.append(&PredefinedMenuItem::copy(app, Some(&t("copy")))?)?;
    edit.append(&PredefinedMenuItem::paste(app, Some(&t("paste")))?)?;
    edit.append(&PredefinedMenuItem::select_all(app, Some(&t("select_all")))?)?;
    edit.append(&sep()?)?;
    edit.append(&item("find", Some("CmdOrCtrl+F"))?)?;
    edit.append(&item("find_in_folder", Some("CmdOrCtrl+Shift+F"))?)?;

    let view = Submenu::with_id(app, "m_view", t("m_view"), true)?;
    view.append(&item("mode_live", None)?)?;
    view.append(&item("mode_source", None)?)?;
    view.append(&item("mode_read", None)?)?;
    view.append(&item("cycle_mode", Some("CmdOrCtrl+E"))?)?;
    view.append(&sep()?)?;
    view.append(&item("toggle_sidebar", Some("CmdOrCtrl+Shift+B"))?)?;
    view.append(&item("zen", Some("CmdOrCtrl+Shift+D"))?)?;
    view.append(&sep()?)?;
    view.append(&item("zoom_in", Some("CmdOrCtrl+="))?)?;
    view.append(&item("zoom_out", Some("CmdOrCtrl+-"))?)?;
    view.append(&item("zoom_reset", Some("CmdOrCtrl+0"))?)?;
    view.append(&sep()?)?;
    view.append(&item("palette", Some("CmdOrCtrl+P"))?)?;
    view.append(&PredefinedMenuItem::fullscreen(app, Some(&t("fullscreen")))?)?;

    let menu = Menu::new(app)?;

    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_id(app, "m_app", "Lístek", true)?;
        // Stejný tvar verze jako v rozhraní: technické 0.2.0 se ukazuje jako „0.02“.
        let version = format!("{}.{:0>2}", env!("CARGO_PKG_VERSION_MAJOR"), env!("CARGO_PKG_VERSION_MINOR"));
        let about = tauri::menu::AboutMetadata {
            name: Some("Lístek".into()),
            version: Some(version),
            ..Default::default()
        };
        app_menu.append(&PredefinedMenuItem::about(app, Some(&t("about")), Some(about))?)?;
        app_menu.append(&item("check_update", None)?)?;
        app_menu.append(&sep()?)?;
        app_menu.append(&item("settings", Some("CmdOrCtrl+,"))?)?;
        app_menu.append(&sep()?)?;
        app_menu.append(&PredefinedMenuItem::services(app, Some(&t("services")))?)?;
        app_menu.append(&sep()?)?;
        app_menu.append(&PredefinedMenuItem::hide(app, Some(&t("hide")))?)?;
        app_menu.append(&PredefinedMenuItem::hide_others(app, Some(&t("hide_others")))?)?;
        app_menu.append(&PredefinedMenuItem::show_all(app, Some(&t("show_all")))?)?;
        app_menu.append(&sep()?)?;
        app_menu.append(&PredefinedMenuItem::quit(app, Some(&t("quit")))?)?;
        menu.append(&app_menu)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        file.append(&sep()?)?;
        file.append(&item("settings", Some("CmdOrCtrl+,"))?)?;
        file.append(&item("check_update", None)?)?;
        file.append(&PredefinedMenuItem::quit(app, Some(&t("quit")))?)?;
    }

    menu.append(&file)?;
    menu.append(&edit)?;
    menu.append(&view)?;

    #[cfg(target_os = "macos")]
    {
        let window = Submenu::with_id(app, "m_window", t("m_window"), true)?;
        window.append(&PredefinedMenuItem::minimize(app, Some(&t("minimize")))?)?;
        window.append(&PredefinedMenuItem::maximize(app, Some(&t("zoom_window")))?)?;
        menu.append(&window)?;
    }

    Ok(menu)
}

/// Rozhraní posílá přeložené popisky, takže menu vždy odpovídá zvolenému jazyku.
#[tauri::command]
fn set_menu(app: AppHandle, labels: HashMap<String, String>) -> Result<(), String> {
    let menu = build_menu(&app, &labels).map_err(err)?;
    app.set_menu(menu).map_err(err)?;
    Ok(())
}

fn deliver_files(app: &AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    if let Some(pending) = app.try_state::<Pending>() {
        pending.0.lock().unwrap().extend(files.clone());
    }
    // Běžící rozhraní si soubory vyzvedne hned; při studeném startu až po načtení.
    let _ = app.emit("open-files", files);
}

fn files_from_args<I: IntoIterator<Item = String>>(args: I, cwd: Option<&str>) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(&a);
            if p.is_absolute() {
                p
            } else if let Some(cwd) = cwd {
                Path::new(cwd).join(p)
            } else {
                std::env::current_dir().map(|d| d.join(&p)).unwrap_or(p)
            }
        })
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            deliver_files(app, files_from_args(argv, Some(&cwd)));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Pending::default())
        .setup(|app| {
            let files = files_from_args(std::env::args(), None);
            app.state::<Pending>().0.lock().unwrap().extend(files);
            Ok(())
        })
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().0.clone());
        })
        .invoke_handler(tauri::generate_handler![
            read_dir,
            read_file,
            write_file,
            stat,
            is_dir,
            create_file,
            create_dir,
            rename_path,
            trash_path,
            write_base64,
            copy_file,
            reveal,
            open_url,
            list_files,
            search,
            home_dir,
            history_add,
            history_list,
            history_get,
            history_move,
            take_pending,
            restart_app,
            set_menu
        ])
        .build(tauri::generate_context!())
        .expect("chyba při spouštění aplikace");

    app.run(|_app, _event| {
        // macOS: soubory otevřené z Finderu (dvojklik, „Otevřít v aplikaci“, přetažení na ikonu).
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = _event {
            let files = urls
                .into_iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            deliver_files(_app, files);
        }
    });
}
