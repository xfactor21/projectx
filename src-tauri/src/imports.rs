use serde::Serialize;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, State};

use crate::{
    authorize_root, command_output, command_output_with_timeout, ensure_authorized, inspect_inner,
    managed_workspace_dir, DesktopState, ExecResult, ProjectSummary,
};

static RUNNING_PIDS: OnceLock<Mutex<BTreeSet<u32>>> = OnceLock::new();
static TEMP_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);
fn running_pids() -> &'static Mutex<BTreeSet<u32>> {
    RUNNING_PIDS.get_or_init(|| Mutex::new(BTreeSet::new()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectInitializationResult {
    pub summary: ProjectSummary,
    pub package_manager: Option<String>,
    pub install_command: Option<String>,
    pub install: Option<ExecResult>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ZipMergePreview {
    pub target_path: String,
    pub zip_path: String,
    pub added: Vec<String>,
    pub replaced: Vec<String>,
    pub added_count: usize,
    pub replaced_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ZipMergeResult {
    pub summary: ProjectSummary,
    pub backup_path: String,
    pub added_count: usize,
    pub replaced_count: usize,
}

fn stamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

fn unique_operation_dir(parent: &Path, prefix: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(parent)
        .map_err(|error| format!("Unable to create operation directory: {error}"))?;
    for _ in 0..32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let sequence = TEMP_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(
            "{prefix}-{}-{nanos}-{sequence}",
            std::process::id()
        ));
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!(
                    "Unable to reserve a unique operation directory: {error}"
                ))
            }
        }
    }
    Err("Unable to reserve a unique operation directory after repeated collisions.".into())
}

fn safe_folder_name(value: &str) -> String {
    let filtered: String = value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
                ch
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = filtered.trim_matches(['-', '.']).to_string();
    if trimmed.is_empty() {
        "imported-project".into()
    } else {
        trimmed
    }
}

