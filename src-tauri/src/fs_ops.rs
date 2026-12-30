use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Opens Windows File Explorer and highlights the given file or folder.
pub fn reveal_in_explorer(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("路径不存在：{}", path.display()));
    }
    #[cfg(target_os = "windows")]
    {
        let normalized = path.to_string_lossy().replace('/', "\\");
        Command::new("explorer.exe")
            .arg(format!("/select,{normalized}"))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前平台暂不支持".to_string())
    }
}

/// Opens a file or folder with the OS default handler (e.g. `.sublens` folder or `sublens.log`).
pub fn open_with_system(path: &Path) -> Result<(), String> {
    if !path.exists() {
        if let Some(parent) = path.parent() {
            if parent.exists() {
                return reveal_in_explorer(parent);
            }
        }
        return Err(format!("路径不存在：{}", path.display()));
    }
    #[cfg(target_os = "windows")]
    {
        let target = path.to_string_lossy().replace('/', "\\");
        // Launch via explorer.exe directly (CreateProcessW, zero cmd.exe shell interpolation!)
        Command::new("explorer.exe")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("打开路径失败：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前平台暂不支持".to_string())
    }
}

/// Safely renames a file or directory within its current parent folder.
pub fn rename_entry(old_path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty() {
        return Err("新名称不能为空".to_string());
    }
    if trimmed.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
        || trimmed == "."
        || trimmed == ".."
    {
        return Err("名称包含不允许的特殊字符".to_string());
    }
    let parent = old_path
        .parent()
        .ok_or_else(|| "无法获取上级目录".to_string())?;
    let new_path = parent.join(trimmed);
    if new_path == old_path {
        return Ok(new_path);
    }
    if new_path.exists() {
        return Err(format!("目标名称「{trimmed}」已存在"));
    }
    std::fs::rename(old_path, &new_path).map_err(|e| format!("重命名失败：{e}"))?;
    crate::diag_log::info(
        "fs",
        &format!("renamed {} -> {}", old_path.display(), new_path.display()),
    );
    Ok(new_path)
}

/// Safely moves a file or directory to the Windows Recycle Bin (recoverable, never permanent delete).
pub fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("目标不存在：{}", path.display()));
    }
    #[cfg(target_os = "windows")]
    {
        let is_dir = path.is_dir();
        let abs = path.to_string_lossy().replace('/', "\\");
        let escaped = abs.replace('\'', "''");
        let method = if is_dir {
            "DeleteDirectory"
        } else {
            "DeleteFile"
        };
        let script = format!(
            "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::{method}('{escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')"
        );
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("调用回收站接口失败：{e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "移至回收站失败（文件可能正在播放中被占用）".to_string()
            } else {
                format!("移至回收站失败：{err}")
            });
        }
        crate::diag_log::info("fs", &format!("moved to recycle bin: {}", path.display()));
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("当前平台暂不支持移至回收站".to_string())
    }
}
