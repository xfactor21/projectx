#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod artwork;
mod dev_preview;
mod file_browser;
mod imports;
mod local_dev_url;
mod preview;
mod remote_packages;
mod secure_session;
mod system_tools;
mod workspace_backup;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub(crate) struct DesktopState {
    authorized_roots: Mutex<Vec<PathBuf>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitSummary {
    pub(crate) branch: Option<String>,
    pub(crate) remote: Option<String>,
    pub(crate) dirty: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSummary {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) package_name: Option<String>,
    pub(crate) version: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) scripts: Vec<String>,
    pub(crate) framework_hints: Vec<String>,
    pub(crate) git: Option<GitSummary>,
    pub(crate) package_manager: Option<String>,
    pub(crate) dependencies_installed: bool,
    pub(crate) run_ready: bool,
    pub(crate) readiness_detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRelocation {
    id: String,
    original_path: String,
    managed_path: String,
    moved_at: String,
    restored_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopRelocationResult {
    summary: ProjectSummary,
    relocation: ProjectRelocation,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExecResult {
    pub(crate) ok: bool,
    pub(crate) output: String,
}

fn now_stamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

fn canonical_existing(path: &str) -> Result<PathBuf, String> {
    fs::canonicalize(path).map_err(|error| format!("Unable to access project path: {error}"))
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Unable to resolve app data directory: {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Unable to create app data directory: {error}"))?;
    Ok(dir)
}

fn roots_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("authorized-project-roots.json"))
}
fn relocations_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_dir(app)?.join("project-relocations.json"))
}

pub(crate) fn managed_workspace_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|error| format!("Unable to resolve Documents folder: {error}"))?;
    let workspace = documents.join("project.X Workspace");
    fs::create_dir_all(&workspace)
        .map_err(|error| format!("Unable to create managed workspace: {error}"))?;
    Ok(workspace)
}

fn load_roots(app: &AppHandle) -> Vec<PathBuf> {
    let Ok(file) = roots_file(app) else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    let Ok(values) = serde_json::from_str::<Vec<String>>(&text) else {
        return Vec::new();
    };
    values
        .into_iter()
        .filter_map(|value| fs::canonicalize(value).ok())
        .collect()
}

fn persist_roots(app: &AppHandle, roots: &[PathBuf]) -> Result<(), String> {
    let values: Vec<String> = roots
        .iter()
        .map(|root| root.to_string_lossy().into_owned())
        .collect();
    fs::write(
        roots_file(app)?,
        serde_json::to_string_pretty(&values).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("Unable to save project permissions: {error}"))
}

