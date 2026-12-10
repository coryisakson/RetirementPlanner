# Retirement & Tax Planner: update the Docker install (Windows PowerShell).
#
#   .\update.ps1 [-Channel stable|latest]
#
# stable (default) follows releases that were verified; latest follows every build. The channel is
# remembered as RP_TAG in the .env file next to compose.yaml; an RP_TAG that is neither (for example
# a version number you pinned) is left alone.
#
# Steps: copy planner.db out of the volume (the 3 newest copies are kept; if the copy fails nothing
# is changed), pull and start the new image, wait up to 90 s for it to answer. If it does not, the
# backup is restored and the previous image is started again. Everything is logged to update.log.
param(
    [ValidateSet('stable', 'latest')]
    [string]$Channel = ''
)
$ErrorActionPreference = 'Stop'

$Dir = Join-Path $env:USERPROFILE 'RetirementPlanner'
$Url = 'http://127.0.0.1:8080'
$Image = 'ghcr.io/coryisakson/retirementplanner'
$Log = Join-Path $Dir 'update.log'
$Timeout = if ($env:RP_HEALTH_TIMEOUT) { [int]$env:RP_HEALTH_TIMEOUT } else { 90 }
$Poll = 2

if (-not (Test-Path (Join-Path $Dir 'compose.yaml'))) {
    Write-Host "No install found in $Dir. Run install.ps1 first."
    exit 1
}
Set-Location $Dir
$EnvFile = Join-Path $Dir '.env'

function Write-Log([string]$Message) {
    $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Write-Host $line
    Add-Content -Path $Log -Value $line
}

function Get-EnvValue([string]$Key) {
    if (-not (Test-Path $EnvFile)) { return $null }
    $m = Select-String -Path $EnvFile -Pattern "^$Key=(.*)$" | Select-Object -Last 1
    if ($m) { return $m.Matches[0].Groups[1].Value.Trim() }
    return $null
}

function Set-EnvValue([string]$Key, [string]$Value) {
    $lines = @()
    if (Test-Path $EnvFile) { $lines = @(Get-Content $EnvFile | Where-Object { $_ -notmatch "^$Key=" }) }
    $lines += "$Key=$Value"
    [System.IO.File]::WriteAllText($EnvFile, (($lines -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
}

function Get-AppVersion {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/version" -TimeoutSec 5
        return ($r.Content | ConvertFrom-Json).version
    } catch {
        return 'unknown'
    }
}

function Wait-Healthy {
    $max = [math]::Floor($Timeout / $Poll)
    for ($i = 0; $i -lt $max; $i++) {
        try {
            Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 3 | Out-Null
            return $true
        } catch {
            Start-Sleep -Seconds $Poll
        }
    }
    return $false
}

# docker writes progress to stderr; keep it out of PowerShell's error stream and check exit codes.
function Invoke-Docker {
    $ErrorActionPreference = 'Continue'
    & docker @args *>> $Log
    return $LASTEXITCODE
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Log 'Docker is not installed; nothing was changed.'
    exit 1
}
cmd /c "docker info >nul 2>&1"
if ($LASTEXITCODE -ne 0) {
    Write-Log 'Docker is not running; nothing was changed.'
    exit 1
}

$OldTag = Get-EnvValue 'RP_TAG'
if (-not $OldTag) { $OldTag = 'stable' }
if ($Channel) {
    $NewTag = $Channel
} elseif ($OldTag -eq 'stable' -or $OldTag -eq 'latest') {
    $NewTag = $OldTag
} else {
    Write-Log "RP_TAG is pinned to $OldTag, so nothing was updated. Run: .\update.ps1 -Channel stable"
    exit 0
}

$OldVersion = Get-AppVersion
$cid = (cmd /c "docker compose ps -a -q planner 2>nul")
$PrevId = ''
if ($cid) { $PrevId = (cmd /c "docker inspect --format {{.Image}} $cid 2>nul") }
Write-Log "Update started: channel $NewTag, running version $OldVersion"

Set-EnvValue 'RP_TAG' $NewTag
if ((Invoke-Docker compose pull) -ne 0) {
    Set-EnvValue 'RP_TAG' $OldTag
    Write-Log "Could not download the new image; nothing was changed. See $Log"
    exit 1
}

# Stop briefly so the database file is consistent, then copy it out of the volume.
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = Join-Path $Dir "backups\$Stamp"
New-Item -ItemType Directory -Force -Path $Backup | Out-Null
Invoke-Docker compose stop | Out-Null
$cid = (cmd /c "docker compose ps -a -q planner 2>nul")
$copied = $false
if ($cid) {
    $copied = ((Invoke-Docker cp "${cid}:/data/planner.db" (Join-Path $Backup 'planner.db')) -eq 0) -and
        (Test-Path (Join-Path $Backup 'planner.db')) -and ((Get-Item (Join-Path $Backup 'planner.db')).Length -gt 0)
}
if (-not $copied) {
    Remove-Item -Recurse -Force $Backup -ErrorAction SilentlyContinue
    Set-EnvValue 'RP_TAG' $OldTag
    Invoke-Docker compose start | Out-Null
    Write-Log 'Backup failed, so nothing was updated. Your data is untouched.'
    exit 1
}
foreach ($ext in '-wal', '-shm') {
    Invoke-Docker cp "${cid}:/data/planner.db$ext" (Join-Path $Backup "planner.db$ext") | Out-Null
}
Write-Log "Backed up your data to $Backup"

# Keep only the 3 newest backups.
Get-ChildItem (Join-Path $Dir 'backups') -Directory | Sort-Object Name -Descending | Select-Object -Skip 3 |
    Remove-Item -Recurse -Force

Invoke-Docker compose up -d | Out-Null
if (Wait-Healthy) {
    $NewVersion = Get-AppVersion
    Invoke-Docker image prune -f | Out-Null
    Write-Log "Updated: $OldVersion -> $NewVersion (channel $NewTag)"
    exit 0
}

# Not healthy: put the old image and the backed-up data back.
Write-Log "The new version did not answer within ${Timeout}s. Rolling back to $OldVersion."
Invoke-Docker compose stop | Out-Null
$PrevTag = if ($OldVersion -match '^\d+\.\d+\.\d+$') { $OldVersion } else { 'previous' }
if ($PrevId -and ((Invoke-Docker tag $PrevId "${Image}:$PrevTag") -eq 0)) {
    Set-EnvValue 'RP_TAG' $PrevTag
} else {
    Set-EnvValue 'RP_TAG' $OldTag
}
Invoke-Docker compose run --rm --no-deps --entrypoint sh planner -c 'rm -f /data/planner.db-wal /data/planner.db-shm' | Out-Null
$cid = (cmd /c "docker compose ps -a -q planner 2>nul")
if (-not $cid -or ((Invoke-Docker cp (Join-Path $Backup 'planner.db') "${cid}:/data/planner.db") -ne 0)) {
    Write-Log "Could not restore the backup automatically. Your copy is in $Backup\planner.db"
    exit 1
}
Invoke-Docker compose up -d | Out-Null
if (Wait-Healthy) {
    Write-Log "Rolled back: running $(Get-AppVersion) again with RP_TAG=$(Get-EnvValue 'RP_TAG'). Your data was restored from $Backup"
} else {
    Write-Log "Rollback did not start either. Check: cd $Dir; docker compose logs. Backup: $Backup"
}
exit 1