fn unique_destination(workspace: &Path, requested: &str) -> PathBuf {
    let base = safe_folder_name(requested);
    let first = workspace.join(&base);
    if !first.exists() {
        return first;
    }
    for index in 2..10_000 {
        let candidate = workspace.join(format!("{base}-{index}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    workspace.join(format!("{base}-import"))
}

fn detect_project_root(extracted: &Path) -> PathBuf {
    let markers = [
        "package.json",
        "Cargo.toml",
        "pyproject.toml",
        "requirements.txt",
    ];
    if markers.iter().any(|marker| extracted.join(marker).exists()) {
        return extracted.to_path_buf();
    }
    let Ok(entries) = fs::read_dir(extracted) else {
        return extracted.to_path_buf();
    };
    let entries: Vec<_> = entries.filter_map(Result::ok).collect();
    if entries.len() == 1 && entries[0].path().is_dir() {
        let only = entries[0].path();
        if markers.iter().any(|marker| only.join(marker).exists()) {
            return only;
        }
    }
    extracted.to_path_buf()
}

fn detect_package_manager(root: &Path) -> Option<(&'static str, &'static str)> {
    if root.join("pnpm-lock.yaml").exists() {
        return Some(("pnpm", "pnpm install --allow-build=esbuild"));
    }
    if root.join("yarn.lock").exists() {
        return Some(("yarn", "yarn install"));
    }
    if root.join("bun.lock").exists() || root.join("bun.lockb").exists() {
        return Some(("bun", "bun install"));
    }
    if root.join("package.json").exists() {
        return Some(("npm", "npm install"));
    }
    None
}

fn manager_command(manager: &str) -> &'static str {
    match manager {
        "pnpm" => "pnpm.cmd",
        "yarn" => "yarn.cmd",
        "bun" => "bun.exe",
        _ => "npm.cmd",
    }
}

fn ensure_manager_available(manager: &str) -> Result<(), String> {
    let mut command = Command::new(manager_command(manager));
    command.arg("--version");
    match command_output_with_timeout(&mut command, Duration::from_secs(10)) {
        Ok(output) if output.ok => Ok(()),
        _ => Err(format!("{manager} is required for this project but was not found on this PC. Open ENV / Runtimes in project.X to review the local toolchain before retrying.")),
    }
}

fn install_arguments(manager: &str) -> Vec<&'static str> {
    if manager == "pnpm" {
        // Trust only esbuild's native binary setup; leave other dependency scripts blocked.
        vec!["install", "--allow-build=esbuild"]
    } else {
        vec!["install"]
    }
}

fn install_dependencies(root: &Path, manager: &str) -> Result<ExecResult, String> {
    ensure_manager_available(manager)?;
    let mut command = Command::new(manager_command(manager));
    command.current_dir(root).args(install_arguments(manager));
    let result = command_output_with_timeout(&mut command, Duration::from_secs(300))?;
    if result.ok {
        Ok(result)
    } else {
        Err(format!(
            "Dependency install failed with {manager}: {}",
            result.output
        ))
    }
}

const MAX_ZIP_COMPRESSED_BYTES: u64 = 100 * 1024 * 1024;
const MAX_ZIP_EXTRACTED_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ZIP_ENTRIES: u64 = 25_000;

fn validate_zip_archive(zip_path: &Path) -> Result<(), String> {
    let compressed = fs::metadata(zip_path)
        .map_err(|error| format!("Unable to inspect ZIP: {error}"))?
        .len();
    if compressed == 0 || compressed > MAX_ZIP_COMPRESSED_BYTES {
        return Err("ZIP archives must be between 1 byte and 100 MB compressed.".into());
    }
    let script = r#"
Add-Type -AssemblyName System.IO.Compression.FileSystem
try {
  $zipPath = $env:PROJECTX_ZIP_PATH
  if ([string]::IsNullOrWhiteSpace($zipPath)) { throw 'project.X did not provide a ZIP path to the validator.' }
  $maxEntries = [int64]$env:PROJECTX_MAX_ZIP_ENTRIES
  $maxEntryBytes = [int64]$env:PROJECTX_MAX_ZIP_ENTRY_BYTES
  $maxTotalBytes = [int64]$env:PROJECTX_MAX_ZIP_EXTRACTED_BYTES
  $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    if ($archive.Entries.Count -gt $maxEntries) { throw "ZIP contains too many entries ($maxEntries maximum)." }
    [int64]$total = 0
    foreach ($entry in $archive.Entries) {
      $name = $entry.FullName.Replace([char]92, [char]47)
      if ([string]::IsNullOrWhiteSpace($name)) { continue }
      if ($name.StartsWith('/') -or $name -match '^[A-Za-z]:' ) { throw "Unsafe absolute ZIP path: $name" }
      $parts = $name.Split('/', [StringSplitOptions]::RemoveEmptyEntries)
      if (($parts | Where-Object { $_ -eq '..' -or $_ -eq '.' -or $_.Contains(':') }).Count -gt 0) { throw "Unsafe ZIP path segment: $name" }
      if ($parts.Count -gt 40) { throw "ZIP path nesting is too deep: $name" }
      if ($name.Length -gt 512) { throw 'ZIP entry path exceeds 512 characters.' }
      if (-not $name.EndsWith('/')) {
        if ($entry.Length -gt $maxEntryBytes) { throw "ZIP entry exceeds the per-file safety limit: $name" }
        $total += $entry.Length
        if ($total -gt $maxTotalBytes) { throw 'ZIP expands beyond the total safety limit.' }
        if ($entry.CompressedLength -gt 0 -and $entry.Length -gt 1048576) {
          $ratio = $entry.Length / [double]$entry.CompressedLength
          if ($ratio -gt 1000) { throw "Suspicious ZIP compression ratio: $name" }
        }
      }
    }
  } finally { if ($archive) { $archive.Dispose() } }
} catch {
  [Console]::Error.Write($_.Exception.Message)
  exit 1
}
"#;
    let mut command = Command::new("powershell.exe");
    command
        .env("PROJECTX_ZIP_PATH", zip_path)
        .env("PROJECTX_MAX_ZIP_ENTRIES", MAX_ZIP_ENTRIES.to_string())
        .env(
            "PROJECTX_MAX_ZIP_ENTRY_BYTES",
            MAX_ZIP_ENTRY_BYTES.to_string(),
        )
        .env(
            "PROJECTX_MAX_ZIP_EXTRACTED_BYTES",
            MAX_ZIP_EXTRACTED_BYTES.to_string(),
        )
        .args(["-NoProfile", "-NonInteractive", "-Command", script]);
    let result = command_output_with_timeout(&mut command, Duration::from_secs(30))?;
    if result.ok {
        Ok(())
    } else {
        Err(format!("ZIP safety validation failed: {}", result.output))
    }
}