fn load_relocations(app: &AppHandle) -> Vec<ProjectRelocation> {
    let Ok(file) = relocations_file(app) else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(file) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn persist_relocations(app: &AppHandle, values: &[ProjectRelocation]) -> Result<(), String> {
    fs::write(
        relocations_file(app)?,
        serde_json::to_string_pretty(values).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("Unable to save relocation history: {error}"))
}

pub(crate) fn authorize_root(
    app: &AppHandle,
    state: &State<'_, DesktopState>,
    path: &Path,
) -> Result<(), String> {
    let canonical = fs::canonicalize(path)
        .map_err(|error| format!("Unable to authorize project folder: {error}"))?;
    let mut roots = state
        .authorized_roots
        .lock()
        .map_err(|_| "Project permission state is unavailable.".to_string())?;
    if !roots.iter().any(|root| root == &canonical) {
        roots.push(canonical);
        persist_roots(app, &roots)?;
    }
    Ok(())
}

fn replace_authorized_root(
    app: &AppHandle,
    state: &State<'_, DesktopState>,
    from: &Path,
    to: &Path,
) -> Result<(), String> {
    let canonical_to = fs::canonicalize(to)
        .map_err(|error| format!("Unable to authorize relocated project: {error}"))?;
    let mut roots = state
        .authorized_roots
        .lock()
        .map_err(|_| "Project permission state is unavailable.".to_string())?;
    roots.retain(|root| root != from);
    if !roots.iter().any(|root| root == &canonical_to) {
        roots.push(canonical_to);
    }
    persist_roots(app, &roots)
}

pub(crate) fn ensure_authorized(
    state: &State<'_, DesktopState>,
    path: &str,
) -> Result<PathBuf, String> {
    let canonical = canonical_existing(path)?;
    let roots = state
        .authorized_roots
        .lock()
        .map_err(|_| "Project permission state is unavailable.".to_string())?;
    if roots
        .iter()
        .any(|root| canonical == *root || canonical.starts_with(root))
    {
        Ok(canonical)
    } else {
        Err("This folder is not authorized. Choose it through project.X first.".into())
    }
}

fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    if destination.exists() {
        return Err("Destination already exists.".into());
    }
    fs::create_dir_all(destination)
        .map_err(|error| format!("Unable to create destination folder: {error}"))?;
    for entry in
        fs::read_dir(source).map_err(|error| format!("Unable to read source folder: {error}"))?
    {
        let entry = entry.map_err(|error| error.to_string())?;
        let src = entry.path();
        let dest = destination.join(entry.file_name());
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Unable to inspect {}: {error}", src.display()))?;
        if file_type.is_symlink() {
            return Err(format!(
                "Refusing to copy symbolic link {} outside the authorized project tree.",
                src.display()
            ));
        }
        if file_type.is_dir() {
            copy_tree(&src, &dest)?;
        } else if file_type.is_file() {
            fs::copy(&src, &dest)
                .map_err(|error| format!("Unable to copy {}: {error}", src.display()))?;
        }
    }
    Ok(())
}

fn move_tree(source: &Path, destination: &Path) -> Result<(), String> {
    if destination.exists() {
        return Err(format!(
            "Destination already exists: {}",
            destination.display()
        ));
    }
    if fs::rename(source, destination).is_ok() {
        return Ok(());
    }
    copy_tree(source, destination)?;
    if let Err(error) = fs::remove_dir_all(source) {
        let _ = fs::remove_dir_all(destination);
        return Err(format!("Project copy succeeded but original removal failed ({error}); destination rollback attempted."));
    }
    Ok(())
}

fn bounded_output(mut bytes: Vec<u8>) -> String {
    const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
    if bytes.len() > MAX_OUTPUT_BYTES {
        bytes = bytes.split_off(bytes.len() - MAX_OUTPUT_BYTES);
    }
    String::from_utf8_lossy(&bytes).trim().to_string()
}

pub(crate) fn command_output_with_timeout(
    command: &mut Command,
    timeout: Duration,
) -> Result<ExecResult, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("Unable to start command: {error}"))?;
    let pid = child.id();
    let stdout = child
        .stdout
        .take()
        .ok_or("Unable to capture command output.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Unable to capture command errors.")?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut stream = stdout;
        let _ = stream.read_to_end(&mut bytes);
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut stream = stderr;
        let _ = stream.read_to_end(&mut bytes);
        bytes
    });
    let started = Instant::now();

    let status = loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|error| format!("Unable to inspect command: {error}"))?
        {
            break status;
        }
        if started.elapsed() >= timeout {
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill.exe")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_reader.join();
            let _ = stderr_reader.join();
            return Err(format!(
                "Command timed out after {} seconds and was stopped.",
                timeout.as_secs()
            ));
        }
        thread::sleep(Duration::from_millis(100));
    };

    let mut combined = bounded_output(stdout_reader.join().unwrap_or_default());
    let stderr = bounded_output(stderr_reader.join().unwrap_or_default());
    if !stderr.is_empty() {
        if !combined.is_empty() {
            combined.push('\n');
        }
        combined.push_str(&stderr);
    }
    Ok(ExecResult {
        ok: status.success(),
        output: combined,
    })
}

pub(crate) fn command_output(command: &mut Command) -> Result<ExecResult, String> {
    command_output_with_timeout(command, Duration::from_secs(120))
}

