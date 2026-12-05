# scripts/service/restart-after-exit.ps1
# Started detached by the dashboard after "Update now" on Windows. The scheduled task doesn't
# restart when its process exits cleanly, so this waits for the old dashboard process to end, then
# for the task to leave "Running", and starts the task again on the updated code. The outcome goes
# to the dashboard log, since nothing else is watching.
param([Parameter(Mandatory = $true)][int]$ParentPid)
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "common.ps1")
$log = Get-LogFile

function Write-Log([string]$Message) {
    Add-Content -Path $log -Value "[update] $Message"
}

try {
    Wait-Process -Id $ParentPid -Timeout 60 -ErrorAction SilentlyContinue

    # The task's cmd.exe wrapper exits just after node; starting it while it still reads "Running"
    # would be ignored (the task's default policy is to ignore a new instance).
    for ($i = 0; $i -lt 60; $i++) {
        $task = Get-ScheduledTask -TaskName $TaskName
        if ($task.State -ne "Running") { break }
        Start-Sleep -Seconds 1
    }
    Start-ScheduledTask -TaskName $TaskName

    # Confirm it came back, so a silent failure leaves a trace for the user.
    for ($i = 0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 1
        if ((Get-ScheduledTask -TaskName $TaskName).State -eq "Running") {
            Write-Log "Restarted the dashboard task after the update."
            exit 0
        }
    }
    Write-Log "The dashboard task didn't start again after the update. Run ./service-restart.ps1."
    exit 1
} catch {
    Write-Log "Couldn't restart the dashboard task after the update: $_. Run ./service-restart.ps1."
    exit 1
}