fn expand_zip(zip_path: &Path, destination: &Path) -> Result<(), String> {
    validate_zip_archive(zip_path)?;
    fs::create_dir_all(destination)
        .map_err(|error| format!("Unable to create import folder: {error}"))?;
    let script = r#"
$zipPath = $env:PROJECTX_ZIP_PATH
$destinationPath = $env:PROJECTX_ZIP_DESTINATION
if ([string]::IsNullOrWhiteSpace($zipPath)) { throw 'project.X did not provide a ZIP path to the extractor.' }
if ([string]::IsNullOrWhiteSpace($destinationPath)) { throw 'project.X did not provide an extraction destination.' }
Expand-Archive -LiteralPath $zipPath -DestinationPath $destinationPath -Force
"#;
    let mut command = Command::new("powershell.exe");
    command
        .env("PROJECTX_ZIP_PATH", zip_path)
        .env("PROJECTX_ZIP_DESTINATION", destination)
        .args(["-NoProfile", "-NonInteractive", "-Command", script]);
    let result = command_output(&mut command)?;
    if !result.ok {
        let _ = fs::remove_dir_all(destination);
        return Err(format!("Unable to unpack ZIP: {}", result.output));
    }
    verify_extracted_tree(destination)
}

fn verify_extracted_tree(root: &Path) -> Result<(), String> {
    struct Stats {
        entries: u64,
        total_bytes: u64,
    }
    fn visit(root: &Path, current: &Path, depth: usize, stats: &mut Stats) -> Result<(), String> {
        if depth > 40 {
            return Err("Extracted ZIP directory nesting exceeds 40 levels.".into());
        }
        for entry in fs::read_dir(current)
            .map_err(|error| format!("Unable to verify extracted ZIP: {error}"))?
        {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            let file_type = entry.file_type().map_err(|error| error.to_string())?;
            if file_type.is_symlink() {
                return Err(format!(
                    "ZIP extraction produced a symbolic link: {}",
                    path.display()
                ));
            }
            let canonical = fs::canonicalize(&path)
                .map_err(|error| format!("Unable to verify extracted path: {error}"))?;
            if !canonical.starts_with(root) {
                return Err("An extracted ZIP path resolves outside its staging directory.".into());
            }
            let relative = canonical
                .strip_prefix(root)
                .map_err(|error| error.to_string())?;
            if relative.to_string_lossy().len() > 512 {
                return Err("An extracted ZIP path exceeds 512 characters.".into());
            }
            stats.entries += 1;
            if stats.entries > MAX_ZIP_ENTRIES {
                return Err("ZIP contains too many extracted entries.".into());
            }
            if file_type.is_dir() {
                visit(root, &path, depth + 1, stats)?;
            } else if file_type.is_file() {
                let bytes = fs::metadata(&path)
                    .map_err(|error| error.to_string())?
                    .len();
                if bytes > MAX_ZIP_ENTRY_BYTES {
                    return Err("An extracted ZIP file exceeds the per-file safety limit.".into());
                }
                stats.total_bytes = stats.total_bytes.saturating_add(bytes);
                if stats.total_bytes > MAX_ZIP_EXTRACTED_BYTES {
                    return Err("Extracted ZIP exceeds the total safety limit.".into());
                }
            } else {
                return Err(format!(
                    "Unsupported special file in ZIP: {}",
                    path.display()
                ));
            }
        }
        Ok(())
    }
    let canonical_root = fs::canonicalize(root)
        .map_err(|error| format!("Unable to verify ZIP staging directory: {error}"))?;
    visit(
        &canonical_root,
        &canonical_root,
        0,
        &mut Stats {
            entries: 0,
            total_bytes: 0,
        },
    )
}

fn collect_files(root: &Path, current: &Path, output: &mut Vec<PathBuf>) -> Result<(), String> {
    for entry in fs::read_dir(current)
        .map_err(|error| format!("Unable to inspect incoming files: {error}"))?
    {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let file_type = entry.file_type().map_err(|error| error.to_string())?;
        if file_type.is_symlink() {
            return Err(format!(
                "Incoming ZIP contains a symbolic link: {}",
                path.display()
            ));
        }
        if file_type.is_dir() {
            collect_files(root, &path, output)?;
        } else if file_type.is_file() {
            output.push(
                path.strip_prefix(root)
                    .map_err(|error| error.to_string())?
                    .to_path_buf(),
            );
        }
    }
    Ok(())
}

fn temporary_extract(zip: &Path) -> Result<PathBuf, String> {
    let temp = unique_operation_dir(&std::env::temp_dir(), "projectx-zip")?;
    if let Err(error) = expand_zip(zip, &temp) {
        let _ = fs::remove_dir_all(&temp);
        return Err(error);
    }
    Ok(temp)
}

