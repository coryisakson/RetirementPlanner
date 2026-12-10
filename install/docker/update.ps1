# Retirement & Tax Planner: update the Docker install. Backs up planner.db first (keeps the last 3).
$ErrorActionPreference = 'Stop'

$Dir = Join-Path $env:USERPROFILE 'RetirementPlanner'
$Url = 'http://127.0.0.1:8080'

if (-not (Test-Path (Join-Path $Dir 'compose.yaml'))) {
    Write-Host "No install found in $Dir. Run install.ps1 first."
    exit 1
}
Set-Location $Dir

$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = Join-Path $Dir "backups\$Stamp"
New-Item -ItemType Directory -Force -Path $Backup | Out-Null
# Stop briefly so the database file is consistent, copy it out of the volume, then carry on.
docker compose stop
$cid = (docker compose ps -a -q planner)
docker cp "${cid}:/data/planner.db" (Join-Path $Backup 'planner.db')
if ($LASTEXITCODE -ne 0) { Write-Host 'Backup failed; nothing was changed.'; docker compose start; exit 1 }
foreach ($ext in '-wal', '-shm') {
    docker cp "${cid}:/data/planner.db$ext" (Join-Path $Backup "planner.db$ext") *> $null
}
$global:LASTEXITCODE = 0
Write-Host "Backed up your data to $Backup"

# Keep only the 3 newest backups.
Get-ChildItem (Join-Path $Dir 'backups') -Directory | Sort-Object Name -Descending | Select-Object -Skip 3 |
    Remove-Item -Recurse -Force

docker compose pull
docker compose up -d
docker image prune -f | Out-Null

$ok = $false
for ($i = 0; $i -lt 60; $i++) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 3
        Write-Host $r.Content
        $ok = $true
        break
    } catch {
        Start-Sleep -Seconds 2
    }
}
if (-not $ok) { Write-Host "The app did not answer after 2 minutes. Check: cd $Dir; docker compose logs"; exit 1 }
Write-Host "Updated. To roll back, restore planner.db from $Backup and pin RP_TAG to an earlier image tag."
