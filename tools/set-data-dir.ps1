# DeskOverlay data-directory setter (ASCII output to avoid encoding issues).
# Usage:
#   .\set-data-dir.ps1                       -> interactive: show current, ask for new path
#   .\set-data-dir.ps1 -Path "D:\MyData"     -> set directly (folder is created if missing)
param([string]$Path)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot          # project root (tools\..)
$pointer = Join-Path $root "data-location.json"
$defaultDir = Join-Path $root "data-local"

# ---- show current location ----
if (Test-Path $pointer) {
    $cur = (Get-Content $pointer -Raw | ConvertFrom-Json).dataDir
    Write-Host "Current data directory : $cur  (source: data-location.json)"
} else {
    Write-Host "Current data directory : $defaultDir  (source: default)"
}

if (-not $Path) {
    $Path = Read-Host "Enter NEW data directory path (press Enter to cancel)"
    if (-not $Path) {
        Write-Host "Cancelled. Nothing changed."
        exit 0
    }
}

# ---- validate / create the target folder ----
try {
    New-Item -ItemType Directory -Force -Path $Path | Out-Null
} catch {
    Write-Host "ERROR: cannot create folder '$Path': $($_.Exception.Message)"
    exit 1
}

# ---- migrate existing default data (only when switching away from default and files exist) ----
if ((Test-Path $defaultDir) -and ((Resolve-Path $defaultDir).Path -ne (Resolve-Path $Path).Path)) {
    $existing = Get-ChildItem -File $defaultDir -ErrorAction SilentlyContinue
    if ($existing) {
        foreach ($f in $existing) {
            Copy-Item $f.FullName (Join-Path $Path $f.Name) -Force
        }
        Write-Host ("Migrated {0} existing file(s) from data-local to the new folder." -f $existing.Count)
    }
}

# ---- write pointer file (UTF-8 no BOM safe; config.js strips BOM anyway) ----
@{ dataDir = $Path } | ConvertTo-Json | Set-Content -Path $pointer -Encoding UTF8

Write-Host ""
Write-Host "OK. Data directory is now: $Path"
Write-Host "Restart the workbench (close the launcher window, run it again) to take effect."
