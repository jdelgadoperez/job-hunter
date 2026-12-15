# scripts/service/common.ps1
# Shared helpers for the job-hunter dashboard service scripts (Windows). Dot-sourced, not run.

$TaskName = "JobHunterDashboard"

function Assert-Node {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw "Node.js is required but was not found. Install Node 24 (see .nvmrc) from https://nodejs.org and re-run."
    }
    $major = [int](node -p 'parseInt(process.versions.node,10)')
    if ($major -lt 22) {
        throw "job-hunter needs Node 22 or newer (found $(node -v)). Install Node 24 (see .nvmrc) from https://nodejs.org and re-run."
    }
}

function Get-RepoDir {
    # This file lives at <repo>\scripts\service\common.ps1
    return (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
}

function Get-DataDir {
    if ($env:JOB_HUNTER_HOME) { return $env:JOB_HUNTER_HOME }
    if ($env:APPDATA) { return (Join-Path $env:APPDATA "job-hunter") }
    return (Join-Path $env:USERPROFILE "job-hunter")
}

function Get-LogFile {
    $dir = Join-Path (Get-DataDir) "logs"
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    return (Join-Path $dir "dashboard.log")
}

function Get-NodeBin { return (Get-Command node).Source }

function Get-ServeEntry { return (Join-Path (Get-RepoDir) "src\cli\main.ts") }

# Stop-ScheduledTask ends the task's cmd.exe but not the node process cmd started, so the dashboard
# kept serving after a stop, and a restart (or ./update.ps1) left the old version holding the port.
# Stop that node process too: the one running this repo's entry point the way the task does.
function Stop-DashboardProcess {
    $entry = Get-ServeEntry
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object {
            # Case-insensitive: Windows paths are, and the casing can differ between install and now.
            $_.CommandLine -and
            $_.CommandLine.IndexOf($entry, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            $_.CommandLine.Contains("serve --no-open")
        }
    foreach ($proc in $procs) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    # Wait for the port to close so a start right after this can bind it.
    for ($i = 0; $i -lt 20; $i++) {
        if (-not (Get-NetTCPConnection -LocalPort 48373 -State Listen -ErrorAction SilentlyContinue)) { return }
        Start-Sleep -Milliseconds 500
    }
    Write-Warning "Something is still listening on port 48373."
}
