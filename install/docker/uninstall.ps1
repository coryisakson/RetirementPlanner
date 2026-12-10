# Retirement & Tax Planner: uninstall the Docker install (Windows PowerShell).
# Removes the weekly update job and stops and removes the container. Your data (the Docker volume
# planner-data) and the backups folder are kept; see UNINSTALL.md to delete them.
$ErrorActionPreference = 'Continue'

$Dir = Join-Path $env:USERPROFILE 'RetirementPlanner'

# Weekly update job (Task Scheduler).
schtasks /Query /TN 'RetirementPlannerUpdate' *> $null
if ($LASTEXITCODE -eq 0) {
    schtasks /Delete /TN 'RetirementPlannerUpdate' /F | Out-Null
    Write-Host 'Removed the weekly update job (Task Scheduler).'
}

if ((Test-Path (Join-Path $Dir 'compose.yaml')) -and (Get-Command docker -ErrorAction SilentlyContinue)) {
    Push-Location $Dir
    docker compose down
    Pop-Location
    Write-Host "Stopped and removed the app container. Your data volume 'planner-data' is still there."
}
Write-Host "To delete your data and the install folder too, follow $Dir\UNINSTALL.md (copy planner.db out first)."
