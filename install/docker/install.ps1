# Retirement & Tax Planner: one-command Docker install (Windows PowerShell).
# Creates %USERPROFILE%\RetirementPlanner, writes compose.yaml, pulls the image and starts the app.
$ErrorActionPreference = 'Stop'

$Dir = Join-Path $env:USERPROFILE 'RetirementPlanner'
$Url = 'http://127.0.0.1:8080'

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "Docker is not installed. Install Docker Desktop (search for 'Docker Desktop' on docker.com), start it, then run this script again."
    exit 1
}
docker compose version *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Docker is installed but 'docker compose' is missing. Update Docker Desktop to a current version and run this script again."
    exit 1
}
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Docker is installed but not running. Start Docker Desktop, wait until it says it is running, then run this script again.'
    exit 1
}

New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$compose = @'
services:
  planner:
    image: ghcr.io/coryisakson/retirementplanner:${RP_TAG:-latest}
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

Set-Location $Dir
docker compose pull
if ($LASTEXITCODE -ne 0) { Write-Host 'Could not download the app image. Check your internet connection and try again.'; exit 1 }
docker compose up -d
if ($LASTEXITCODE -ne 0) { Write-Host 'Could not start the app. Run: docker compose logs'; exit 1 }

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

Write-Host ''
Write-Host "Stop:    cd $Dir; docker compose stop"
Write-Host "Start:   cd $Dir; docker compose start"
Write-Host 'Update:  run update.ps1 (it backs up your data first)'
Write-Host "Your data lives in the Docker volume 'planner-data'."