fn git_value(root: &Path, args: &[&str]) -> Option<String> {
    let mut command = Command::new("git");
    command.current_dir(root).args(args);
    let result = command_output(&mut command).ok()?;
    if result.ok && !result.output.is_empty() {
        Some(result.output)
    } else {
        None
    }
}

fn git_summary(root: &Path) -> Option<GitSummary> {
    if git_value(root, &["rev-parse", "--is-inside-work-tree"])?.trim() != "true" {
        return None;
    }
    Some(GitSummary {
        branch: git_value(root, &["branch", "--show-current"]),
        remote: git_value(root, &["remote", "get-url", "origin"]),
        dirty: git_value(root, &["status", "--porcelain"])
            .map(|value| !value.trim().is_empty())
            .or(Some(false)),
    })
}

fn read_small_manifest(root: &Path, name: &str) -> Option<String> {
    let path = root.join(name);
    let metadata = fs::metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > 250_000 {
        return None;
    }
    fs::read_to_string(path).ok()
}

fn simple_toml_field(text: &str, sections: &[&str], field: &str) -> Option<String> {
    let mut section = "";
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            section = trimmed;
            continue;
        }
        if !sections.contains(&section) || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, raw)) = trimmed.split_once('=') else {
            continue;
        };
        if key.trim() != field {
            continue;
        }
        let value = raw.trim();
        let unquoted = if let Some(part) = value.strip_prefix('"') {
            part.split('"').next().unwrap_or("")
        } else if let Some(part) = value.strip_prefix('\'') {
            part.split('\'').next().unwrap_or("")
        } else {
            value.split('#').next().unwrap_or("").trim()
        };
        if !unquoted.is_empty() && unquoted.len() <= 400 {
            return Some(unquoted.to_string());
        }
    }
    None
}

fn simple_yaml_field(text: &str, field: &str) -> Option<String> {
    for line in text.lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let Some((key, raw)) = line.split_once(':') else {
            continue;
        };
        if key.trim() != field {
            continue;
        }
        let value = raw.trim().trim_matches('"').trim_matches('\'');
        if !value.is_empty() && value.len() <= 400 {
            return Some(value.into());
        }
    }
    None
}

