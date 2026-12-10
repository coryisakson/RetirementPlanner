# Retirement & Tax Planner: one-command Docker install (Windows PowerShell).
# Creates %USERPROFILE%\RetirementPlanner, writes compose.yaml, pulls the image and starts the app.
$ErrorActionPreference = 'Stop'

$Dir = Join-Path $env:USERPROFILE 'RetirementPlanner'
$Url = 'http://127.0.0.1:8080'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "Docker is not installed. Install Docker Desktop (search for 'Docker Desktop' on docker.com), start it, then run this script again."
    exit 1
}
# Docker writes to stderr even when nothing is wrong, and PowerShell 5.1 turns that into a
# terminating error under 'Stop'. Run the probes through cmd so only the exit code matters.
function Test-Quiet([string]$Command) {
    cmd /c "$Command >nul 2>&1"
    return $LASTEXITCODE
}

if ((Test-Quiet 'docker compose version') -ne 0) {
    Write-Host "Docker is installed but 'docker compose' is missing. Update Docker Desktop to a current version and run this script again."
    exit 1
}
if ((Test-Quiet 'docker info') -ne 0) {
    $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
    if (Test-Path $desktop) {
        Write-Host 'Docker Desktop is not running. Starting it now (this can take a minute or two)...'
        Start-Process $desktop
        $ready = $false
        for ($i = 0; $i -lt 60; $i++) {
            Start-Sleep -Seconds 4
            if ((Test-Quiet 'docker info') -eq 0) { $ready = $true; break }
        }
        if (-not $ready) {
            Write-Host 'Docker Desktop did not finish starting. Open it, wait until it says it is running, then run this script again.'
            exit 1
        }
    } else {
        Write-Host 'Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then run this script again.'
        exit 1
    }
}

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$compose = @'
services:
  planner:
    image: ghcr.io/coryisakson/retirementplanner:${RP_TAG:-stable}
    environment:
      RP_IMAGE_TAG: ${RP_TAG:-stable}
    ports:
      - "127.0.0.1:8080:8080"
    volumes:
      - planner-data:/data
    restart: unless-stopped
    healthcheck:
      test:
        - CMD
        - python
        - -c
        - "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/health', timeout=4)"
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3

volumes:
  planner-data:
'@
[System.IO.File]::WriteAllText((Join-Path $Dir 'compose.yaml'), $compose.Replace("`r`n", "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

# The channel the update script follows: stable (verified releases) or latest (every build).
$envFile = Join-Path $Dir '.env'
if (-not (Test-Path $envFile)) {
    [System.IO.File]::WriteAllText($envFile, "RP_TAG=stable`n", (New-Object System.Text.UTF8Encoding($false)))
}

# Keep the update and uninstall scripts next to the compose file (scheduled updates run from here).
foreach ($f in 'update.ps1', 'update.cmd', 'uninstall.ps1', 'UNINSTALL.md') {
    $src = Join-Path $PSScriptRoot $f
    $dst = Join-Path $Dir $f
    if ((Test-Path $src) -and ($src -ne $dst)) { Copy-Item $src $dst -Force }
}

Set-Location $Dir
$ErrorActionPreference = 'Continue'   # docker progress goes to stderr
docker compose pull
if ($LASTEXITCODE -ne 0) { Write-Host 'Could not download the app image. Check your internet connection and try again.'; exit 1 }
docker compose up -d
if ($LASTEXITCODE -ne 0) { Write-Host 'Could not start the app. Run: docker compose logs'; exit 1 }
$ErrorActionPreference = 'Stop'

Write-Host 'Waiting for the app to start...'
$ok = $false
for ($i = 0; $i -lt 60; $i++) {
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 3 | Out-Null
        $ok = $true
        break
    } catch {
        Start-Sleep -Seconds 2
    }
}
if (-not $ok) {
    Write-Host "The app did not answer after 2 minutes. Check: cd $Dir; docker compose logs"
    exit 1
}

Write-Host "Retirement & Tax Planner is running at $Url"
Start-Process $Url

# Weekly automatic updates (opt-in). RP_AUTO_UPDATE=y|n answers without asking.
$answer = $env:RP_AUTO_UPDATE
if (-not $answer) { $answer = Read-Host 'Check for updates automatically each week? [y/N]' }
if ($answer -match '^(y|yes)$') {
    $updateScript = Join-Path $Dir 'update.ps1'
    if (-not (Test-Path $updateScript)) {
        Write-Host "update.ps1 was not next to install.ps1, so no weekly job was set up. Download update.ps1 into $Dir and run install.ps1 again."
    } else {
        $action = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$updateScript`""
        schtasks /Create /TN 'RetirementPlannerUpdate' /SC WEEKLY /D MON /ST 10:00 /TR $action /F | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "Weekly update check registered (Mondays 10:00, Task Scheduler). Log: $Dir\update.log"
        } else {
            Write-Host 'Could not register the weekly job. Run update.ps1 yourself now and then.'
        }
    }
} else {
    Write-Host 'No automatic updates. Run update.ps1 whenever you want to update.'
}

Write-Host ''
Write-Host "Stop:    cd $Dir; docker compose stop"
Write-Host "Start:   cd $Dir; docker compose start"
Write-Host 'Update:  run update.ps1 (it backs up your data first; -Channel latest follows every build)'
Write-Host "Your data lives in the Docker volume 'planner-data'."