fn safe_merge_destination(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let canonical_root =
        fs::canonicalize(root).map_err(|error| format!("Unable to resolve merge root: {error}"))?;
    let mut candidate = canonical_root.clone();
    for component in relative.components() {
        match component {
            std::path::Component::Normal(part) => candidate.push(part),
            _ => {
                return Err("ZIP merge paths must remain relative to the selected project.".into())
            }
        }
        match fs::symlink_metadata(&candidate) {
            Ok(metadata) => {
                if metadata.file_type().is_symlink() {
                    return Err("ZIP merge refused a symbolic link in the destination path.".into());
                }
                let resolved = fs::canonicalize(&candidate)
                    .map_err(|error| format!("Unable to resolve ZIP merge destination: {error}"))?;
                if !resolved.starts_with(&canonical_root) {
                    return Err(
                        "ZIP merge destination resolves outside the authorized project.".into(),
                    );
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Unable to inspect ZIP merge destination: {error}")),
        }
    }
    Ok(candidate)
}

fn validated_zip(path: &str) -> Result<PathBuf, String> {
    let zip = fs::canonicalize(path).map_err(|error| format!("Unable to access ZIP: {error}"))?;
    if zip
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("zip"))
        != Some(true)
    {
        return Err("Only .zip project archives are supported by this importer.".into());
    }
    if !zip.is_file() {
        return Err("The selected ZIP path is not a regular file.".into());
    }
    Ok(zip)
}

#[tauri::command]
pub(crate) fn select_zip_file() -> Result<Option<String>, String> {
    Ok(rfd::FileDialog::new()
        .set_title("Import a project ZIP")
        .add_filter("ZIP archive", &["zip"])
        .pick_file()
        .map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub(crate) fn initialize_zip_project(
    app: AppHandle,
    state: State<'_, DesktopState>,
    zip_path: String,
    install: bool,
) -> Result<ProjectInitializationResult, String> {
    let zip = validated_zip(&zip_path)?;
    let workspace = managed_workspace_dir(&app)?;
    let stem = zip
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("imported-project");
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or_else(|_| stamp() as u128);
    let staging = workspace.join(format!(".projectx-import-staging-{nonce}"));
    let mut finalized_destination: Option<PathBuf> = None;
    let result = (|| {
        expand_zip(&zip, &staging)?;
        let detected_root = detect_project_root(&staging);
        let root = if detected_root != staging {
            detected_root
        } else {
            staging.clone()
        };
        let package = detect_package_manager(&root);
        let (package_manager, install_command) = package
            .map(|(manager, command)| (Some(manager.to_string()), Some(command.to_string())))
            .unwrap_or((None, None));
        let install_result = if install {
            match package_manager.as_deref() {
                Some(manager) => Some(install_dependencies(&root, manager)?),
                None => None,
            }
        } else {
            None
        };

        // Publish only after extraction and any requested dependency install succeed.
        let destination = unique_destination(&workspace, stem);
        fs::rename(&staging, &destination)
            .map_err(|error| format!("Unable to finalize imported project folder: {error}"))?;
        finalized_destination = Some(destination.clone());
        let relative_root = root
            .strip_prefix(&staging)
            .map_err(|error| format!("Unable to resolve imported project root: {error}"))?;
        let final_root = if relative_root.as_os_str().is_empty() {
            destination
        } else {
            destination.join(relative_root)
        };
        let summary = inspect_inner(&final_root)?;
        authorize_root(&app, &state, &final_root)?;
        Ok(ProjectInitializationResult {
            summary,
            package_manager,
            install_command,
            install: install_result,
            source: zip.to_string_lossy().into_owned(),
        })
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
        if let Some(destination) = finalized_destination {
            let _ = fs::remove_dir_all(destination);
        }
    }
    result
}

#[tauri::command]
pub(crate) fn clone_github_project(
    app: AppHandle,
    state: State<'_, DesktopState>,
    repo_url: String,
    name: String,
) -> Result<ProjectInitializationResult, String> {
    let parsed =
        url::Url::parse(&repo_url).map_err(|_| "A valid GitHub repository URL is required.")?;
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return Err("Only HTTPS github.com repository URLs can be imported.".into());
    }
    let segments: Vec<_> = parsed
        .path_segments()
        .map(|values| values.filter(|value| !value.is_empty()).collect())
        .unwrap_or_default();
    if segments.len() != 2 || segments.iter().any(|value| *value == "." || *value == "..") {
        return Err("The GitHub URL must identify one repository.".into());
    }

    let workspace = managed_workspace_dir(&app)?;
    let destination = unique_destination(
        &workspace,
        if name.trim().is_empty() {
            segments[1].trim_end_matches(".git")
        } else {
            &name
        },
    );
    let mut command = Command::new("git");
    command
        .current_dir(&workspace)
        .args(["clone", "--depth", "1"])
        .arg(parsed.as_str())
        .arg(&destination);
    let cloned = command_output_with_timeout(&mut command, Duration::from_secs(180));
    match cloned {
        Ok(result) if result.ok => {}
        Ok(result) => {
            let _ = fs::remove_dir_all(&destination);
            return Err(format!("GitHub clone failed: {}", result.output));
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&destination);
            return Err(format!("GitHub clone failed: {error}"));
        }
    }

    authorize_root(&app, &state, &destination)?;
    let package = detect_package_manager(&destination);
    let (package_manager, install_command) = package
        .map(|(manager, install)| (Some(manager.to_string()), Some(install.to_string())))
        .unwrap_or((None, None));
    Ok(ProjectInitializationResult {
        summary: inspect_inner(&destination)?,
        package_manager,
        install_command,
        install: None,
        source: parsed.to_string(),
    })
}

#[tauri::command]
pub(crate) fn preview_zip_merge(
    zip_path: String,
    target_path: String,
    state: State<'_, DesktopState>,
) -> Result<ZipMergePreview, String> {
    let target = ensure_authorized(&state, &target_path)?;
    let zip = validated_zip(&zip_path)?;
    let extracted = temporary_extract(&zip)?;
    let incoming_root = detect_project_root(&extracted);
    let mut files = Vec::new();
    let result = (|| {
        collect_files(&incoming_root, &incoming_root, &mut files)?;
        let mut added = Vec::new();
        let mut replaced = Vec::new();
        for relative in files {
            let label = relative.to_string_lossy().replace('\\', "/");
            let destination = safe_merge_destination(&target, &relative)?;
            if destination.exists() {
                replaced.push(label);
            } else {
                added.push(label);
            }
        }
        Ok(ZipMergePreview {
            target_path: target.to_string_lossy().into_owned(),
            zip_path: zip.to_string_lossy().into_owned(),
            added_count: added.len(),
            replaced_count: replaced.len(),
            added: added.into_iter().take(120).collect(),
            replaced: replaced.into_iter().take(120).collect(),
        })
    })();
    let _ = fs::remove_dir_all(&extracted);
    result
}

#[tauri::command]
pub(crate) fn apply_zip_merge(
    app: AppHandle,
    zip_path: String,
    target_path: String,
    state: State<'_, DesktopState>,
) -> Result<ZipMergeResult, String> {
    let target = ensure_authorized(&state, &target_path)?;
    let zip = validated_zip(&zip_path)?;
    let extracted = temporary_extract(&zip)?;
    let incoming_root = detect_project_root(&extracted);
    let workspace = managed_workspace_dir(&app)?;
    let backup_root = unique_operation_dir(
        &workspace.join(".projectx-backups"),
        &format!(
            "merge-{}",
            safe_folder_name(
                target
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("project")
            )
        ),
    )?;
    let mut files = Vec::new();
    collect_files(&incoming_root, &incoming_root, &mut files)?;
    let mut added_count = 0usize;
    let mut replaced_count = 0usize;
    let result = (|| {
        for relative in files {
            let incoming = safe_merge_destination(&incoming_root, &relative)?;
            let destination = safe_merge_destination(&target, &relative)?;
            if destination.exists() {
                replaced_count += 1;
                let backup = safe_merge_destination(&backup_root, &relative)?;
                if let Some(parent) = backup.parent() {
                    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
                }
                fs::copy(&destination, &backup).map_err(|error| {
                    format!("Unable to back up {}: {error}", destination.display())
                })?;
            } else {
                added_count += 1;
            }
            if let Some(parent) = destination.parent() {
                fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            }
            fs::copy(&incoming, &destination)
                .map_err(|error| format!("Unable to merge {}: {error}", relative.display()))?;
        }
        Ok(ZipMergeResult {
            summary: inspect_inner(&target)?,
            backup_path: backup_root.to_string_lossy().into_owned(),
            added_count,
            replaced_count,
        })
    })();
    let _ = fs::remove_dir_all(&extracted);
    result
}

#[tauri::command]
pub(crate) fn create_vite_project(
    app: AppHandle,
    state: State<'_, DesktopState>,
    name: String,
    template: String,
) -> Result<ProjectInitializationResult, String> {
    ensure_manager_available("npm")?;
    let mut node = Command::new("node.exe");
    node.arg("--version");
    match command_output_with_timeout(&mut node, Duration::from_secs(10)) { Ok(output) if output.ok => {}, _ => return Err("Node.js is required to create a Vite project but was not found on this PC. Open ENV / Runtimes in project.X, install Node.js, then retry.".into()) }
    let workspace = managed_workspace_dir(&app)?;
    let destination = unique_destination(&workspace, &name);
    let folder_name = destination
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("Invalid project name.")?;
    let allowed = [
        "react",
        "react-ts",
        "vue",
        "vue-ts",
        "svelte",
        "svelte-ts",
        "vanilla",
        "vanilla-ts",
    ];
    if !allowed.contains(&template.as_str()) {
        return Err("Unsupported starter template.".into());
    }
    let mut create = Command::new("npm.cmd");
    create.current_dir(&workspace).args([
        "create",
        "vite@latest",
        folder_name,
        "--",
        "--template",
        &template,
        "--yes",
    ]);
    let created = command_output(&mut create)?;
    if !created.ok {
        return Err(format!("Vite project creation failed: {}", created.output));
    }
    authorize_root(&app, &state, &destination)?;
    let install_result = install_dependencies(&destination, "npm")?;
    // A project created by project.X should be repository-ready without requiring
    // the user to remember a separate initialization step. Git remains optional:
    // project creation succeeds when Git is not installed.
    let mut git_version = Command::new("git");
    git_version.arg("--version");
    if matches!(command_output_with_timeout(&mut git_version, Duration::from_secs(10)), Ok(result) if result.ok)
    {
        let mut init = Command::new("git");
        init.current_dir(&destination).args(["init"]);
        let initialized = command_output_with_timeout(&mut init, Duration::from_secs(20))?;
        if !initialized.ok {
            return Err(format!(
                "Project files were created, but Git initialization failed: {}",
                initialized.output
            ));
        }
        let mut add = Command::new("git");
        add.current_dir(&destination).args(["add", "-A"]);
        let _ = command_output_with_timeout(&mut add, Duration::from_secs(30));
    }
    Ok(ProjectInitializationResult {
        summary: inspect_inner(&destination)?,
        package_manager: Some("npm".into()),
        install_command: Some("npm install".into()),
        install: Some(install_result),
        source: "project.X new project".into(),
    })
}

#[tauri::command]
pub(crate) fn stop_dev_project(pid: u32) -> Result<ExecResult, String> {
    let registered = running_pids()
        .lock()
        .map_err(|_| "Run process registry is unavailable.".to_string())?
        .remove(&pid);
    if !registered {
        return Err(
            "project.X can only stop development processes that it started during this session."
                .into(),
        );
    }
    let mut command = Command::new("taskkill.exe");
    command.args(["/PID", &pid.to_string(), "/T", "/F"]);
    command_output(&mut command)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pnpm_import_allows_only_esbuild_install_scripts() {
        assert_eq!(
            install_arguments("pnpm"),
            vec!["install", "--allow-build=esbuild"]
        );
        assert_eq!(install_arguments("npm"), vec!["install"]);
        assert_eq!(install_arguments("yarn"), vec!["install"]);
        assert_eq!(install_arguments("bun"), vec!["install"]);
    }

    #[test]
    fn temporary_operation_directories_are_unique() {
        let parent =
            std::env::temp_dir().join(format!("projectx-import-test-{}", std::process::id()));
        let first = unique_operation_dir(&parent, "staging").expect("first staging directory");
        let second = unique_operation_dir(&parent, "staging").expect("second staging directory");
        assert_ne!(first, second);
        assert!(first.is_dir());
        assert!(second.is_dir());
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn merge_destination_rejects_parent_traversal() {
        let root = std::env::temp_dir().join(format!("projectx-merge-root-{}", std::process::id()));
        fs::create_dir_all(&root).expect("create merge root");
        let result = safe_merge_destination(&root, Path::new("../outside.txt"));
        assert!(result.is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn extracted_tree_enforces_actual_size_and_entry_limits() {
        let root =
            std::env::temp_dir().join(format!("projectx-extract-check-{}", std::process::id()));
        fs::create_dir_all(&root).expect("create extraction root");
        fs::write(root.join("safe.txt"), b"safe").expect("write fixture");
        assert!(verify_extracted_tree(&root).is_ok());
        let _ = fs::remove_dir_all(root);
    }
}