pub(crate) fn inspect_inner(root: &Path) -> Result<ProjectSummary, String> {
    let name = root
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Local project")
        .to_string();
    let mut package_name = None;
    let mut version = None;
    let mut description = None;
    let mut scripts = Vec::new();
    let mut framework_hints = BTreeSet::new();
    let package_path = root.join("package.json");
    if package_path.exists() {
        let text = fs::read_to_string(&package_path)
            .map_err(|error| format!("Unable to read package.json: {error}"))?;
        if let Ok(package) = serde_json::from_str::<Value>(&text) {
            package_name = package
                .get("name")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            version = package
                .get("version")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.len() <= 64)
                .map(ToOwned::to_owned);
            description = package
                .get("description")
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .map(|value| value.chars().take(400).collect());
            if let Some(object) = package.get("scripts").and_then(Value::as_object) {
                scripts.extend(object.keys().cloned());
                scripts.sort();
            }
            for section in ["dependencies", "devDependencies"] {
                if let Some(object) = package.get(section).and_then(Value::as_object) {
                    for key in object.keys() {
                        match key.as_str() {
                            "react" => {
                                framework_hints.insert("React".into());
                            }
                            "vite" => {
                                framework_hints.insert("Vite".into());
                            }
                            "next" => {
                                framework_hints.insert("Next.js".into());
                            }
                            "vue" => {
                                framework_hints.insert("Vue".into());
                            }
                            "svelte" | "@sveltejs/kit" => {
                                framework_hints.insert("Svelte".into());
                            }
                            "@tauri-apps/api" => {
                                framework_hints.insert("Tauri".into());
                            }
                            "electron" => {
                                framework_hints.insert("Electron".into());
                            }
                            "typescript" => {
                                framework_hints.insert("TypeScript".into());
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }
    // Other ecosystems expose version and description through local manifests.
    // Read only small files at the already-authorized root; never traverse secrets.
    if version.is_none() || description.is_none() {
        for name in ["Cargo.toml", "pyproject.toml"] {
            let Some(text) = read_small_manifest(root, name) else {
                continue;
            };
            let sections = if name == "Cargo.toml" {
                &["[package]"][..]
            } else {
                &["[project]", "[tool.poetry]"][..]
            };
            if version.is_none() {
                version = simple_toml_field(&text, sections, "version");
            }
            if description.is_none() {
                description = simple_toml_field(&text, sections, "description");
            }
            if version.is_some() && description.is_some() {
                break;
            }
        }
        if let Some(text) = read_small_manifest(root, "pubspec.yaml") {
            if version.is_none() {
                version = simple_yaml_field(&text, "version");
            }
            if description.is_none() {
                description = simple_yaml_field(&text, "description");
            }
        }
        for name in ["composer.json", "deno.json"] {
            let Some(text) = read_small_manifest(root, name) else {
                continue;
            };
            if let Ok(json) = serde_json::from_str::<Value>(&text) {
                if version.is_none() {
                    version = json
                        .get("version")
                        .and_then(Value::as_str)
                        .filter(|v| v.len() <= 64)
                        .map(ToOwned::to_owned);
                }
                if description.is_none() {
                    description = json
                        .get("description")
                        .and_then(Value::as_str)
                        .filter(|v| v.len() <= 400)
                        .map(ToOwned::to_owned);
                }
            }
        }
    }
    if root.join("Cargo.toml").exists() {
        framework_hints.insert("Rust".into());
    }
    if root.join("src-tauri").exists() {
        framework_hints.insert("Tauri".into());
    }
    let package_manager = if root.join("pnpm-lock.yaml").exists() {
        Some("pnpm".to_string())
    } else if root.join("yarn.lock").exists() {
        Some("yarn".to_string())
    } else if root.join("bun.lock").exists() || root.join("bun.lockb").exists() {
        Some("bun".to_string())
    } else if package_path.exists() {
        Some("npm".to_string())
    } else {
        None
    };
    let dependencies_installed = root.join("node_modules").is_dir();
    let supported_script = ["dev", "web", "start", "serve"]
        .iter()
        .find(|candidate| scripts.iter().any(|script| script == **candidate));
    let run_ready = package_path.exists() && dependencies_installed && supported_script.is_some();
    let readiness_detail = if !package_path.exists() {
        "No package.json was found.".to_string()
    } else if supported_script.is_none() {
        "No supported dev, web, start, or serve script is declared.".to_string()
    } else if !dependencies_installed {
        "Dependencies are not installed yet; Run will install them first.".to_string()
    } else {
        format!("Ready to run with {}.", supported_script.unwrap_or(&"dev"))
    };
    Ok(ProjectSummary {
        name,
        path: root.to_string_lossy().into_owned(),
        package_name,
        version,
        description,
        scripts,
        framework_hints: framework_hints.into_iter().collect(),
        git: git_summary(root),
        package_manager,
        dependencies_installed,
        run_ready,
        readiness_detail,
    })
}

#[tauri::command]
fn select_project_folder(
    app: AppHandle,
    state: State<'_, DesktopState>,
) -> Result<Option<ProjectSummary>, String> {
    let Some(folder) = rfd::FileDialog::new()
        .set_title("Choose a project folder")
        .pick_folder()
    else {
        return Ok(None);
    };
    authorize_root(&app, &state, &folder)?;
    inspect_inner(&folder).map(Some)
}

#[tauri::command]
fn inspect_project(path: String, state: State<'_, DesktopState>) -> Result<ProjectSummary, String> {
    inspect_inner(&ensure_authorized(&state, &path)?)
}
#[tauri::command]
fn list_project_relocations(app: AppHandle) -> Result<Vec<ProjectRelocation>, String> {
    Ok(load_relocations(&app))
}

#[tauri::command]
fn move_project_into_workspace(
    app: AppHandle,
    state: State<'_, DesktopState>,
    path: String,
) -> Result<DesktopRelocationResult, String> {
    let source = ensure_authorized(&state, &path)?;
    let workspace = managed_workspace_dir(&app)?;
    if source.starts_with(&workspace) {
        return Err("This project is already inside the project.X managed workspace.".into());
    }
    let project_name = source
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("Unable to determine project folder name.")?;
    let destination = workspace.join(project_name);
    let original_path = source.to_string_lossy().into_owned();
    let moved_at = now_stamp();
    move_tree(&source, &destination)?;
    let canonical_destination = fs::canonicalize(&destination)
        .map_err(|error| format!("Project moved but destination could not be verified: {error}"))?;
    replace_authorized_root(&app, &state, &source, &canonical_destination)?;
    let relocation = ProjectRelocation {
        id: format!("move-{moved_at}"),
        original_path,
        managed_path: canonical_destination.to_string_lossy().into_owned(),
        moved_at,
        restored_at: None,
    };
    let mut history = load_relocations(&app);
    history.push(relocation.clone());
    persist_relocations(&app, &history)?;
    Ok(DesktopRelocationResult {
        summary: inspect_inner(&canonical_destination)?,
        relocation,
    })
}

#[tauri::command]
fn restore_project_location(
    app: AppHandle,
    state: State<'_, DesktopState>,
    managed_path: String,
) -> Result<DesktopRelocationResult, String> {
    let managed = ensure_authorized(&state, &managed_path)?;
    let mut history = load_relocations(&app);
    let index = history
        .iter()
        .rposition(|entry| {
            entry.managed_path == managed.to_string_lossy() && entry.restored_at.is_none()
        })
        .ok_or("No active relocation record exists for this managed project.")?;
    let original = PathBuf::from(&history[index].original_path);
    if original.exists() {
        return Err(format!(
            "Cannot restore because original location exists: {}",
            original.display()
        ));
    }
    if let Some(parent) = original.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Unable to recreate original parent folder: {error}"))?;
    }
    move_tree(&managed, &original)?;
    let canonical_original = fs::canonicalize(&original)
        .map_err(|error| format!("Project restored but path verification failed: {error}"))?;
    replace_authorized_root(&app, &state, &managed, &canonical_original)?;
    history[index].restored_at = Some(now_stamp());
    let relocation = history[index].clone();
    persist_relocations(&app, &history)?;
    Ok(DesktopRelocationResult {
        summary: inspect_inner(&canonical_original)?,
        relocation,
    })
}

fn validate_folder_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 120 {
        return Err("Folder name must be 1-120 characters.".into());
    }
    if trimmed == "."
        || trimmed == ".."
        || trimmed.chars().any(|c| {
            matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (c as u32) < 32
        })
        || trimmed.ends_with('.')
        || trimmed.ends_with(' ')
    {
        return Err("That name cannot be used as a Windows folder name.".into());
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
fn rename_project_folder(
    app: AppHandle,
    state: State<'_, DesktopState>,
    path: String,
    new_name: String,
) -> Result<ProjectSummary, String> {
    let root = ensure_authorized(&state, &path)?;
    let name = validate_folder_name(&new_name)?;
    let parent = root
        .parent()
        .ok_or("Project folder has no parent folder.")?;
    let destination = parent.join(&name);
    if destination == root {
        return inspect_inner(&root);
    }
    if destination.exists() {
        return Err(format!(
            "A folder named {name} already exists next to this project."
        ));
    }
    move_tree(&root, &destination)?;
    let canonical = fs::canonicalize(&destination)
        .map_err(|error| format!("Folder renamed but could not be verified: {error}"))?;
    replace_authorized_root(&app, &state, &root, &canonical)?;
    inspect_inner(&canonical)
}

#[tauri::command]
fn delete_project_folder(
    app: AppHandle,
    state: State<'_, DesktopState>,
    path: String,
) -> Result<(), String> {
    let root = ensure_authorized(&state, &path)?;
    // Refuse anything that is not clearly a single project folder: a drive
    // root, the managed workspace itself, or a shallow system folder.
    if root.parent().is_none() || root.components().count() < 3 {
        return Err(
            "Refusing to delete that folder: it does not look like a project folder.".into(),
        );
    }
    if let Ok(workspace) = managed_workspace_dir(&app) {
        if fs::canonicalize(&workspace)
            .map(|w| w == root)
            .unwrap_or(false)
        {
            return Err("Refusing to delete the project.X managed workspace itself.".into());
        }
    }
    fs::remove_dir_all(&root).map_err(|error| {
        format!(
            "Unable to delete project folder {}: {error}",
            root.display()
        )
    })?;
    let mut roots = state
        .authorized_roots
        .lock()
        .map_err(|_| "Project permission state is unavailable.".to_string())?;
    roots.retain(|entry| entry != &root && !entry.starts_with(&root));
    persist_roots(&app, &roots)
}

#[tauri::command]
fn open_in_explorer(path: String, state: State<'_, DesktopState>) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(ensure_authorized(&state, &path)?)
        .spawn()
        .map_err(|error| format!("Unable to open Explorer: {error}"))?;
    Ok(())
}
#[tauri::command]
fn open_in_terminal(path: String, state: State<'_, DesktopState>) -> Result<(), String> {
    let root = ensure_authorized(&state, &path)?;
    Command::new("cmd.exe")
        .args(["/K", "cd", "/d"])
        .arg(root)
        .spawn()
        .map_err(|error| format!("Unable to open terminal: {error}"))?;
    Ok(())
}
#[tauri::command]
fn git_status(path: String, state: State<'_, DesktopState>) -> Result<Option<GitSummary>, String> {
    Ok(git_summary(&ensure_authorized(&state, &path)?))
}
#[tauri::command]
fn git_commit(
    path: String,
    message: String,
    state: State<'_, DesktopState>,
) -> Result<ExecResult, String> {
    if message.trim().is_empty() {
        return Err("Commit message is required.".into());
    }
    let root = ensure_authorized(&state, &path)?;
    if git_summary(&root).is_none() {
        return Err("This folder is not a Git repository.".into());
    }
    let mut add = Command::new("git");
    add.current_dir(&root).args(["add", "-A"]);
    let staged = command_output(&mut add)?;
    if !staged.ok {
        return Ok(staged);
    }
    let mut commit = Command::new("git");
    commit
        .current_dir(&root)
        .arg("commit")
        .arg("-m")
        .arg(message);
    command_output(&mut commit)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GitHistoryEntry {
    hash: String,
    date: String,
    subject: String,
}

#[tauri::command]
fn git_history(
    path: String,
    state: State<'_, DesktopState>,
) -> Result<Vec<GitHistoryEntry>, String> {
    let root = ensure_authorized(&state, &path)?;
    if git_summary(&root).is_none() {
        return Ok(Vec::new());
    }
    let mut command = Command::new("git");
    command.current_dir(root).args([
        "log",
        "-n",
        "50",
        "--date=short",
        "--pretty=format:%h%x1f%ad%x1f%s%x1e",
    ]);
    let result = command_output(&mut command)?;
    if !result.ok {
        return Err(result.output);
    }
    Ok(result
        .output
        .split('\u{1e}')
        .filter_map(|line| {
            let mut pieces = line.trim().splitn(3, '\u{1f}');
            Some(GitHistoryEntry {
                hash: pieces.next()?.to_string(),
                date: pieces.next()?.to_string(),
                subject: pieces.next()?.chars().take(300).collect(),
            })
        })
        .collect())
}

#[tauri::command]
fn git_fetch(path: String, state: State<'_, DesktopState>) -> Result<ExecResult, String> {
    let root = ensure_authorized(&state, &path)?;
    if git_summary(&root).is_none() {
        return Err("This folder is not a Git repository.".into());
    }
    let mut command = Command::new("git");
    command.current_dir(&root).args(["fetch", "--prune"]);
    command_output(&mut command)
}

#[tauri::command]
fn git_pull(path: String, state: State<'_, DesktopState>) -> Result<ExecResult, String> {
    let root = ensure_authorized(&state, &path)?;
    let Some(summary) = git_summary(&root) else {
        return Err("This folder is not a Git repository.".into());
    };
    if summary.dirty.unwrap_or(false) {
        return Err("Commit or stash local changes before pulling. project.X will not overwrite your edits.".into());
    }
    let mut command = Command::new("git");
    command.current_dir(&root).args(["pull", "--ff-only"]);
    command_output(&mut command)
}

#[tauri::command]
fn git_push(path: String, state: State<'_, DesktopState>) -> Result<ExecResult, String> {
    let root = ensure_authorized(&state, &path)?;
    if git_summary(&root).is_none() {
        return Err("This folder is not a Git repository.".into());
    }
    let mut command = Command::new("git");
    command.current_dir(root).arg("push");
    command_output(&mut command)
}
#[tauri::command]
fn run_script(
    path: String,
    script: String,
    state: State<'_, DesktopState>,
) -> Result<ExecResult, String> {
    let root = ensure_authorized(&state, &path)?;
    let summary = inspect_inner(&root)?;
    if !summary.scripts.iter().any(|value| value == &script) {
        return Err("That npm script is not declared by this project's package.json.".into());
    }
    let mut command = Command::new("npm.cmd");
    command.current_dir(root).args(["run", &script]);
    command_output(&mut command)
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(DesktopState {
                authorized_roots: Mutex::new(load_roots(app.handle())),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            select_project_folder,
            inspect_project,
            list_project_relocations,
            move_project_into_workspace,
            restore_project_location,
            rename_project_folder,
            delete_project_folder,
            open_in_explorer,
            open_in_terminal,
            git_status,
            git_commit,
            git_push,
            git_fetch,
            git_pull,
            git_history,
            run_script,
            artwork::discover_project_artwork,
            file_browser::list_project_files,
            file_browser::read_project_text,
            file_browser::open_project_file,
            system_tools::toolchain_preflight,
            remote_packages::download_remote_package,
            remote_packages::remove_remote_package,
            secure_session::save_secure_session,
            secure_session::load_secure_session,
            secure_session::clear_secure_session,
            preview::open_preview_window,
            preview::open_external_url,
            dev_preview::run_preview_project,
            dev_preview::stop_preview_project,
            imports::select_zip_file,
            imports::initialize_zip_project,
            imports::clone_github_project,
            imports::preview_zip_merge,
            imports::apply_zip_merge,
            imports::create_vite_project,
            imports::stop_dev_project,
            workspace_backup::save_workspace_backup,
            workspace_backup::select_workspace_backup
        ])
        .build(tauri::generate_context!())
        .expect("error while building project.X desktop")
        .run(|_app, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                dev_preview::stop_all_preview_processes();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_output_drains_large_stdout_and_stderr() {
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", "1..20000 | ForEach-Object { [Console]::Out.WriteLine('stdout-' + $_); [Console]::Error.WriteLine('stderr-' + $_) }"]);
        let result = command_output_with_timeout(&mut command, Duration::from_secs(30))
            .expect("large output command should complete");
        assert!(result.ok);
        assert!(result.output.contains("stdout-20000"));
        assert!(result.output.contains("stderr-20000"));
    }

    #[test]
    fn command_output_stops_a_timed_out_process() {
        let mut command = Command::new("powershell.exe");
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Start-Sleep -Seconds 30",
        ]);
        let started = Instant::now();
        let error = command_output_with_timeout(&mut command, Duration::from_millis(500))
            .expect_err("sleep command should time out");
        assert!(error.contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(8));
    }
}
