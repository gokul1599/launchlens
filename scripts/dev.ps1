# Start LaunchLens Web App and Scanning Worker (Windows PowerShell)
$ErrorActionPreference = "Stop"

Write-Host "Starting LaunchLens scanning worker in background job..."
$worker = Start-Process -FilePath "npm" -ArgumentList "run", "dev:worker" -PassThru -NoNewWindow

try {
  Write-Host "Starting Next.js web application on http://localhost:3000 ..."
  npm run dev
} finally {
  if ($worker -and -not $worker.HasExited) {
    Stop-Process -Id $worker.Id -Force -ErrorAction SilentlyContinue
  }
}
