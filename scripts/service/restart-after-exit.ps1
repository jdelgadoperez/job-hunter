# scripts/service/restart-after-exit.ps1
# Started detached by the dashboard after "Update now" on Windows. The scheduled task doesn't
# restart when its process exits cleanly, so this waits for the old dashboard process to end, then
# for the task to leave "Running", and starts the task again on the updated code.
param([Parameter(Mandatory = $true)][int]$ParentPid)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "common.ps1")

Wait-Process -Id $ParentPid -Timeout 60 -ErrorAction SilentlyContinue

# The task's cmd.exe wrapper exits just after node; starting it while it still reads "Running"
# would be ignored (the task's default policy is to ignore a new instance).
for ($i = 0; $i -lt 30; $i++) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task) { exit 1 }
    if ($task.State -ne "Running") { break }
    Start-Sleep -Seconds 1
}
Start-ScheduledTask -TaskName $TaskName
